CREATE OR REPLACE FUNCTION public.settle_org_budget_reservation(p_id uuid, p_rows jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
declare
  v_reservation public.org_budget_reservations%rowtype;
  v_settlement_day date := (now() at time zone 'utc')::date;
begin
  delete from public.org_budget_reservations r
  where r.id = p_id
    and (
      auth.role() = 'service_role'
      or private.is_org_member(r.organization_id)
    )
  returning r.* into v_reservation;
  if not found then return false; end if;

  insert into public.ai_usage (
    organization_id, assistant_id, conversation_id, message_id, stage,
    provider, model_id, credential_kind, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens
  )
  select
    v_reservation.organization_id,
    nullif(row->>'assistantId', ''),
    nullif(row->>'conversationId', ''),
    nullif(row->>'messageId', ''),
    row->>'stage',
    row->>'provider',
    row->>'modelId',
    nullif(row->>'credentialKind', ''),
    coalesce((row->>'inputTokens')::integer, 0),
    coalesce((row->>'outputTokens')::integer, 0),
    coalesce((row->>'cacheReadTokens')::integer, 0),
    coalesce((row->>'cacheWriteTokens')::integer, 0)
  from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) as item(row);

  update public.org_budgets
  set spent_eur = case
        when reservation_day = v_settlement_day then spent_eur
        else 0
      end + v_reservation.reserved_eur,
      reservation_day = v_settlement_day,
      reserved_tokens = case
        when reservation_day = v_settlement_day
          and reservation_day = v_reservation.reservation_day
          then greatest(0, reserved_tokens - v_reservation.reserved_tokens)
        when reservation_day = v_settlement_day then reserved_tokens
        else 0
      end,
      reserved_eur = case
        when reservation_day = v_settlement_day
          and reservation_day = v_reservation.reservation_day
          then greatest(0, reserved_eur - v_reservation.reserved_eur)
        when reservation_day = v_settlement_day then reserved_eur
        else 0
      end
  where organization_id = v_reservation.organization_id;
  return true;
end;
$function$;
