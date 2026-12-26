-- Presence: which Members have the same thing open right now, and who of them is
-- writing. It only informs. Take over stays the one lock, and `operator_presence`
-- (Available or Away) stays the one input to an assignment.
--
-- The table holds the current moment and nothing else: one row per person and
-- target, dropped by the person's own next beat after 90 seconds and by the
-- nightly sweep after a day. Nobody reads it directly. The function below checks
-- access, writes the caller's row and answers the others in one statement.
-- 'flow', 'task' and 'project' are ready for the later steps; no screen sends
-- them yet.

alter table public.profiles add column if not exists presence_visible boolean not null default true;
comment on column public.profiles.presence_visible is
  'Whether colleagues see where this person is. False also means that this person does not see them.';

create table public.member_presence (
  target_kind text not null check (target_kind in ('conversation', 'flow', 'task', 'project')),
  target_id text not null check (char_length(target_id) between 1 and 100),
  member_id uuid not null,
  organization_id uuid not null,
  -- In no index on purpose, so a beat is a cheap update.
  seen_at timestamptz not null default now(),
  writing text check (writing in ('reply', 'note', 'edit', 'comment')),
  writing_at timestamptz,
  primary key (target_kind, target_id, member_id),
  foreign key (organization_id, member_id)
    references public.organization_members (organization_id, user_id) on delete cascade
);
create index member_presence_member_idx on public.member_presence (organization_id, member_id);

-- No policy and no grant: only the function reads or writes it.
alter table public.member_presence enable row level security;
revoke all on public.member_presence from public, anon, authenticated;
grant all on public.member_presence to service_role;

-- Presence is visible only where the thing itself is.
create function private.can_see_presence(p_org uuid, p_kind text, p_id text)
returns boolean language sql stable security definer set search_path = '' as $$
  -- A real membership first: the helpers below also answer true for platform
  -- staff, who must never appear and never look.
  select exists (
    select 1 from public.organization_members m
    where m.organization_id = p_org and m.user_id = auth.uid()
  ) and case p_kind
    when 'conversation' then private.can_use_conversation_notes(p_id, p_org, 'inbox:view')
    when 'flow' then exists (
      select 1 from public.flows f
      join public.assistants a on a.id = f.assistant_id
      where f.id = p_id and a.organization_id = p_org
        and private.has_assistant_capability(a.id, 'flows:view')
    )
    when 'project' then private.has_capability(p_org, 'projects:view') and exists (
      select 1 from public.projects p
      where p.id = p_id and p.organization_id = p_org and private.can_read_project(p.id)
    )
    when 'task' then private.has_capability(p_org, 'projects:view') and exists (
      select 1 from public.tasks t
      where t.id = p_id and t.organization_id = p_org and private.can_read_project(t.project_id)
    )
    else false
  end
$$;
revoke all on function private.can_see_presence(uuid, text, text) from public, anon, authenticated;

create function public.touch_member_presence(
  p_org uuid,
  p_kind text,
  p_id text,
  p_writing text default null,
  p_leave boolean default false
)
returns table (member_id uuid, writing text)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  me uuid := auth.uid();
begin
  if p_leave then
    -- The caller's own row, so there is nothing to check.
    delete from public.member_presence p
    where p.target_kind = p_kind and p.target_id = p_id and p.member_id = me and p.organization_id = p_org;
    return;
  end if;

  if me is null or not coalesce(private.can_see_presence(p_org, p_kind, p_id), false) then
    raise exception 'Not found' using errcode = '42501';
  end if;

  if not coalesce((select f.presence_visible from public.profiles f where f.id = me), true) then
    delete from public.member_presence p where p.organization_id = p_org and p.member_id = me;
    return;
  end if;

  delete from public.member_presence p
  where p.organization_id = p_org and p.member_id = me and p.seen_at < now() - interval '90 seconds';

  -- A beat that says nothing about writing leaves it alone, so a second tab
  -- cannot clear what the first one is doing.
  insert into public.member_presence as p
    (target_kind, target_id, member_id, organization_id, seen_at, writing, writing_at)
  values (p_kind, p_id, me, p_org, now(), p_writing, case when p_writing is not null then now() end)
  on conflict (target_kind, target_id, member_id) do update set
    seen_at = excluded.seen_at,
    writing = coalesce(excluded.writing, p.writing),
    writing_at = coalesce(excluded.writing_at, p.writing_at);

  -- The profile is read again here, so hiding works at once and not when the
  -- last row runs out.
  return query
    select p.member_id, case when p.writing_at >= now() - interval '25 seconds' then p.writing end
    from public.member_presence p
    left join public.profiles f on f.id = p.member_id
    where p.target_kind = p_kind and p.target_id = p_id
      and p.organization_id = p_org
      and p.member_id <> me
      and p.seen_at >= now() - interval '90 seconds'
      and coalesce(f.presence_visible, true)
    order by p.member_id
    limit 20;
end $$;
revoke all on function public.touch_member_presence(uuid, text, text, text, boolean) from public, anon;
grant execute on function public.touch_member_presence(uuid, text, text, text, boolean) to authenticated;
comment on function public.touch_member_presence(uuid, text, text, text, boolean) is
  'One presence beat: records that the caller has the target open, or left it, and answers which other Members have it open now. Always about auth.uid().';

-- The nightly sweep removes the row of a person who never came back. Same body
-- as 20261104130000_data_retention.sql, the newest, plus the presence delete.
create or replace function public.sweep_runtime_ledgers(p_now timestamptz default now(),p_limit integer default 1000)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare result jsonb;
begin
  result := public.sweep_runtime_ledgers_before_audit(p_now,p_limit);
  delete from public.audit_log where id in (
    select a.id from public.audit_log a
    join public.organizations o on o.id = a.organization_id
    where a.created_at < p_now - make_interval(days => o.audit_retention_days)
    order by a.created_at, a.id
    limit greatest(0,least(p_limit,5000))
  );
  delete from public.member_presence where seen_at < p_now - interval '1 day';
  return result;
end $$;
revoke all on function public.sweep_runtime_ledgers(timestamptz,integer) from public,anon,authenticated;
grant execute on function public.sweep_runtime_ledgers(timestamptz,integer) to service_role;

notify pgrst, 'reload schema';
