-- The Conversation Summary a Member asks for in the Inbox. It is stored as
-- `summary` in conversations.metadata, so there is no new column.

-- 1. Its usage stage. The list is restated in full from
-- 20261227110000_operator_draft_stage.sql, the newest migration that set it.
alter table public.ai_usage drop constraint if exists ai_usage_stage_check;
alter table public.ai_usage add constraint ai_usage_stage_check
  check (stage in (
    'classify', 'generate', 'embed', 'enrich', 'verify', 'goal_eval',
    'evaluation', 'compost', 'improvement_proposal', 'graph_search',
    'graph_cognify', 'rerank', 'memory_extract', 'agent_memory', 'decide',
    'escalation_summary', 'operator_draft', 'conversation_summary'
  ));

-- 2. A summary must not outlive the messages it describes. Same body as
-- 20261104130000_data_retention.sql, plus the last UPDATE. That UPDATE is a
-- statement of its own because one statement cannot update a row twice, and
-- because naming `metadata` in the first would fire its triggers for every
-- swept Conversation.
create or replace function public.delete_expired_messages(
  p_organization_id uuid,
  p_cutoff timestamptz,
  p_limit integer default 5000
)
returns integer
language plpgsql
security invoker
set search_path = public
as $$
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

  return deleted;
end;
$$;

comment on function public.delete_expired_messages(uuid, timestamptz, integer) is
  'Deletes up to p_limit of one Organization''s messages created before the cutoff, oldest first, skipping legal holds, records the newest deleted time on each Conversation and removes its stored summaries. Idempotent; call again until it returns less than p_limit.';

revoke all on function public.delete_expired_messages(uuid, timestamptz, integer) from public, anon, authenticated;
grant execute on function public.delete_expired_messages(uuid, timestamptz, integer) to service_role;

-- 3. The escalation summaries earlier sweeps left behind. A Conversation under
-- legal hold is left alone.
update public.conversations
set metadata = metadata - 'escalationSummary' - 'escalationSummaryKey'
where messages_deleted_through is not null
  and legal_hold = false
  and metadata ? 'escalationSummary';
