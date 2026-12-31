CREATE OR REPLACE FUNCTION public.clear_expired_traces(p_organization_id uuid, p_cutoff timestamp with time zone, p_limit integer DEFAULT 5000)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  cleared integer;
begin
  with expired as (
    select m.id
    from public.messages m
    join public.conversations c on c.id = m.conversation_id
    join public.assistants a on a.id = c.assistant_id
    where a.organization_id = p_organization_id
      and m.trace is not null
      and m.created_at < p_cutoff
    order by m.created_at
    limit greatest(p_limit, 1)
  )
  update public.messages m
  set trace = null
  from expired
  where m.id = expired.id;
  get diagnostics cleared = row_count;
  return cleared;
end;
$function$;
