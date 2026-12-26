-- Flows that start when something happens in the product.
--
-- The events are the outbound webhook ones (20261022110000), so there is one
-- catalogue. The function that publishes an event now also queues one job per
-- listening Flow, in the transaction of the event itself. The job reads the
-- Publication and decides whether to run; here only the live Flow is asked.

alter table public.http_flow_runs add column if not exists event_type text;
comment on column public.http_flow_runs.event_type is
  'The internal event that started the run; null for every other trigger.';
create index flows_internal_event_idx
  on public.flows (assistant_id) where trigger_kind = 'internal_event' and enabled;

-- 1. The two lists ----------------------------------------------------------------

-- The check never had a name of its own.
do $$
declare
  old_check text;
begin
  select c.conname into strict old_check from pg_catalog.pg_constraint c
  where c.conrelid = 'public.outbound_webhook_subscriptions'::regclass
    and c.contype = 'c' and pg_catalog.pg_get_constraintdef(c.oid) like '%conversation.escalated%';
  execute format('alter table public.outbound_webhook_subscriptions drop constraint %I', old_check);
end $$;
alter table public.outbound_webhook_subscriptions
  add constraint outbound_webhook_subscriptions_known_events check (event_types <@ array[
    'conversation.escalated', 'conversation.rated', 'conversation.closed', 'conversation.assigned',
    'response_target.missed', 'improvement.created', 'feedback.negative',
    'knowledge.sync_failed', 'alert.raised', 'alert.resolved', 'publication.created'
  ]::text[]);

-- Same list as 20261228140000_flow_waits (the latest redefinition) plus
-- run_event_flow.
alter table public.background_jobs
  drop constraint if exists background_jobs_kind_check;
alter table public.background_jobs
  add constraint background_jobs_kind_check
  check (kind in (
    'ingest_source',
    'graph_sync_concept',
    'draft_improvement_proposal',
    'draft_goal_proposal',
    'promote_memories',
    'distill_agent_memory',
    'sync_entity_records',
    'sync_application_import',
    'deliver_review_request',
    'resume_reviewed_conversation',
    'resume_webhook_conversation',
    'answer_slack_mention',
    'extract_document_memories',
    'deliver_outbound_webhook',
    'score_assistant_answer',
    'notify_export_ready',
    'summarize_conversation',
    'replay_improvement',
    'deliver_member_mail',
    'resume_flow_wait',
    'run_event_flow'
  ));

-- 2. One job per listening Flow ---------------------------------------------------

-- The list of types is FLOW_EVENT_TYPES in packages/core.
create function private.queue_event_flows(p_event jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  d jsonb := p_event -> 'data';
  event_type text := p_event ->> 'type';
  targets text[];
begin
  if event_type not in (
    'conversation.escalated', 'conversation.rated', 'feedback.negative',
    'conversation.closed', 'conversation.assigned', 'response_target.missed', 'improvement.created', 'knowledge.sync_failed'
  ) then
    return;
  end if;
  -- A Member's own chat, for example the Preview, is not real traffic.
  if d ->> 'conversationId' is not null and exists (
    select 1 from public.conversations c
    where c.id = d ->> 'conversationId' and c.subject_type = 'member'
  ) then
    return;
  end if;
  if event_type = 'knowledge.sync_failed' then
    select array_agg(x.assistant_id) into targets from (
      select s.assistant_id from public.assistant_sources s where s.source_id = d ->> 'sourceId'
      union
      select i.assistant_id from public.application_import_assistants i where i.import_id = d ->> 'importId'
    ) x;
  else
    targets := array[d ->> 'assistantId'];
  end if;
  insert into public.background_jobs (id, organization_id, kind, payload, max_attempts, next_run_at)
  select
    -- One run per rated Conversation, however often the Visitor changes the
    -- rating. The job waits two minutes and then reads the score that stands.
    case when event_type = 'conversation.rated'
      then 'event-flow:rated:' || (d ->> 'conversationId') || ':' || f.id
      else 'event-flow:' || (p_event ->> 'id') || ':' || f.id end,
    a.organization_id, 'run_event_flow', jsonb_build_object('flowId', f.id, 'event', p_event), 3,
    now() + case when event_type = 'conversation.rated' then interval '2 minutes' else interval '0' end
  from public.flows f
  join public.assistants a on a.id = f.assistant_id
  where a.id = any (targets)
    and a.organization_id = (p_event ->> 'organizationId')::uuid
    and f.trigger_kind = 'internal_event' and f.enabled
  on conflict do nothing;
exception when others then
  -- The escalation, the rating or the Alert itself always goes through.
  raise warning 'Event flows were not queued: %', sqlerrm;
end $$;
revoke all on function private.queue_event_flows(jsonb) from public, anon, authenticated;

-- Same three arguments as 20261022110000: a fourth would make an overload.
create or replace function private.emit_outbound_webhook_event(p_org uuid, p_type text, p_data jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  event jsonb := jsonb_build_object(
    'id', gen_random_uuid()::text, 'type', p_type, 'createdAt', now(), 'organizationId', p_org, 'data', p_data
  );
begin
  perform private.queue_outbound_webhook_event(event);
  perform private.queue_event_flows(event);
end $$;
revoke all on function private.emit_outbound_webhook_event(uuid, text, jsonb) from public, anon, authenticated;

-- 3. The new events ---------------------------------------------------------------

create function private.emit_conversation_rated() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  assistant public.assistants;
begin
  if jsonb_typeof(new.metadata -> 'csatScore') = 'number'
    and new.metadata -> 'csatScore' is distinct from old.metadata -> 'csatScore' then
    select * into assistant from public.assistants where id = new.assistant_id;
    if assistant.id is null then return new; end if;
    perform private.emit_outbound_webhook_event(assistant.organization_id, 'conversation.rated', jsonb_build_object(
      'conversationId', new.id, 'assistantId', assistant.id, 'assistantName', assistant.title,
      'score', new.metadata -> 'csatScore', 'inboxUrl', '/inbox?conversation=' || new.id
    ));
  end if;
  return new;
end $$;
revoke all on function private.emit_conversation_rated() from public, anon, authenticated;
create trigger outbound_conversation_rated after update of metadata on public.conversations
  for each row execute function private.emit_conversation_rated();

-- No column list on this trigger: guard_conversation_triage (20261227140000)
-- sets columns that the statement itself did not name.
create function private.emit_conversation_triaged() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  assistant public.assistants;
  data jsonb;
  closed boolean := new.triage_status = 'closed' and new.triage_status is distinct from old.triage_status;
  assigned boolean := new.triage_assignee_id is not null and new.triage_assignee_id is distinct from old.triage_assignee_id;
begin
  if closed is not true and not assigned then return new; end if;
  select * into assistant from public.assistants where id = new.assistant_id;
  if assistant.id is null then return new; end if;
  data := jsonb_build_object(
    'conversationId', new.id, 'assistantId', assistant.id, 'assistantName', assistant.title,
    'inboxUrl', '/inbox?conversation=' || new.id
  );
  if assigned then
    perform private.emit_outbound_webhook_event(assistant.organization_id, 'conversation.assigned', data || jsonb_build_object(
      'assigneeId', new.triage_assignee_id,
      -- The name memberDisplayName in packages/core gives.
      'assigneeName', coalesce((
        select coalesce(nullif(trim(concat_ws(' ', p.first_name, p.last_name)), ''), nullif(p.username, ''), nullif(split_part(p.email, '@', 1), ''))
        from public.profiles p where p.id = new.triage_assignee_id
      ), new.triage_assignee_id::text)
    ));
  end if;
  if closed then
    perform private.emit_outbound_webhook_event(assistant.organization_id, 'conversation.closed', data);
  end if;
  return new;
end $$;
revoke all on function private.emit_conversation_triaged() from public, anon, authenticated;
create trigger outbound_conversation_triaged after update on public.conversations
  for each row execute function private.emit_conversation_triaged();

-- Nothing else marks the moment: lateness is derived at read, and this stamp of
-- raise_response_target_notices (20261228133000) is set once for each target.
create function private.emit_response_target_missed() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  assistant public.assistants;
begin
  select a.* into assistant from public.conversations c
  join public.assistants a on a.id = c.assistant_id
  where c.id = new.conversation_id;
  if assistant.id is null then return new; end if;
  perform private.emit_outbound_webhook_event(assistant.organization_id, 'response_target.missed', jsonb_build_object(
    'conversationId', new.conversation_id, 'assistantId', assistant.id, 'assistantName', assistant.title,
    'helpDeskId', new.help_desk_id,
    'helpDeskName', (select d.name from public.help_desks d where d.id = new.help_desk_id),
    'target', new.kind, 'dueAt', new.due_at, 'inboxUrl', '/inbox?conversation=' || new.conversation_id
  ));
  return new;
end $$;
revoke all on function private.emit_response_target_missed() from public, anon, authenticated;
create trigger outbound_response_target_missed after update of missed_notified_at on public.response_targets
  for each row when (old.missed_notified_at is null and new.missed_notified_at is not null)
  execute function private.emit_response_target_missed();

-- Same body as 20261022110000 (the only one before this), plus the knowledge
-- failure. An Alert that is already active is refreshed, not raised, so one
-- outage is one event. The prefixes are `alertKeys` in packages/agent.
create or replace function private.emit_alert_changed() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  subject text := substr(new.source_key, strpos(new.source_key, ':') + 1);
  source_id text;
  import_id text;
begin
  if tg_op = 'INSERT' or old.status is distinct from new.status then
    perform private.emit_outbound_webhook_event(new.organization_id, case when new.status = 'active' then 'alert.raised' else 'alert.resolved' end,
      jsonb_build_object('id', new.id, 'type', new.type, 'title', new.title));
    if new.status = 'active' then
      if new.source_key like 'website-source:%' or new.source_key like 'ingest-source:%' then
        source_id := subject;
      elsif new.source_key like 'application-import:%' then
        import_id := subject;
      end if;
      if source_id is not null or import_id is not null then
        perform private.emit_outbound_webhook_event(new.organization_id, 'knowledge.sync_failed', jsonb_build_object(
          'sourceId', source_id, 'importId', import_id,
          'name', coalesce(
            (select s.name from public.sources s where s.id = source_id),
            (select i.name from public.application_imports i where i.id = import_id),
            new.title
          )
        ));
      end if;
    end if;
  end if;
  return new;
end $$;
