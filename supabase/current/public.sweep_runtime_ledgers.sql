CREATE OR REPLACE FUNCTION public.sweep_runtime_ledgers(p_now timestamp with time zone DEFAULT now(), p_limit integer DEFAULT 1000)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare result jsonb;
begin
  result := public.sweep_runtime_ledgers_before_audit(p_now,p_limit);
  delete from public.audit_log where id in (
    select a.id from public.audit_log a
    join public.organizations o on o.id = a.organization_id
    where a.created_at < p_now - make_interval(days => o.audit_retention_days)
    order by a.created_at, a.id
    limit greatest(0,least(p_limit,5000))
  );
  delete from public.member_presence where seen_at < p_now - interval '1 day';
  return result;
end $function$;
