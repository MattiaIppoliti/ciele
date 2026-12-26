-- Full notifications: more events, two channels per event (in app and email),
-- and one email job that bundles bursts. `member_notifications` stays the one
-- store. Everything that decides who hears what runs here, in triggers, so no
-- writer can forget a switch.

-- 1. The switches -------------------------------------------------------------------

-- Sparse, {"alerts":{"email":true}}: what is absent follows the defaults in
-- private.notification_channel. email_assigned and email_mentioned stay for the
-- code of the previous release; a later migration drops them.
alter table public.notification_preferences
  add column channels jsonb not null default '{}'::jsonb
    check (jsonb_typeof(channels) = 'object' and octet_length(channels::text) <= 4096),
  add column email_cadence text not null default 'now' check (email_cadence in ('now', 'daily'));
update public.notification_preferences set channels = jsonb_strip_nulls(jsonb_build_object(
  'task_assigned', case when not email_assigned then '{"email":false}'::jsonb end,
  'mentioned', case when not email_mentioned then '{"email":false}'::jsonb end
)) where not email_assigned or not email_mentioned;

-- 2. The rows ---------------------------------------------------------------------

alter table public.member_notifications
  add column improvement_id text references public.improvements (id) on delete cascade,
  add column alert_id text references public.alerts (id) on delete cascade,
  add column approval_id text references public.action_approvals (id) on delete cascade,
  add column export_job_id text references public.export_jobs (id) on delete cascade,
  add column response_target_id text references public.response_targets (id) on delete cascade,
  add column event text,
  add column in_app boolean not null default true,
  add column email_due_at timestamptz,
  add column emailed_at timestamptz;
create index member_notifications_improvement_idx on public.member_notifications (improvement_id);
create index member_notifications_alert_idx on public.member_notifications (alert_id);
create index member_notifications_approval_idx on public.member_notifications (approval_id);
create index member_notifications_export_job_idx on public.member_notifications (export_job_id);
create index member_notifications_response_target_idx on public.member_notifications (response_target_id);
comment on column public.member_notifications.event is
  'The switch in Settings this row answers to. Null on rows older than 20261228133000.';
comment on column public.member_notifications.emailed_at is
  'When the email job was done with the row: sent, or left out because its switch or its target was gone by then.';

-- Both checks are restated in full from 20261227130000_conversation_notes.sql,
-- the newest migration that set them.
alter table public.member_notifications drop constraint member_notifications_kind_check;
alter table public.member_notifications add constraint member_notifications_kind_check check (kind in (
  'assigned', 'mentioned', 'commented', 'status_changed', 'conversation_assigned', 'conversation_mentioned',
  'conversation_given', 'response_target_due_soon', 'response_target_missed',
  'improvement_assigned', 'improvement_closed', 'approval_requested', 'alert_raised', 'export_ready'
));
alter table public.member_notifications drop constraint member_notifications_target_check;
alter table public.member_notifications add constraint member_notifications_target_check check (
  num_nonnulls(task_id, conversation_id, improvement_id, alert_id, approval_id, export_job_id) = 1
  and (project_id is not null) = (task_id is not null)
  and (comment_id is null or task_id is not null)
  and (note_id is not null) = (kind = 'conversation_mentioned')
  and (response_target_id is not null) = (kind in ('response_target_due_soon', 'response_target_missed'))
  and case
    when kind in ('assigned', 'mentioned', 'commented', 'status_changed') then task_id is not null
    when kind in ('improvement_assigned', 'improvement_closed') then improvement_id is not null
    when kind = 'alert_raised' then alert_id is not null
    when kind = 'approval_requested' then approval_id is not null
    when kind = 'export_ready' then export_job_id is not null
    else conversation_id is not null
  end
);

-- Same body as 20261227130000_conversation_notes.sql, plus the new columns.
-- emailed_at is left out: the email job writes it, and this guard applies to
-- the service role too.
create or replace function private.guard_member_notification()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if pg_trigger_depth() <= 1 and (
    new.organization_id is distinct from old.organization_id
    or new.recipient_id is distinct from old.recipient_id
    or new.kind is distinct from old.kind
    or new.project_id is distinct from old.project_id
    or new.task_id is distinct from old.task_id
    or new.comment_id is distinct from old.comment_id
    or new.conversation_id is distinct from old.conversation_id
    or new.note_id is distinct from old.note_id
    or new.improvement_id is distinct from old.improvement_id
    or new.alert_id is distinct from old.alert_id
    or new.approval_id is distinct from old.approval_id
    or new.export_job_id is distinct from old.export_job_id
    or new.response_target_id is distinct from old.response_target_id
    or new.event is distinct from old.event
    or new.in_app is distinct from old.in_app
    or new.email_due_at is distinct from old.email_due_at
    or new.actor_member_id is distinct from old.actor_member_id
    or new.actor_teammate_id is distinct from old.actor_teammate_id
    or new.created_at is distinct from old.created_at
  ) then
    raise exception 'A notification only changes how its recipient filed it.' using errcode = '42501';
  end if;
  return new;
end $$;

-- 3. The email job kind -------------------------------------------------------------
--
-- Same list as 20261103101154_answer_improvement_workflow (the latest
-- redefinition) plus deliver_member_mail.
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
    'deliver_member_mail'
  ));

-- 4. Which channel, and when --------------------------------------------------------

-- The Member's own switch, else the default. The defaults are core's
-- NOTIFICATION_EVENTS; member-notification-events.security.test.ts holds the two
-- together. The value is compared and never cast: a Member writes this column.
create function private.notification_channel(p_org uuid, p_member uuid, p_event text, p_channel text)
returns boolean language sql stable security definer set search_path = '' as $$
  select case
    -- An Available operator learns from this row that a Visitor waits.
    when p_event = 'visitor_waiting' and p_channel = 'in_app' then true
    else coalesce(
      (
        select case p.channels -> p_event -> p_channel
          when 'true'::jsonb then true
          when 'false'::jsonb then false
        end
        from public.notification_preferences p
        where p.organization_id = p_org and p.user_id = p_member
      ),
      p_channel = 'in_app'
        or p_event not in ('visitor_waiting', 'task_commented', 'task_updated', 'alerts', 'export_ready')
    )
  end
$$;
revoke all on function private.notification_channel(uuid, uuid, text, text) from public, anon, authenticated;

create function private.members_with(p_org uuid, p_capability text)
returns setof uuid language sql stable security definer set search_path = '' as $$
  select m.user_id
  from public.organization_members m
  left join public.org_roles r on r.id = m.role_id
  where m.organization_id = p_org and (m.role = 'owner' or p_capability = any (r.capabilities))
$$;
revoke all on function private.members_with(uuid, text) from public, anon, authenticated;

create function private.prepare_member_notification()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  cadence text;
begin
  new.event := coalesce(new.event, case
    when new.kind = 'conversation_assigned' then 'visitor_waiting'
    when new.kind = 'conversation_mentioned' then 'mentioned'
    when new.kind in ('response_target_due_soon', 'response_target_missed') then 'target_warning'
    when new.kind = 'assigned' then 'task_assigned'
    when new.kind = 'commented' then 'task_commented'
    when new.kind = 'status_changed' then 'task_updated'
    when new.kind = 'approval_requested' then 'approval_waiting'
    when new.kind = 'alert_raised' then 'alerts'
    else new.kind
  end);
  -- A row nobody wants in the app is still written: the writer reads it back.
  new.in_app := private.notification_channel(new.organization_id, new.recipient_id, new.event, 'in_app');
  new.emailed_at := null;
  new.email_due_at := null;
  if not private.notification_channel(new.organization_id, new.recipient_id, new.event, 'email') then
    return new;
  end if;
  -- A scheduled export already emails its recipients (notify_export_ready).
  if new.kind = 'export_ready' and exists (
    select 1 from public.export_jobs j
    where j.id = new.export_job_id and nullif(j.params ->> 'scheduleId', '') is not null
  ) then
    return new;
  end if;
  if new.event = 'approval_waiting' then
    -- Long enough to approve it in the chat, where the requester usually is.
    new.email_due_at := now() + interval '10 minutes';
    return new;
  end if;
  select p.email_cadence into cadence from public.notification_preferences p
  where p.organization_id = new.organization_id and p.user_id = new.recipient_id;
  if cadence = 'daily' and new.event <> 'target_warning' then
    new.email_due_at := (date_trunc('day', now() at time zone 'UTC') + interval '2 hours 30 minutes') at time zone 'UTC';
    if new.email_due_at <= now() then
      new.email_due_at := new.email_due_at + interval '1 day';
    end if;
    return new;
  end if;
  new.email_due_at := now();
  return new;
end $$;
revoke all on function private.prepare_member_notification() from public, anon, authenticated;
create trigger prepare_member_notification
  before insert on public.member_notifications
  for each row execute function private.prepare_member_notification();

-- The first email of a 15 minute window goes at once; what follows in that
-- window goes in one more when it closes. The job reads whatever is due when
-- it runs, so the id only has to say which send this is.
create function private.queue_member_mail()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  prefix text := 'member-mail:' || new.organization_id || ':' || new.recipient_id || ':';
  payload jsonb := jsonb_build_object('memberId', new.recipient_id);
  slot bigint := floor(extract(epoch from now()) / 900);
  job text;
  queued integer;
begin
  job := case
    when new.event = 'approval_waiting' then 'member-mail:approval:' || new.id
    when new.email_due_at > now() then prefix || 'day:' || to_char(new.email_due_at at time zone 'UTC', 'YYYY-MM-DD')
    else prefix || slot || ':first'
  end;
  insert into public.background_jobs (id, organization_id, kind, payload, max_attempts, next_run_at)
  values (job, new.organization_id, 'deliver_member_mail', payload, 5, new.email_due_at)
  on conflict (id) do nothing;
  get diagnostics queued = row_count;
  if queued = 0 and new.email_due_at <= now() then
    insert into public.background_jobs (id, organization_id, kind, payload, max_attempts, next_run_at)
    values (prefix || slot || ':rest', new.organization_id, 'deliver_member_mail', payload, 5,
      to_timestamp((slot + 1) * 900) + interval '1 minute')
    on conflict (id) do nothing;
  end if;
  return null;
end $$;
revoke all on function private.queue_member_mail() from public, anon, authenticated;
create trigger queue_member_mail
  after insert on public.member_notifications
  for each row when (new.email_due_at is not null)
  execute function private.queue_member_mail();

-- 5. Alerts -------------------------------------------------------------------------
--
-- Hooked once here, as outbound_alert_changed is, because more than twenty
-- callers raise Alerts. A Routine's author gets routine_failed and no second
-- row. A flapping Alert notifies a Member at most once a day.
create function private.notify_alert_changed()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and old.status is not distinct from new.status then return null; end if;
  -- A notice never stops an Alert from being raised or resolved.
  begin
    if new.status = 'active' then
      insert into public.member_notifications (id, organization_id, recipient_id, kind, event, alert_id)
      select gen_random_uuid()::text, new.organization_id, who.member, 'alert_raised', who.event, new.id
      from (
        select distinct on (member) member, event from (
          select r.created_by as member, 'routine_failed' as event, 0 as rank
          from public.teammate_routines r
          join public.organization_members m
            on m.organization_id = r.organization_id and m.user_id = r.created_by
          where r.organization_id = new.organization_id and new.source_key = 'routine:' || r.id
          union all
          select member, 'alerts', 1 from private.members_with(new.organization_id, 'alerts:edit') member
        ) wanted
        order by member, rank
      ) who
      where not exists (
        select 1 from public.member_notifications n
        join public.alerts a on a.id = n.alert_id
        where n.recipient_id = who.member and n.organization_id = new.organization_id
          and n.created_at > now() - interval '24 hours'
          and (a.id = new.id or a.source_key = new.source_key)
      );
    else
      update public.member_notifications set read_at = now() where alert_id = new.id and read_at is null;
    end if;
  exception when others then
    raise warning 'Alert % notified nobody: %', new.id, sqlerrm;
  end;
  return null;
end $$;
revoke all on function private.notify_alert_changed() from public, anon, authenticated;
create trigger notify_alert_changed
  after insert or update of status on public.alerts
  for each row execute function private.notify_alert_changed();

-- 6. Approvals ----------------------------------------------------------------------
--
-- A Routine's stopped action has no requester, and only an Owner or an Admin
-- may decide it, so they are the ones told. The Member's own Ciele AI and the
-- Flows Agent ask in the open chat and are left out, and so is an Assistant's
-- remote tool, which has no Teammate and cannot be run from here.
create function private.notify_action_approval()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and old.status is not distinct from new.status then return null; end if;
  begin
    if tg_op = 'UPDATE' and new.status <> 'pending' then
      update public.member_notifications set read_at = now() where approval_id = new.id and read_at is null;
    elsif new.status = 'pending' and exists (
      select 1 from public.teammates t where t.id = new.teammate_id and t.system_kind is null
    ) then
      insert into public.member_notifications (id, organization_id, recipient_id, kind, approval_id, actor_teammate_id)
      select gen_random_uuid()::text, new.organization_id, m.user_id, 'approval_requested', new.id, new.teammate_id
      from public.organization_members m
      where m.organization_id = new.organization_id
        and case when new.requested_by is null then m.role in ('owner', 'admin') else m.user_id = new.requested_by end;
    end if;
  exception when others then
    raise warning 'Approval % notified nobody: %', new.id, sqlerrm;
  end;
  return null;
end $$;
revoke all on function private.notify_action_approval() from public, anon, authenticated;
create trigger notify_action_approval
  after insert or update of status on public.action_approvals
  for each row execute function private.notify_action_approval();

-- 7. Exports ------------------------------------------------------------------------

alter table public.export_jobs add column requested_by uuid references auth.users (id) on delete set null;
create index export_jobs_requested_by_idx on public.export_jobs (requested_by);

-- Whoever is signed in, whatever the row says. Null for a schedule and an API key.
create function private.stamp_export_requester()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.requested_by := auth.uid();
  elsif pg_trigger_depth() <= 1 then
    new.requested_by := old.requested_by;
  end if;
  return new;
end $$;
revoke all on function private.stamp_export_requester() from public, anon, authenticated;
create trigger stamp_export_requester
  before insert or update on public.export_jobs
  for each row execute function private.stamp_export_requester();

create function private.notify_export_ready()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status <> 'done' or old.status = 'done' or new.storage_path is null then return null; end if;
  begin
    insert into public.member_notifications (id, organization_id, recipient_id, kind, export_job_id)
    select gen_random_uuid()::text, new.organization_id, m.user_id, 'export_ready', new.id
    from public.organization_members m
    where m.organization_id = new.organization_id and (
      m.user_id = new.requested_by
      or exists (
        select 1 from public.export_schedules s
        where s.id = new.params ->> 'scheduleId' and s.organization_id = new.organization_id
          and m.user_id = any (s.recipient_member_ids)
      )
    );
  exception when others then
    raise warning 'Export % notified nobody: %', new.id, sqlerrm;
  end;
  return null;
end $$;
revoke all on function private.notify_export_ready() from public, anon, authenticated;
create trigger notify_export_ready
  after update of status on public.export_jobs
  for each row execute function private.notify_export_ready();

-- 8. Response targets ---------------------------------------------------------------

alter table public.response_targets
  add column warned_at timestamptz,
  add column missed_notified_at timestamptz;

-- Stamps the running clocks past a moment, then tells whoever answers for the
-- Conversation. The stamp is the claim, so two overlapping calls raise one row.
-- A clock found late raises only "late". p_org null means every Organization.
create function public.raise_response_target_notices(p_org uuid, p_now timestamptz, p_limit integer default 200)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  raised integer;
begin
  with due as (
    select t.id from public.response_targets t
    where t.done_at is null and (p_org is null or t.organization_id = p_org) and (
      (t.due_at < p_now and t.missed_notified_at is null)
      or (t.warn_at <= p_now and t.due_at >= p_now and t.warned_at is null)
    )
    order by t.due_at
    limit greatest(1, least(p_limit, 1000))
    for update skip locked
  ),
  claimed as (
    update public.response_targets t
    set warned_at = coalesce(t.warned_at, p_now),
        missed_notified_at = case when t.due_at < p_now then p_now end
    from due where t.id = due.id
    returning t.id, t.organization_id, t.conversation_id, t.help_desk_id, t.due_at < p_now as late
  ),
  holders as (
    select c.*, coalesce(conv.triage_assignee_id,
      case when conv.operator_state = 'held' then conv.operator_member_id end) as holder
    from claimed c join public.conversations conv on conv.id = c.conversation_id
  )
  insert into public.member_notifications
    (id, organization_id, recipient_id, kind, conversation_id, response_target_id)
  select gen_random_uuid()::text, h.organization_id, m.user_id,
    case when h.late then 'response_target_missed' else 'response_target_due_soon' end,
    h.conversation_id, h.id
  from holders h
  join public.organization_members m on m.organization_id = h.organization_id
  where case when h.holder is not null then m.user_id = h.holder else exists (
    select 1 from public.help_desk_operators o
    where o.help_desk_id = h.help_desk_id and o.organization_id = h.organization_id and o.member_id = m.user_id
  ) end;
  get diagnostics raised = row_count;
  return raised;
end $$;
revoke all on function public.raise_response_target_notices(uuid, timestamptz, integer) from public, anon, authenticated;
grant execute on function public.raise_response_target_notices(uuid, timestamptz, integer) to service_role;

create function private.settle_response_target_notices()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.member_notifications set read_at = now() where response_target_id = new.id and read_at is null;
  return null;
end $$;
revoke all on function private.settle_response_target_notices() from public, anon, authenticated;
create trigger settle_response_target_notices
  after update of done_at on public.response_targets
  for each row when (old.done_at is null and new.done_at is not null)
  execute function private.settle_response_target_notices();
