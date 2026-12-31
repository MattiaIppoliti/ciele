CREATE OR REPLACE FUNCTION public.release_org_budget_reservation(p_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
declare
  v_reservation public.org_budget_reservations%rowtype;
begin
  delete from public.org_budget_reservations r
  where r.id = p_id
    and (
      auth.role() = 'service_role'
      or private.is_org_member(r.organization_id)
    )
  returning r.* into v_reservation;
  if not found then return false; end if;

  update public.org_budgets
  set reserved_tokens = case
        when reservation_day = v_reservation.reservation_day
          then greatest(0, reserved_tokens - v_reservation.reserved_tokens)
        else reserved_tokens
      end,
      reserved_eur = case
        when reservation_day = v_reservation.reservation_day
          then greatest(0, reserved_eur - v_reservation.reserved_eur)
        else reserved_eur
      end
  where organization_id = v_reservation.organization_id;
  return true;
end;
$function$;
CREATE OR REPLACE FUNCTION public.release_org_budget_reservation(p_id uuid, p_actual_tokens bigint, p_actual_eur numeric, p_now timestamp with time zone)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
declare
  v_reservation public.org_budget_reservations%rowtype;
begin
  delete from public.org_budget_reservations r
  where r.id = p_id
    and auth.role() = 'service_role'
  returning r.* into v_reservation;
  if not found then return false; end if;
  update public.org_budgets
  set reserved_tokens = greatest(0, reserved_tokens - v_reservation.reserved_tokens),
      reserved_eur = greatest(0, reserved_eur - v_reservation.reserved_eur),
      spent_tokens = spent_tokens + greatest(0, p_actual_tokens),
      spent_eur = spent_eur + greatest(0, p_actual_eur)
  where organization_id = v_reservation.organization_id
    and reservation_day = v_reservation.reservation_day
    and reservation_day = (p_now at time zone 'utc')::date;
  return true;
end;
$function$;
