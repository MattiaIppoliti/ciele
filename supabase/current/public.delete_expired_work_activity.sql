CREATE OR REPLACE FUNCTION public.delete_expired_work_activity(p_organization_id uuid, p_cutoff timestamp with time zone, p_limit integer DEFAULT 5000)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  deleted integer;
begin
  with expired as (
    select a.id
    from public.work_activity a
    where a.organization_id = p_organization_id
      and a.created_at < p_cutoff
    order by a.created_at, a.id
    limit greatest(p_limit, 1)
  )
  delete from public.work_activity a
  using expired
  where a.id = expired.id;
  get diagnostics deleted = row_count;

  with expired as (
    select t.id
    from public.meeting_transcripts t
    where t.organization_id = p_organization_id
      and t.created_at < p_cutoff
    order by t.created_at, t.id
    limit greatest(p_limit, 1)
  )
  delete from public.meeting_transcripts t
  using expired
  where t.id = expired.id;
  return deleted;
end;
$function$;
