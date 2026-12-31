CREATE OR REPLACE FUNCTION public.next_improvement_seq(org uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare allocated integer;
begin
  if auth.uid() is not null and not (org in (select private.orgs_with('improvements:edit'))) then
    raise exception 'not authorized';
  end if;
  insert into improvement_counters (organization_id, next_seq)
  values (org, 2)
  on conflict (organization_id)
  do update set next_seq = improvement_counters.next_seq + 1
  returning next_seq - 1 into allocated;
  return allocated;
end $function$;
