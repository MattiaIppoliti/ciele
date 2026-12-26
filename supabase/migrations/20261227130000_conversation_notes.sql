-- Internal Notes: what Members write to each other about a Conversation in the
-- Inbox. A table of its own and never a `messages` row, because the Widget, a
-- model, an export and an escalation all read `messages`.

-- 1. The notes --------------------------------------------------------------------

create table public.conversation_notes (
  id text primary key,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  conversation_id text not null references public.conversations (id) on delete cascade,
  author_member_id uuid references auth.users (id) on delete set null,
  body text not null check (char_length(body) between 1 and 10000),
  mentions uuid[] not null default '{}',
  created_at timestamptz not null default now(),
  edited_at timestamptz,
  deleted_at timestamptz
);
create index conversation_notes_conversation_idx on public.conversation_notes (conversation_id, created_at);
create index conversation_notes_org_idx on public.conversation_notes (organization_id, created_at);
create index conversation_notes_author_idx on public.conversation_notes (author_member_id);
create index conversation_notes_deleted_idx on public.conversation_notes (deleted_at, id) where deleted_at is not null;

-- The caller's Capability on the Conversation's Assistant. A Teammate
-- Conversation has no Assistant, so it answers false. Not
-- `private.can_access_conversation`, which asks about membership only.
create function private.can_use_conversation_notes(p_conversation text, p_org uuid, p_capability text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from public.conversations c
    join public.assistants a on a.id = c.assistant_id
    where c.id = p_conversation
      and a.organization_id = p_org
      and private.has_assistant_capability(a.id, p_capability)
  )
$$;
revoke all on function private.can_use_conversation_notes(text, uuid, text) from public, anon;
grant execute on function private.can_use_conversation_notes(text, uuid, text) to authenticated, service_role;

alter table public.conversation_notes enable row level security;
-- A deleted note stays readable to its author alone, for the Undo.
create policy "members read conversation notes" on public.conversation_notes
  for select using (
    (deleted_at is null or author_member_id = (select auth.uid()))
    and private.can_use_conversation_notes(conversation_id, organization_id, 'inbox:view')
  );
create policy "members write their conversation notes" on public.conversation_notes
  for insert with check (
    author_member_id = (select auth.uid())
    and private.can_use_conversation_notes(conversation_id, organization_id, 'inbox:triage')
  );
create policy "authors change their conversation notes" on public.conversation_notes
  for update using (
    author_member_id = (select auth.uid())
    and private.can_use_conversation_notes(conversation_id, organization_id, 'inbox:triage')
  ) with check (
    author_member_id = (select auth.uid())
    and private.can_use_conversation_notes(conversation_id, organization_id, 'inbox:triage')
  );
-- No delete policy: a delete is soft, and only the service role removes rows.

-- Which column changed is a trigger's business, not a policy's.
create function private.guard_conversation_note()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.mentions := private.derive_comment_mentions(new.body);
  if tg_op = 'UPDATE' then
    if pg_trigger_depth() <= 1 and (
      new.conversation_id is distinct from old.conversation_id
      or new.organization_id is distinct from old.organization_id
      or new.author_member_id is distinct from old.author_member_id
      or new.created_at is distinct from old.created_at
    ) then
      raise exception 'A note''s Conversation, author and time never change.' using errcode = '42501';
    end if;
    if (
      new.body is distinct from old.body
      or (new.deleted_at is not null and new.deleted_at is distinct from old.deleted_at)
    ) and exists (
      select 1 from public.conversations c where c.id = new.conversation_id and c.legal_hold
    ) then
      raise exception 'This conversation is under legal hold. Its notes cannot be edited or deleted.' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;
revoke all on function private.guard_conversation_note() from public, anon, authenticated;
create trigger guard_conversation_note
  before insert or update on public.conversation_notes
  for each row execute function private.guard_conversation_note();

-- 2. A mention in a note is a Member Notification ---------------------------------

alter table public.member_notifications
  add column note_id text references public.conversation_notes (id) on delete cascade;
create index member_notifications_note_idx on public.member_notifications (note_id);

-- Both checks are restated in full from 20261023140000_operator_delivery_presence.sql,
-- the newest migration that set them.
alter table public.member_notifications drop constraint member_notifications_kind_check;
alter table public.member_notifications add constraint member_notifications_kind_check
  check (kind in ('assigned', 'mentioned', 'commented', 'status_changed', 'conversation_assigned', 'conversation_mentioned'));
alter table public.member_notifications drop constraint member_notifications_target_check;
alter table public.member_notifications add constraint member_notifications_target_check check (
  (
    kind in ('conversation_assigned', 'conversation_mentioned')
    and conversation_id is not null and project_id is null and task_id is null and comment_id is null
    and (note_id is not null) = (kind = 'conversation_mentioned')
  )
  or (
    kind not in ('conversation_assigned', 'conversation_mentioned')
    and conversation_id is null and note_id is null and project_id is not null and task_id is not null
  )
);

-- Same body as 20261012020000_work_write_guards.sql, plus the two Conversation
-- columns: a recipient could point their own row at another Conversation.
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
    or new.actor_member_id is distinct from old.actor_member_id
    or new.actor_teammate_id is distinct from old.actor_teammate_id
    or new.created_at is distinct from old.created_at
  ) then
    raise exception 'A notification only changes how its recipient filed it.' using errcode = '42501';
  end if;
  return new;
end $$;

-- 3. Retention --------------------------------------------------------------------

-- Makes a deleted note final once its Undo is over, as
-- purge_deleted_task_comments does for a Task comment. Never under legal hold.
create function public.purge_deleted_conversation_notes(
  p_cutoff timestamptz,
  p_limit integer default 5000
)
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  purged integer;
begin
  delete from public.conversation_notes
  where id in (
    select n.id
    from public.conversation_notes n
    join public.conversations c on c.id = n.conversation_id
    where n.deleted_at is not null and n.deleted_at < p_cutoff
      and c.legal_hold = false
    order by n.deleted_at, n.id
    limit greatest(p_limit, 1)
  );
  get diagnostics purged = row_count;
  return purged;
end;
$$;
revoke all on function public.purge_deleted_conversation_notes(timestamptz, integer) from public, anon, authenticated;
grant execute on function public.purge_deleted_conversation_notes(timestamptz, integer) to service_role;

-- Notes follow the Messages window, because they often quote the Visitor. Same
-- body as 20261227120000_conversation_summary.sql, plus the last DELETE. The
-- count stays the messages' alone, and a note never stamps
-- messages_deleted_through.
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
$$;

comment on function public.delete_expired_messages(uuid, timestamptz, integer) is
  'Deletes up to p_limit of one Organization''s messages created before the cutoff, oldest first, skipping legal holds, records the newest deleted time on each Conversation and removes its stored summaries. Also deletes up to p_limit internal notes past the same cutoff, which are not counted. Idempotent; call again until it returns less than p_limit.';

revoke all on function public.delete_expired_messages(uuid, timestamptz, integer) from public, anon, authenticated;
grant execute on function public.delete_expired_messages(uuid, timestamptz, integer) to service_role;
