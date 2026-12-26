-- Status, priority, Labels and assignee on a Conversation, so Members can sort
-- the Inbox as work.
--
-- None of it says who answers the Visitor: that stays `operator_state` and
-- `assigned_member_id`, the offer of a live wait. A Conversation is `open` when
-- a person has something to do, `closed` when they are done, and null while the
-- Assistant handles it. Triggers open and reopen, because the Widget, the turn
-- functions and the console all write here. No triage write moves `updated_at`:
-- it is the retention clock and the list cursor.

-- 1. The columns ------------------------------------------------------------------

alter table public.conversations
  add column triage_status text check (triage_status in ('open', 'closed')),
  add column triage_opened_at timestamptz,
  add column triage_closed_at timestamptz,
  add column triage_priority text not null default 'none'
    check (triage_priority in ('urgent', 'high', 'medium', 'low', 'none')),
  add column triage_label_ids text[] not null default '{}'
    constraint conversations_triage_label_count check (cardinality(triage_label_ids) <= 20),
  add column triage_assignee_id uuid references auth.users (id) on delete set null,
  add column triage_assigned_at timestamptz,
  add column triage_assigned_by uuid references auth.users (id) on delete set null;

create index conversations_triage_open_idx
  on public.conversations (assistant_id, updated_at desc, id desc) where triage_status = 'open';
create index conversations_triage_assignee_idx
  on public.conversations (triage_assignee_id) where triage_assignee_id is not null;
create index conversations_triage_assigned_by_idx
  on public.conversations (triage_assigned_by) where triage_assigned_by is not null;
create index conversations_triage_labels_idx
  on public.conversations using gin (triage_label_ids);

-- 2. Who may change them, and what changes them by itself -------------------------

create function private.guard_conversation_triage()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  org uuid;
begin
  -- A new Conversation and a Teammate's internal chat carry no triage.
  if tg_op = 'INSERT' or new.assistant_id is null then
    new.triage_status := null;
    new.triage_opened_at := null;
    new.triage_closed_at := null;
    new.triage_priority := 'none';
    new.triage_label_ids := '{}';
    new.triage_assignee_id := null;
    new.triage_assigned_at := null;
    new.triage_assigned_by := null;
    return new;
  end if;

  select organization_id into org from public.assistants where id = new.assistant_id;

  -- Before the automatic changes below, so a takeover needs inbox:operate alone.
  if (
    new.triage_status is distinct from old.triage_status
    or new.triage_priority is distinct from old.triage_priority
    or new.triage_label_ids is distinct from old.triage_label_ids
    or new.triage_assignee_id is distinct from old.triage_assignee_id
  ) and (select auth.uid()) is not null and pg_trigger_depth() = 1
    and not private.has_assistant_capability(new.assistant_id, 'inbox:triage') then
    raise exception 'Your Role cannot triage conversations of this assistant.' using errcode = '42501';
  end if;

  if new.triage_assignee_id is distinct from old.triage_assignee_id
    and new.triage_assignee_id is not null
    and not exists (
      select 1 from public.organization_members m
      where m.organization_id = org and m.user_id = new.triage_assignee_id
    ) then
    raise exception 'The assignee is not a member of this organization.' using errcode = '42501';
  end if;
  if new.triage_label_ids is distinct from old.triage_label_ids
    and exists (
      select 1 from unnest(new.triage_label_ids) as added (id)
      where not added.id = any (old.triage_label_ids)
        and not exists (
          select 1 from public.task_labels l where l.id = added.id and l.organization_id = org
        )
    ) then
    raise exception 'That label does not belong to this organization.' using errcode = '42501';
  end if;

  if (new.operator_state = 'waiting' and (
        old.operator_state <> 'waiting' or new.waiting_since is distinct from old.waiting_since))
    or (new.operator_state = 'held' and old.operator_state <> 'held')
    or (new.metadata ->> 'escalated' = 'true' and (
        old.metadata ->> 'escalated' is distinct from 'true'
        or new.metadata ->> 'escalatedAt' is distinct from old.metadata ->> 'escalatedAt'))
    or (new.triage_status is null and new.triage_assignee_id is not null
        and new.triage_assignee_id is distinct from old.triage_assignee_id) then
    new.triage_status := 'open';
  end if;
  if new.operator_state = 'held' and old.operator_state <> 'held'
    and new.triage_assignee_id is null then
    -- The holder may be a platform superuser, who is no Member here.
    select m.user_id into new.triage_assignee_id
    from public.organization_members m
    where m.organization_id = org and m.user_id = new.operator_member_id;
    new.triage_assigned_by := new.triage_assignee_id;
  end if;

  -- The times are always the database's, whatever the caller sent.
  if new.triage_status is distinct from old.triage_status then
    new.triage_opened_at := case when new.triage_status = 'open' then clock_timestamp() end;
    new.triage_closed_at := case when new.triage_status = 'closed' then clock_timestamp() end;
  else
    new.triage_opened_at := old.triage_opened_at;
    new.triage_closed_at := old.triage_closed_at;
  end if;
  if new.triage_assignee_id is distinct from old.triage_assignee_id then
    new.triage_assigned_at := case when new.triage_assignee_id is not null then clock_timestamp() end;
    new.triage_assigned_by := case when new.triage_assignee_id is not null
      then coalesce((select auth.uid()), new.triage_assigned_by) end;
  else
    new.triage_assigned_at := old.triage_assigned_at;
    -- Only an account deletion clears it, through its foreign key.
    if pg_trigger_depth() = 1 then
      new.triage_assigned_by := old.triage_assigned_by;
    end if;
  end if;
  return new;
end $$;
revoke all on function private.guard_conversation_triage() from public, anon, authenticated;
create trigger guard_conversation_triage
  before insert or update of
    triage_status, triage_opened_at, triage_closed_at, triage_priority, triage_label_ids,
    triage_assignee_id, triage_assigned_at, triage_assigned_by,
    metadata, operator_state, operator_member_id, waiting_since
  on public.conversations
  for each row execute function private.guard_conversation_triage();

-- A new Visitor message reopens a closed Conversation, whoever inserts it.
create function private.reopen_conversation()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.conversations
     set triage_status = 'open'
   where id = new.conversation_id and triage_status = 'closed';
  return null;
end $$;
revoke all on function private.reopen_conversation() from public, anon, authenticated;
create trigger messages_reopen_conversation
  after insert on public.messages
  for each row when (new.role = 'user')
  execute function private.reopen_conversation();

-- A Member who leaves is unassigned; the Conversation keeps its status.
create function private.unassign_departed_conversations()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.conversations c
     set triage_assignee_id = null
    from public.assistants a
   where a.id = c.assistant_id
     and a.organization_id = old.organization_id
     and c.triage_assignee_id = old.user_id;
  return old;
end $$;
revoke all on function private.unassign_departed_conversations() from public, anon, authenticated;
create trigger organization_members_unassign_conversations
  after delete on public.organization_members
  for each row execute function private.unassign_departed_conversations();

create function private.drop_conversation_label()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.conversations
     set triage_label_ids = array_remove(triage_label_ids, old.id)
   where triage_label_ids @> array[old.id];
  return old;
end $$;
revoke all on function private.drop_conversation_label() from public, anon, authenticated;
create trigger task_labels_drop_from_conversations
  after delete on public.task_labels
  for each row execute function private.drop_conversation_label();

-- 3. One change over many Conversations -------------------------------------------

-- Keys absent from the patch are kept. A close leaves out a Conversation that a
-- Member holds or a Visitor waits in, which settles the race with a takeover.
-- The expiry of a wait is `waitExpiresAt` in packages/core.
create function public.triage_conversations(p_ids text[], p_patch jsonb, p_actor uuid default null)
returns setof public.conversations
language sql
security invoker
set search_path = public
as $$
  update public.conversations c
     set triage_status = case when p_patch ? 'status' then p_patch ->> 'status' else c.triage_status end,
         triage_priority = coalesce(p_patch ->> 'priority', c.triage_priority),
         triage_assignee_id = case
           when p_patch ? 'assigneeId' then (p_patch ->> 'assigneeId')::uuid
           else c.triage_assignee_id
         end,
         triage_assigned_by = case when p_patch ? 'assigneeId' then p_actor else c.triage_assigned_by end,
         triage_label_ids = array(
           select picked.id
           from unnest(
             c.triage_label_ids
             || array(select jsonb_array_elements_text(coalesce(p_patch -> 'addLabelIds', '[]'::jsonb)))
           ) with ordinality as picked (id, position)
           where not coalesce(p_patch -> 'removeLabelIds', '[]'::jsonb) ? picked.id
           group by picked.id
           order by min(picked.position)
         )
   where c.id = any (p_ids)
     and c.assistant_id is not null
     and not (
       coalesce(p_patch ->> 'status', '') = 'closed'
       and (
         c.operator_state = 'held'
         or (c.operator_state = 'waiting'
             and c.waiting_since + coalesce(c.wait_timeout_minutes, 5) * interval '1 minute' > now())
       )
     )
  returning c.*
$$;
revoke all on function public.triage_conversations(text[], jsonb, uuid) from public, anon;
grant execute on function public.triage_conversations(text[], jsonb, uuid) to authenticated, service_role;

-- 4. The Inbox page ---------------------------------------------------------------

-- Same body as 20261225130000_inbox_page_before_messages.sql, plus four filters
-- and eight columns. Dropped first: new arguments would make a second overload
-- that PostgREST cannot choose between, and the result type changes.
drop function public.get_inbox_page(
  uuid, integer, timestamptz, text, text, text, text, text, text, date, date,
  text, text, text, text[], text, text, text
);
create function public.get_inbox_page(
  p_organization_id uuid,
  p_limit integer default 50,
  p_cursor_updated_at timestamptz default null,
  p_cursor_id text default null,
  p_search text default null,
  p_user_info text default null,
  p_location text default null,
  p_city text default null,
  p_role text default null,
  p_from date default null,
  p_to date default null,
  p_assistant_id text default null,
  p_language text default null,
  p_workflow text default null,
  p_conversation_ids text[] default null,
  p_feedback text default null,
  p_escalation text default null,
  p_staff text default null,
  p_triage_status text default null,
  p_triage_priority text default null,
  p_triage_assignee text default null,
  p_triage_label text default null
)
returns table (
  id text,
  assistant_id text,
  subject_type text,
  subject_id text,
  collection_id text,
  title text,
  metadata jsonb,
  pinned boolean,
  created_at timestamptz,
  updated_at timestamptz,
  assistant_title text,
  collection_name text,
  message_count bigint,
  flow_names text[],
  notification_only boolean,
  feedback smallint,
  triage_status text,
  triage_opened_at timestamptz,
  triage_closed_at timestamptz,
  triage_priority text,
  triage_label_ids text[],
  triage_assignee_id uuid,
  triage_assigned_at timestamptz,
  triage_assigned_by uuid
)
language sql
security invoker
set search_path = public
as $$
  with page as (
    select c.*, a.title as assistant_title
    from public.conversations c
    join public.assistants a on a.id = c.assistant_id
    where a.organization_id = p_organization_id
      and (p_from is null or c.updated_at >= p_from::timestamptz)
      and (p_to is null or c.updated_at < (p_to + 1)::timestamptz)
      and (p_assistant_id is null or c.assistant_id = p_assistant_id)
      and (p_location is null or c.metadata ->> 'location' = p_location)
      and (p_city is null or c.metadata ->> 'city' = p_city)
      and (p_role is null or c.metadata ->> 'userRole' = p_role)
      and (p_language is null or c.metadata ->> 'language' = p_language)
      and (
        p_search is null
        or position(lower(p_search) in lower(c.title)) > 0
        or position(lower(p_search) in lower(c.subject_id)) > 0
        or position(lower(p_search) in lower(coalesce(c.metadata ->> 'userEmail', ''))) > 0
        or position(lower(p_search) in lower(coalesce(c.metadata ->> 'userName', ''))) > 0
        or position(
          lower(p_search) in lower(
            coalesce(
              nullif(c.metadata ->> 'userName', ''),
              nullif(split_part(c.metadata ->> 'userEmail', '@', 1), ''),
              nullif(c.metadata ->> 'ssoClaimValue', ''),
              case
                when c.subject_type = 'member' then 'Member'
                when c.subject_type = 'sso' then 'Signed-in user'
                else 'Visitor'
              end
            )
          )
        ) > 0
      )
      and (
        p_user_info is null
        or position(lower(p_user_info) in lower(c.subject_id)) > 0
        or position(lower(p_user_info) in lower(coalesce(c.metadata ->> 'userEmail', ''))) > 0
        or position(lower(p_user_info) in lower(coalesce(c.metadata ->> 'userName', ''))) > 0
        or position(lower(p_user_info) in lower(coalesce(c.metadata ->> 'userRole', ''))) > 0
      )
      and (
        p_workflow is null
        or exists (
          select 1 from public.messages m
          where m.conversation_id = c.id and m.flow_name = p_workflow
        )
      )
      and (p_conversation_ids is null or c.id = any(p_conversation_ids))
      and (
        p_feedback is null
        or (p_feedback = 'up' and exists (
          select 1 from public.messages m
          where m.conversation_id = c.id and m.feedback = 1
        ))
        or (p_feedback = 'down' and exists (
          select 1 from public.messages m
          where m.conversation_id = c.id and m.feedback = -1
        ))
        or (
          p_feedback = 'neutral'
          and exists (
            select 1 from public.messages m
            where m.conversation_id = c.id
              and m.feedback_reaction = 'neutral'
          )
        )
      )
      and (
        p_escalation is null
        or (
          p_escalation = 'escalated'
          and coalesce((c.metadata ->> 'escalated')::boolean, false)
        )
        or (
          p_escalation = 'not_escalated'
          and not coalesce((c.metadata ->> 'escalated')::boolean, false)
        )
      )
      and (
        coalesce(p_staff, '') = 'include'
        or (coalesce(p_staff, '') = 'only' and c.subject_type = 'member')
        or (coalesce(p_staff, '') = '' and c.subject_type <> 'member')
      )
      and (
        p_triage_status is null
        or c.triage_status = p_triage_status
        or (p_triage_status = 'none' and c.triage_status is null)
      )
      and (p_triage_priority is null or c.triage_priority = p_triage_priority)
      and (
        p_triage_assignee is null
        or c.triage_assignee_id::text = p_triage_assignee
        or (p_triage_assignee = 'none' and c.triage_assignee_id is null)
      )
      and (p_triage_label is null or c.triage_label_ids @> array[p_triage_label])
      and (
        p_cursor_updated_at is null
        or (c.updated_at, c.id) < (p_cursor_updated_at, p_cursor_id)
      )
    order by c.updated_at desc, c.id desc
    limit least(greatest(coalesce(p_limit, 50), 1), 100) + 1
  )
  select
    c.id,
    c.assistant_id,
    c.subject_type,
    c.subject_id,
    c.collection_id,
    c.title,
    coalesce(c.metadata, '{}'::jsonb) as metadata,
    c.pinned,
    c.created_at,
    c.updated_at,
    c.assistant_title,
    kc.name as collection_name,
    coalesce(ms.message_count, 0) as message_count,
    coalesce(ms.flow_names, '{}'::text[]) as flow_names,
    coalesce(ms.message_count > 0 and ms.all_proactive, false) as notification_only,
    case
      when coalesce(ms.has_positive, false) then 1::smallint
      when coalesce(ms.has_negative, false) then -1::smallint
      else 0::smallint
    end as feedback,
    c.triage_status,
    c.triage_opened_at,
    c.triage_closed_at,
    c.triage_priority,
    c.triage_label_ids,
    c.triage_assignee_id,
    c.triage_assigned_at,
    c.triage_assigned_by
  from page c
  left join public.knowledge_collections kc on kc.id = c.collection_id
  left join lateral (
    select
      count(*)::bigint as message_count,
      coalesce(
        array_agg(distinct m.flow_name order by m.flow_name)
          filter (where m.flow_name is not null),
        '{}'::text[]
      ) as flow_names,
      coalesce(bool_and(m.proactive), false) as all_proactive,
      coalesce(bool_or(m.feedback = 1), false) as has_positive,
      coalesce(bool_or(m.feedback = -1), false) as has_negative
    from public.messages m
    where m.conversation_id = c.id
  ) ms on true
  order by c.updated_at desc, c.id desc;
$$;

revoke execute on function public.get_inbox_page(
  uuid, integer, timestamptz, text, text, text, text, text, text, date, date,
  text, text, text, text[], text, text, text,
  text, text, text, text
) from public, anon;
grant execute on function public.get_inbox_page(
  uuid, integer, timestamptz, text, text, text, text, text, text, date, date,
  text, text, text, text[], text, text, text,
  text, text, text, text
) to authenticated, service_role;

-- Same body as 20261023120000_assistant_portability_reports_moderation.sql, plus
-- the four filters.
create or replace function public.get_flagged_inbox_page(p_organization_id uuid,p_query jsonb) returns jsonb
language sql stable security invoker set search_path='' as $$
 select coalesce(jsonb_agg(to_jsonb(page)),'[]'::jsonb) from public.get_inbox_page(
  p_organization_id=>p_organization_id, p_limit=>(p_query->>'p_limit')::integer,
  p_cursor_updated_at=>(p_query->>'p_cursor_updated_at')::timestamptz,p_cursor_id=>p_query->>'p_cursor_id',
  p_search=>p_query->>'p_search',p_user_info=>p_query->>'p_user_info',p_location=>p_query->>'p_location',
  p_city=>p_query->>'p_city',p_role=>p_query->>'p_role',p_from=>(p_query->>'p_from')::date,p_to=>(p_query->>'p_to')::date,
  p_assistant_id=>p_query->>'p_assistant_id',p_language=>p_query->>'p_language',p_workflow=>p_query->>'p_workflow',
  p_conversation_ids=>array(select c.id from public.conversations c join public.assistants a on a.id=c.assistant_id
    where a.organization_id=p_organization_id and c.metadata @> '{"flaggedAnswer":true}'::jsonb
      and (jsonb_typeof(p_query->'p_conversation_ids') is distinct from 'array' or c.id in (select jsonb_array_elements_text(case when jsonb_typeof(p_query->'p_conversation_ids')='array' then p_query->'p_conversation_ids' else '[]'::jsonb end)))),
  p_feedback=>p_query->>'p_feedback',p_escalation=>p_query->>'p_escalation',p_staff=>p_query->>'p_staff',
  p_triage_status=>p_query->>'p_triage_status',p_triage_priority=>p_query->>'p_triage_priority',
  p_triage_assignee=>p_query->>'p_triage_assignee',p_triage_label=>p_query->>'p_triage_label'
 ) page;
$$;
revoke all on function public.get_flagged_inbox_page(uuid,jsonb) from public,anon;
grant execute on function public.get_flagged_inbox_page(uuid,jsonb) to authenticated,service_role;

-- 5. What is held right now ---------------------------------------------------------

-- Somebody is working on these. Older escalations stay without a status: nobody
-- can tell which of them are done.
update public.conversations c
   set triage_status = 'open',
       triage_assignee_id = (
         select m.user_id
         from public.assistants a
         join public.organization_members m
           on m.organization_id = a.organization_id and m.user_id = c.operator_member_id
         where a.id = c.assistant_id
       )
 where c.operator_state = 'held' and c.assistant_id is not null;
