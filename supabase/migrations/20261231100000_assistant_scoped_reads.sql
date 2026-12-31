-- A Member limited to some Assistants reads the messages, ticket submissions
-- and Visitor memories of those Assistants only.
--
-- The policies on `conversations` ask through `public.assistants`, whose own
-- policy applies the Member's Assistant access (20260716120000,
-- 20261104132000), so a hidden Assistant's Conversations were already hidden.
-- These three tables were not:
--
--   messages            asks private.can_access_conversation, a security
--                       definer function, which walks past the policy on
--                       `assistants` and checked membership alone
--   escalation_tickets  checked membership alone
--   memories            checked membership alone
--
-- The rule is now the one `conversations` has: rank 1 on the Assistant
-- through private.has_assistant_role. Not a Capability such as inbox:view,
-- because Insights reads messages as a Member who may hold insights:view and
-- no Inbox. Members who reach every Assistant see what they saw before.

-- 1. messages ---------------------------------------------------------------------------

-- The body of 20260929120100 with the Assistant branch asking about the
-- Assistant. The policy for a Member's own 'user' message asks it too.
create or replace function private.can_access_conversation(p_conversation_id text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.conversations c
    left join public.teammates t on t.id = c.teammate_id
    where c.id = p_conversation_id
      and (
        (c.assistant_id is not null and private.has_assistant_role(c.assistant_id, 1))
        or (
          c.teammate_id is not null
          and c.subject_type = 'member'
          and c.subject_id = (select auth.uid())::text
          and private.is_org_member(t.organization_id)
        )
      )
  )
$$;

-- 2. escalation_tickets and memories -------------------------------------------------------

-- The Organizations whose every Assistant the caller may open, the ones
-- created tomorrow included. Same question as private.orgs_with_every_assistant,
-- asked of access and not of one Capability.
create function private.orgs_reached_in_full()
returns setof uuid language sql stable security definer set search_path = public as $$
  select o.id from public.organizations o where private.is_platform_superuser()
  union
  select m.organization_id
  from public.organization_members m
  where m.user_id = (select auth.uid())
    and (
      m.role = 'owner'
      or (
        m.assistant_scope = 'all'
        and not exists (
          select 1
          from public.assistant_access aa
          join public.assistants a on a.id = aa.assistant_id
          where a.organization_id = m.organization_id
            and aa.user_id = m.user_id
            and aa.role = 'denied'
        )
      )
    )
$$;
revoke all on function private.orgs_reached_in_full() from public, anon;
grant execute on function private.orgs_reached_in_full() to authenticated, service_role;

-- Both rows point at the Conversation they came from, and lose the pointer
-- when it is deleted. Nobody can say then which Assistant it was, so only a
-- Member who reaches all of them still reads the row.
drop policy "members read escalation tickets" on public.escalation_tickets;
create policy "members read escalation tickets" on public.escalation_tickets
  for select using (
    organization_id in (select private.orgs_reached_in_full())
    or private.can_access_conversation(conversation_id)
  );

drop policy "members read memories" on public.memories;
create policy "members read memories" on public.memories
  for select using (
    organization_id in (select private.orgs_reached_in_full())
    or private.can_access_conversation(conversation_id)
  );

-- 3. The wipe stays whole --------------------------------------------------------------------

-- A DELETE reaches only the rows its caller can read, so a limited Member's
-- "Delete all" would now leave the other Assistants' memories of that person
-- and still report success. An erasure is whole or refused.
create function private.wipe_subject_memories(p_org uuid, p_subject text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_org not in (select private.orgs_with('memories:edit')) then
    raise exception 'Deleting Visitor memories needs its capability' using errcode = '42501';
  end if;
  delete from public.memories where organization_id = p_org and subject_id = p_subject;
end $$;
revoke all on function private.wipe_subject_memories(uuid, text) from public, anon;
grant execute on function private.wipe_subject_memories(uuid, text) to authenticated, service_role;

-- The body of 20260808123000. Only a Member's own call takes the new path: the
-- service role and erase_contact, which has its own check, delete as before.
create or replace function public.erase_subject_memories(
  p_organization_id uuid,
  p_subject_id text
)
returns void
language plpgsql
set search_path = public, private
as $$
begin
  -- Serialize this subject's wipe with every Memory INSERT. If an INSERT
  -- owns the lock first, the DELETE sees and removes it; if the wipe owns it
  -- first, reject_pre_erasure_memory observes the watermark after it resumes.
  perform pg_advisory_xact_lock(
    hashtextextended(p_organization_id::text || ':' || p_subject_id, 0)
  );

  insert into public.memory_erasure_watermarks (
    organization_id,
    subject_id,
    erased_at
  ) values (
    p_organization_id,
    p_subject_id,
    now()
  )
  on conflict (organization_id, subject_id)
  do update set erased_at = excluded.erased_at;

  if current_user = 'authenticated' then
    perform private.wipe_subject_memories(p_organization_id, p_subject_id);
  else
    delete from public.memories
    where organization_id = p_organization_id
      and subject_id = p_subject_id;
  end if;
end;
$$;
