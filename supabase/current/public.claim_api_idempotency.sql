CREATE OR REPLACE FUNCTION public.claim_api_idempotency(p_scope text, p_key text, p_request_hash text, p_now timestamp with time zone, p_expires_at timestamp with time zone)
 RETURNS TABLE(claim_status text, claim_lease_token uuid, claim_response_status integer, claim_response_body text, claim_content_type text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_row public.api_idempotency_keys%rowtype;
begin
  -- A completed replay may expire. A running row is an indeterminate
  -- mutation and must remain fenced forever: deleting it would permit the
  -- same key to execute again after a crash between mutation and completion.
  delete from public.api_idempotency_keys
  where status = 'completed' and expires_at <= p_now;
  select * into v_row from public.api_idempotency_keys
  where scope = p_scope and idempotency_key = p_key for update;

  if found then
    if v_row.request_hash <> p_request_hash then
      return query select 'conflict', null::uuid, null::integer, null::text, null::text;
      return;
    end if;
    if v_row.status = 'completed' then
      return query select 'completed', null::uuid, v_row.response_status,
        v_row.response_body, v_row.content_type;
      return;
    end if;
    -- A crashed owner leaves an indeterminate mutation. Never reclaim it:
    -- retrying could apply a mutation that committed just before the crash.
    return query select 'running', null::uuid, null::integer, null::text, null::text;
    return;
  else
    insert into public.api_idempotency_keys (
      scope, idempotency_key, request_hash, status, lease_token,
      locked_at, expires_at, created_at, updated_at
    ) values (
      p_scope, p_key, p_request_hash, 'running', gen_random_uuid(),
      p_now, p_expires_at, p_now, p_now
    ) returning * into v_row;
  end if;
  return query select 'claimed', v_row.lease_token, null::integer, null::text, null::text;
end;
$function$;
CREATE OR REPLACE FUNCTION public.claim_api_idempotency(p_scope text, p_key text, p_request_hash text, p_now timestamp with time zone, p_stale_before timestamp with time zone, p_expires_at timestamp with time zone)
 RETURNS TABLE(claim_status text, claim_lease_token uuid, claim_response_status integer, claim_response_body text, claim_content_type text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_row public.api_idempotency_keys%rowtype;
begin
  select * into v_row from public.api_idempotency_keys
  where scope = p_scope and idempotency_key = p_key for update;

  if found and v_row.expires_at <= p_now then
    delete from public.api_idempotency_keys
    where scope = p_scope and idempotency_key = p_key;
    v_row := null;
  end if;

  if v_row.scope is not null then
    if v_row.request_hash <> p_request_hash then
      return query select 'conflict', null::uuid, null::integer, null::text, null::text;
      return;
    end if;
    if v_row.status = 'completed' then
      return query select 'completed', null::uuid, v_row.response_status,
        v_row.response_body, v_row.content_type;
      return;
    end if;
    if v_row.locked_at > p_stale_before then
      return query select 'running', null::uuid, null::integer, null::text, null::text;
      return;
    end if;
    update public.api_idempotency_keys
    set lease_token = gen_random_uuid(), locked_at = p_now,
        expires_at = p_expires_at, updated_at = p_now
    where scope = p_scope and idempotency_key = p_key
    returning * into v_row;
  else
    insert into public.api_idempotency_keys (
      scope, idempotency_key, request_hash, status, lease_token,
      locked_at, expires_at, created_at, updated_at
    ) values (
      p_scope, p_key, p_request_hash, 'running', gen_random_uuid(),
      p_now, p_expires_at, p_now, p_now
    ) returning * into v_row;
  end if;
  return query select 'claimed', v_row.lease_token, null::integer, null::text, null::text;
end;
$function$;
