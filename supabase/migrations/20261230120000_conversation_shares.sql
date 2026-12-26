-- Share a chat: a Member gives colleagues of the same Organization a link to
-- one of their own chats with a Teammate or Ciele AI.
--
-- A share is a row that points at the Conversation and says up to when it was
-- shared. No transcript is copied, so a deleted chat or message is gone from the
-- link too. The policies on `conversations` and `messages` do not change: they
-- would hand a colleague the trace, the metadata and a way to write. A colleague
-- reads through `read_shared_chat`, which names every part of a reply it returns.
--
-- Not in private.trash_manifest: a share hangs off a Conversation, and a
-- Teammate in the Trash keeps its Conversations.

-- 1. The table ----------------------------------------------------------------------

create table public.conversation_shares (
  -- The link itself: 122 random bits.
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  conversation_id text not null unique references public.conversations (id) on delete cascade,
  member_id uuid not null references auth.users (id) on delete cascade,
  -- The newest shared message. The trigger sets it, never the caller.
  shared_through timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index conversation_shares_member_idx on public.conversation_shares (organization_id, member_id);
create index conversation_shares_user_idx on public.conversation_shares (member_id);

-- The caller's own chat, with a Teammate the whole Organization can see.
create function private.can_share_conversation(p_conversation text, p_org uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from public.conversations c
    join public.teammates t on t.id = c.teammate_id
    where c.id = p_conversation
      and t.organization_id = p_org
      and t.visibility = 'org'
      and t.system_kind is distinct from 'flows_agent'
      and c.subject_type = 'member'
      and c.subject_id = (select auth.uid())::text
      and private.has_capability(p_org, 'teammates:use')
  )
$$;
revoke all on function private.can_share_conversation(text, uuid) from public, anon;
grant execute on function private.can_share_conversation(text, uuid) to authenticated, service_role;

alter table public.conversation_shares enable row level security;
-- The owner's alone, so nobody can list the links of a colleague.
create policy "members read their chat shares" on public.conversation_shares
  for select using (member_id = (select auth.uid()) and private.is_org_member(organization_id));
create policy "members share their chats" on public.conversation_shares
  for insert with check (
    member_id = (select auth.uid()) and private.can_share_conversation(conversation_id, organization_id)
  );
create policy "members refresh their chat shares" on public.conversation_shares
  for update using (
    member_id = (select auth.uid()) and private.can_share_conversation(conversation_id, organization_id)
  ) with check (
    member_id = (select auth.uid()) and private.can_share_conversation(conversation_id, organization_id)
  );
-- Stopping works also when sharing no longer would.
create policy "members stop their chat shares" on public.conversation_shares
  for delete using (member_id = (select auth.uid()) and private.is_org_member(organization_id));
revoke all on public.conversation_shares from public, anon;
grant select, insert, update, delete on public.conversation_shares to authenticated;
grant all on public.conversation_shares to service_role;

create function private.guard_conversation_share()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and (
    new.id is distinct from old.id
    or new.organization_id is distinct from old.organization_id
    or new.conversation_id is distinct from old.conversation_id
    or new.member_id is distinct from old.member_id
    or new.created_at is distinct from old.created_at
  ) then
    raise exception 'A shared chat keeps its link, its chat and its owner.' using errcode = '42501';
  end if;
  select max(m.created_at) into new.shared_through
    from public.messages m where m.conversation_id = new.conversation_id;
  if new.shared_through is null then
    raise exception 'This chat has no messages to share.' using errcode = '23514';
  end if;
  new.updated_at := now();
  return new;
end $$;
revoke all on function private.guard_conversation_share() from public, anon, authenticated;
create trigger guard_conversation_share
  before insert or update on public.conversation_shares
  for each row execute function private.guard_conversation_share();

-- Leaving the Organization ends the links.
create function private.remove_departed_member_shares()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  delete from public.conversation_shares
  where organization_id = old.organization_id and member_id = old.user_id;
  return old;
end $$;
revoke all on function private.remove_departed_member_shares() from public, anon, authenticated;
create trigger organization_members_remove_shares
  after delete on public.organization_members
  for each row execute function private.remove_departed_member_shares();

-- 2. Reading -------------------------------------------------------------------------

-- One object, or null for every reason not to show it. The reply parts are named:
-- a new kind of part stays private until somebody adds it here and to
-- `sharedReplyParts` in packages/core, which the contract suite compares with this.
create function public.read_shared_chat(p_share_id uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'organizationId', s.organization_id,
    'memberId', s.member_id,
    'teammateId', c.teammate_id,
    'title', c.title,
    'sharedAt', s.created_at,
    'sharedThrough', s.shared_through,
    'messagesDeletedThrough', c.messages_deleted_through,
    'messages', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', m.id, 'role', m.role, 'createdAt', m.created_at,
          'content', parts.content, 'omitted', parts.omitted
        ) order by m.created_at, m.seq)
      from public.messages m
      cross join lateral (
        select
          coalesce(jsonb_agg(kept.part order by kept.n) filter (where kept.part is not null), '[]') as content,
          coalesce(bool_or(kept.kind in ('action_approval', 'teammate_referral')), false) as omitted
        from (
          select p.n, p.value ->> 'type' as kind,
            case
              when p.value ->> 'type' in ('text', 'clarify') then p.value
              when p.value ->> 'type' = 'component'
                and p.value ->> 'name' in ('table', 'records_table', 'filter_table') then p.value
              when p.value ->> 'type' = 'sources' then (
                -- A citation older than its Source id is judged by its Concept.
                select jsonb_set(p.value, '{sources}', jsonb_agg(i.value order by i.n))
                from jsonb_array_elements(
                  case when jsonb_typeof(p.value -> 'sources') = 'array' then p.value -> 'sources' else '[]' end
                ) with ordinality i(value, n)
                left join public.concepts k on i.value ->> 'sourceId' is null and k.id = i.value ->> 'conceptId'
                where coalesce(i.value ->> 'sourceId', k.source_id) is null
                  or private.can_read_source(coalesce(i.value ->> 'sourceId', k.source_id))
                having count(*) > 0
              )
            end as part
          from jsonb_array_elements(
            case when jsonb_typeof(m.content) = 'array' then m.content else '[]' end
          ) with ordinality p(value, n)
        ) kept
      ) parts
      where m.conversation_id = s.conversation_id
        and m.created_at <= s.shared_through
        and m.role in ('user', 'assistant')
    ), '[]')
  )
  from public.conversation_shares s
  join public.conversations c on c.id = s.conversation_id
  join public.teammates t on t.id = c.teammate_id
  where s.id = p_share_id
    and t.visibility = 'org'
    and private.has_capability(s.organization_id, 'teammates:view')
$$;
revoke all on function public.read_shared_chat(uuid) from public, anon;
grant execute on function public.read_shared_chat(uuid) to authenticated, service_role;
