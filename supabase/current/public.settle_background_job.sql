CREATE OR REPLACE FUNCTION public.settle_background_job(p_id text, p_lease_token uuid, p_now timestamp with time zone, p_status text, p_error text, p_next_run_at timestamp with time zone)
 RETURNS boolean
 LANGUAGE sql
 SET search_path TO 'public'
AS $function$
  with settled as (
    update public.background_jobs j
    set status = case when p_status = 'postponed' then 'queued' else p_status end,
        attempts = case when p_status = 'postponed' then greatest(j.attempts - 1, 0) else j.attempts end,
        error = p_error,
        next_run_at = case
          when p_status in ('queued', 'postponed') then p_next_run_at
          else j.next_run_at
        end,
        locked_at = null,
        locked_by = null,
        lease_token = null,
        updated_at = p_now
    where j.id = p_id
      and j.status = 'running'
      and j.lease_token = p_lease_token
      and p_status in ('queued', 'postponed', 'succeeded', 'failed')
      and (p_status not in ('queued', 'postponed') or p_next_run_at is not null)
    returning 1
  )
  select exists(select 1 from settled);
$function$;
