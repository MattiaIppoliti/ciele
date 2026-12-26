-- Waits in Flows: a Branch that the Visitor decides, and a timed Wait.
--
-- Both pause a Flow like the two gates do, so they are rows of
-- flow_continuations. A wait has no table of its own: `resume_at` is when the
-- clock continues it, and null means that the Visitor's next message does.
-- `settle_flow_wait` closes one exactly once.

alter table public.flow_continuations drop constraint if exists flow_continuations_gate_kind_check;
alter table public.flow_continuations
  add constraint flow_continuations_gate_kind_check check (gate_kind in ('review', 'webhook', 'wait')),
  add column resume_at timestamptz,
  add column settled_at timestamptz,
  add column settled_by text,
  add column outcome text;

-- Same list as 20261103101154_answer_improvement_workflow (the latest
-- redefinition) plus deliver_member_mail and resume_flow_wait.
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
    'resume_flow_wait'
  ));

-- Same body as 20261002213212_harness_continuations_and_channel_approvals (the
-- only one before this), plus the wait, which opens no gate row.
create or replace function public.open_flow_gate(p_kind text, p_gate jsonb, p_continuation jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  a public.assistants; f public.flows; r public.review_requests; w public.webhook_subscriptions;
  c public.flow_continuations; stopped text; convo public.conversations;
begin
  select * into a from public.assistants where id = p_gate->>'assistant_id' for update;
  select * into f from public.flows where id = p_gate->>'flow_id' for update;
  if a.id is null or f.id is null or f.assistant_id <> a.id or a.organization_id::text <> p_gate->>'organization_id' then
    raise exception 'Flow continuation target is unavailable';
  end if;
  select * into convo from public.conversations where id = p_gate->>'conversation_id' for update;
  if a.gate_admission_closed or convo.id is null or convo.gate_admission_closed then
    raise exception 'Flow gate admission is closed for deletion';
  end if;
  if convo.assistant_id is distinct from a.id then raise exception 'Flow continuation Conversation does not belong to Assistant'; end if;
  if not f.enabled or a.continuation_epoch <> (p_continuation->'snapshot'->>'assistantEpoch')::bigint
    or f.continuation_epoch <> (p_continuation->'snapshot'->>'flowEpoch')::bigint then stopped = 'Execution stopped before pause'; end if;
  if p_continuation->'snapshot'->>'publicationId' is not null and not exists (
    select 1 from public.publications where id = p_continuation->'snapshot'->>'publicationId' and assistant_id = a.id
  ) then stopped = 'Assistant unpublished'; end if;
  if p_kind = 'review' then
    r := jsonb_populate_record(null::public.review_requests, p_gate);
    insert into public.review_requests(id, organization_id, assistant_id, conversation_id, flow_id, action_index,
      title, message, summary, channel, assignees, inputs, expires_at, halt_message, simulated)
    values(r.id, r.organization_id, r.assistant_id, r.conversation_id, r.flow_id, r.action_index,
      r.title, coalesce(r.message, ''), coalesce(r.summary, ''), r.channel, r.assignees, r.inputs, r.expires_at, r.halt_message, coalesce(r.simulated, false))
    returning * into r;
  elsif p_kind = 'webhook' then
    w := jsonb_populate_record(null::public.webhook_subscriptions, p_gate);
    insert into public.webhook_subscriptions(id, organization_id, assistant_id, conversation_id, flow_id, action_index,
      subscribe_method, subscribe_url, expires_at, halt_message, simulated)
    values(w.id, w.organization_id, w.assistant_id, w.conversation_id, w.flow_id, w.action_index,
      w.subscribe_method, w.subscribe_url, w.expires_at, w.halt_message, w.simulated) returning * into w;
  elsif p_kind <> 'wait' then raise exception 'Invalid gate kind'; end if;
  c := jsonb_populate_record(null::public.flow_continuations, p_continuation);
  insert into public.flow_continuations(id, organization_id, assistant_id, conversation_id, flow_id,
    gate_kind, gate_id, origin_request_id, snapshot, stopped_at, stop_reason, resume_at)
  values(c.id, a.organization_id, a.id, p_gate->>'conversation_id', f.id, p_kind, p_gate->>'id',
    c.origin_request_id, c.snapshot, case when stopped is not null then now() end, stopped,
    case when p_kind = 'wait' then c.resume_at end);
  if p_kind = 'wait' then return jsonb_build_object('id', p_gate->>'id'); end if;
  if p_kind = 'review' then return to_jsonb(r); end if;
  return to_jsonb(w);
end $$;
revoke all on function public.open_flow_gate(text,jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.open_flow_gate(text,jsonb,jsonb) to service_role;

-- Same body as 20261002213212, plus the wait.
create or replace function private.queue_flow_continuation(c public.flow_continuations) returns void
language plpgsql security definer set search_path = '' as $$
declare settled boolean; kind text; payload jsonb;
begin
  if c.origin_status is null then return; end if;
  if c.gate_kind = 'wait' then
    -- A choice has no clock: the Visitor's next message settles it.
    if c.resume_at is null or c.settled_at is not null then return; end if;
    insert into public.background_jobs(id, organization_id, kind, payload, max_attempts, next_run_at)
    values('resume_flow_wait:' || c.gate_id, c.organization_id, 'resume_flow_wait',
      jsonb_build_object('waitId', c.gate_id, 'organizationId', c.organization_id), 3,
      case when c.stopped_at is null then c.resume_at else now() end)
    -- A stop closes the wait now, not on the day it was due.
    on conflict(id) do update set next_run_at = excluded.next_run_at
      where background_jobs.status = 'queued' and excluded.next_run_at < background_jobs.next_run_at;
    return;
  end if;
  if c.gate_kind = 'review' then
    select status <> 'pending' and resumed_at is null into settled from public.review_requests where id = c.gate_id;
    kind := 'resume_reviewed_conversation';
    payload := jsonb_build_object('reviewId', c.gate_id, 'organizationId', c.organization_id);
  else
    select status <> 'pending' and resumed_at is null into settled from public.webhook_subscriptions where id = c.gate_id;
    kind := 'resume_webhook_conversation';
    payload := jsonb_build_object('subscriptionId', c.gate_id, 'organizationId', c.organization_id);
  end if;
  if settled or c.stopped_at is not null then
    insert into public.background_jobs(id, organization_id, kind, payload, max_attempts)
    values(kind || ':' || c.gate_id, c.organization_id, kind, payload, 3) on conflict(id) do nothing;
  end if;
end $$;
revoke all on function private.queue_flow_continuation(public.flow_continuations) from public, anon, authenticated;

-- Same body as 20261002213212, plus the waits that are due.
create or replace function public.recover_flow_continuations(p_limit integer default 500) returns void
language sql security invoker set search_path = '' as $$
  insert into public.background_jobs(id, organization_id, kind, payload, max_attempts)
  select kind || ':' || gate_id, organization_id, kind, payload, 3 from (
    select r.id as gate_id, r.organization_id, r.created_at, 'resume_reviewed_conversation'::text as kind,
      jsonb_build_object('reviewId', r.id, 'organizationId', r.organization_id) as payload
    from public.review_requests r left join public.flow_continuations c on c.gate_kind = 'review' and c.gate_id = r.id
    where r.resumed_at is null and (r.status <> 'pending' or c.stopped_at is not null)
      and (c.id is null or c.origin_status is not null)
    union all
    select w.id, w.organization_id, w.created_at, 'resume_webhook_conversation'::text,
      jsonb_build_object('subscriptionId', w.id, 'organizationId', w.organization_id)
    from public.webhook_subscriptions w left join public.flow_continuations c on c.gate_kind = 'webhook' and c.gate_id = w.id
    where w.resumed_at is null and (w.status <> 'pending' or c.stopped_at is not null)
      and (c.id is null or c.origin_status is not null)
    union all
    select c.gate_id, c.organization_id, c.created_at, 'resume_flow_wait'::text,
      jsonb_build_object('waitId', c.gate_id, 'organizationId', c.organization_id)
    from public.flow_continuations c
    where c.gate_kind = 'wait' and c.resume_at is not null and c.settled_at is null
      and c.origin_status is not null and (c.resume_at <= now() or c.stopped_at is not null)
  ) candidates where not exists (
    select 1 from public.background_jobs j where j.id = candidates.kind || ':' || candidates.gate_id
  ) order by created_at, gate_id limit greatest(1, least(p_limit, 500)) on conflict(id) do nothing
$$;
revoke all on function public.recover_flow_continuations(integer) from public, anon, authenticated;
grant execute on function public.recover_flow_continuations(integer) to service_role;

-- True for the one caller that closed the wait. A retry of that caller finds
-- its own name in settled_by and goes on.
create function public.settle_flow_wait(p_id text, p_outcome text, p_settled_by text) returns boolean
language plpgsql security invoker set search_path = '' as $$
begin
  update public.flow_continuations
    set settled_at = now(), settled_by = p_settled_by, outcome = p_outcome, updated_at = now()
    where id = p_id and gate_kind = 'wait' and settled_at is null;
  return found;
end $$;
revoke all on function public.settle_flow_wait(text,text,text) from public, anon, authenticated;
grant execute on function public.settle_flow_wait(text,text,text) to service_role;

-- Business hours that a Branch rule reads are in use too. Same body as
-- 20261227150000_response_targets, plus the rules of Branches.
create function private.flow_branches_use_business_hours(p_settings jsonb, p_id text) returns boolean
language sql immutable set search_path = '' as $$
  select jsonb_path_exists(coalesce(p_settings, '{}'::jsonb),
    '$.steps[*].settings.branch.paths[*].rules[*] ? (@.businessHoursId == $id)', jsonb_build_object('id', p_id))
$$;
revoke all on function private.flow_branches_use_business_hours(jsonb,text) from public, anon, authenticated;

create or replace function private.refuse_used_business_hours_delete() returns trigger language plpgsql security definer set search_path = '' as $$
declare used_by text;
begin
  if not exists(select 1 from public.organizations where id=old.organization_id) then return old; end if;
  select string_agg(distinct label, ', ' order by label) into used_by from (
    select 'Channel ' || c.name as label from public.support_channels c
    join public.help_desks d on d.id=c.help_desk_id
    where d.organization_id=old.organization_id and c.availability->>'mode'='business_hours' and c.availability->>'businessHoursId'=old.id
    union all
    select 'Flow ' || f.name from public.flows f join public.assistants a on a.id=f.assistant_id
    where a.organization_id=old.organization_id and f.conditions @> jsonb_build_array(jsonb_build_object('kind','schedule','mode','business_hours','businessHoursId',old.id))
    union all
    select 'Published Flow ' || coalesce(flow->>'name','unnamed') from (
      select distinct on (p.assistant_id) p.config from public.publications p join public.assistants a on a.id=p.assistant_id
      where a.organization_id=old.organization_id order by p.assistant_id,p.version desc
    ) latest cross join lateral jsonb_array_elements(coalesce(latest.config->'flows','[]'::jsonb)) flow
    where flow->'conditions' @> jsonb_build_array(jsonb_build_object('kind','schedule','mode','business_hours','businessHoursId',old.id))
    union all
    select 'Flow ' || f.name from public.flows f join public.assistants a on a.id=f.assistant_id
    where a.organization_id=old.organization_id and private.flow_branches_use_business_hours(f.action_settings, old.id)
    union all
    select 'Published Flow ' || coalesce(flow->>'name','unnamed') from (
      select distinct on (p.assistant_id) p.config from public.publications p join public.assistants a on a.id=p.assistant_id
      where a.organization_id=old.organization_id order by p.assistant_id,p.version desc
    ) latest cross join lateral jsonb_array_elements(coalesce(latest.config->'flows','[]'::jsonb)) flow
    where private.flow_branches_use_business_hours(flow->'actionSettings', old.id)
    union all
    select 'Help desk ' || d.name from public.help_desks d
    where d.organization_id=old.organization_id and d.target_business_hours_id=old.id
  ) references_in_use;
  if used_by is not null then raise exception 'Business hours is used by: %', used_by using errcode='23503'; end if;
  return old;
end $$;
revoke all on function private.refuse_used_business_hours_delete() from public, anon, authenticated;
