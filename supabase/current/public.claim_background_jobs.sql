CREATE OR REPLACE FUNCTION public.claim_background_jobs(p_kind text, p_worker_id text, p_now timestamp with time zone, p_stale_before timestamp with time zone, p_limit integer)
 RETURNS SETOF background_jobs
 LANGUAGE sql
 SET search_path TO 'public'
AS $function$
  with eligible as (
    select j.id, j.organization_id::text as tenant_key,
      case when j.status = 'queued' then j.next_run_at else j.locked_at end as due_at,
      j.created_at
    from public.background_jobs j
    where j.kind = p_kind and (
      (j.status = 'queued' and j.next_run_at <= p_now and j.attempts < j.max_attempts)
      or (j.status = 'running' and j.locked_at is not null
          and j.locked_at <= p_stale_before)
    )
  ), ranked as (
    select *, row_number() over (
      partition by tenant_key order by due_at, created_at, id
    ) as tenant_position from eligible
  ), candidates as (
    select j.id from public.background_jobs j
    join ranked r on r.id = j.id
    order by r.tenant_position, r.due_at, r.created_at, r.id
    limit greatest(p_limit, 0)
    for update of j skip locked
  )
  update public.background_jobs j set
    status = 'running',
    attempts = case when j.status = 'running' and j.attempts >= j.max_attempts
      then j.attempts else j.attempts + 1 end,
    locked_at = p_now, locked_by = p_worker_id,
    lease_token = gen_random_uuid(), error = '', updated_at = p_now
  from candidates where j.id = candidates.id returning j.*;
$function$;
