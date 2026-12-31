CREATE OR REPLACE FUNCTION public.claim_turn_effects(p_message_id text, p_worker_id text, p_now timestamp with time zone, p_stale_before timestamp with time zone, p_limit integer)
 RETURNS SETOF turn_effect_outbox
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
begin
  if auth.role() <> 'service_role' then
    raise insufficient_privilege using message = 'Effect drain requires service role';
  end if;
  return query with eligible as (
    select e.id, e.organization_id, e.next_run_at, e.created_at,
      row_number() over (partition by e.organization_id order by e.next_run_at, e.created_at, e.id) as tenant_position
    from public.turn_effect_outbox e
    where (p_message_id is null or e.message_id = p_message_id) and (
      (e.status = 'pending' and e.next_run_at <= p_now)
      or (e.status = 'running' and e.locked_at <= p_stale_before)
    )
  ), candidates as (
    select e.id from public.turn_effect_outbox e join eligible x on x.id = e.id
    order by x.tenant_position, x.next_run_at, x.created_at, x.id
    for update of e skip locked limit greatest(1, least(p_limit, 100))
  ) update public.turn_effect_outbox e set
    status = 'running', attempts = e.attempts + 1,
    lease_token = gen_random_uuid(), locked_by = p_worker_id,
    locked_at = p_now, updated_at = p_now
  from candidates c where e.id = c.id returning e.*;
end;
$function$;
