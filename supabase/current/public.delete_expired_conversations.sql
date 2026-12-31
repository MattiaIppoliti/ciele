CREATE OR REPLACE FUNCTION public.delete_expired_conversations(p_organization_id uuid, p_cutoff timestamp with time zone, p_limit integer DEFAULT 5000)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  deleted integer;
begin
  with expired as (
    select c.id
    from public.conversations c
    left join public.assistants a on a.id = c.assistant_id
    left join public.teammates t on t.id = c.teammate_id
    where coalesce(a.organization_id, t.organization_id) = p_organization_id
      and c.legal_hold = false
      and c.updated_at < p_cutoff
    order by c.updated_at
    limit greatest(p_limit, 1)
  )
  delete from public.conversations c
  using expired
  where c.id = expired.id;
  get diagnostics deleted = row_count;
  return deleted;
end;
$function$;
