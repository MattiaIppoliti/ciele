CREATE OR REPLACE FUNCTION public.delete_expired_messages(p_organization_id uuid, p_cutoff timestamp with time zone, p_limit integer DEFAULT 5000)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  deleted integer;
  touched text[];
begin
  with expired as (
    select m.id, m.conversation_id, m.created_at
    from public.messages m
    join public.conversations c on c.id = m.conversation_id
    left join public.assistants a on a.id = c.assistant_id
    left join public.teammates t on t.id = c.teammate_id
    where coalesce(a.organization_id, t.organization_id) = p_organization_id
      and c.legal_hold = false
      and m.created_at < p_cutoff
    order by m.created_at
    limit greatest(p_limit, 1)
  ),
  gone as (
    delete from public.messages m
    using expired e
    where m.id = e.id
    returning e.conversation_id, e.created_at
  ),
  marked as (
    update public.conversations c
    set messages_deleted_through = greatest(
      coalesce(c.messages_deleted_through, '-infinity'::timestamptz),
      g.newest
    )
    from (
      select conversation_id, max(created_at) as newest
      from gone
      group by conversation_id
    ) g
    where c.id = g.conversation_id
    returning 1
  )
  select count(*), array_agg(distinct conversation_id) into deleted, touched from gone;

  update public.conversations
  set metadata = metadata - 'summary' - 'escalationSummary' - 'escalationSummaryKey'
  where id = any(touched)
    and metadata ?| array['summary', 'escalationSummary'];

  delete from public.conversation_notes
  where id in (
    select n.id
    from public.conversation_notes n
    join public.conversations c on c.id = n.conversation_id
    where n.organization_id = p_organization_id
      and c.legal_hold = false
      and n.created_at < p_cutoff
    order by n.created_at, n.id
    limit greatest(p_limit, 1)
  );

  return deleted;
end;
$function$;
