CREATE OR REPLACE FUNCTION public.create_application_sync_job_if_absent(p_id text, p_import_id text, p_organization_id uuid, p_next_run_at timestamp with time zone, p_max_concurrent integer DEFAULT 3)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  perform pg_advisory_xact_lock(hashtext(p_organization_id::text));
  if not exists (
    select 1 from public.application_imports
    where id = p_import_id and organization_id = p_organization_id and enabled
  ) then return false; end if;
  if exists (
    select 1 from public.background_jobs
    where kind = 'sync_application_import'
      and status in ('queued', 'running')
      and payload ->> 'importId' = p_import_id
  ) then return false; end if;
  if (
    select count(*) from public.background_jobs
    where kind = 'sync_application_import'
      and organization_id = p_organization_id
      and status in ('queued', 'running')
  ) >= greatest(1, least(p_max_concurrent, 20)) then return false; end if;
  insert into public.background_jobs (
    id, organization_id, kind, source_id, status, payload,
    attempts, max_attempts, next_run_at, error
  ) values (
    p_id, p_organization_id, 'sync_application_import', null, 'queued',
    jsonb_build_object(
      'kind', 'sync_application_import',
      'importId', p_import_id,
      'organizationId', p_organization_id::text
    ),
    0, 3, p_next_run_at, ''
  );
  return true;
end
$function$;
