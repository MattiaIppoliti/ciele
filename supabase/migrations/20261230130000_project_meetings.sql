-- Meetings inside a Project: a title, a day, the people, and what came out of
-- it (a summary, decisions, the Tasks created from it).
--
-- Access is the Project's, as for its files: whoever reads the Project reads
-- its meetings, whoever changes the Project changes them.

create table public.project_meetings (
  id text primary key,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  project_id text not null,
  title text not null check (char_length(title) between 1 and 200),
  met_on date not null,
  -- Members who were there. No foreign key: one who left stays on the record.
  attendee_ids uuid[] not null default '{}' check (cardinality(attendee_ids) <= 100),
  guests text not null default '' check (char_length(guests) <= 500),
  summary text not null default '' check (char_length(summary) <= 5000),
  decisions text[] not null default '{}'
    check (cardinality(decisions) <= 20 and char_length(array_to_string(decisions, '')) <= 10000),
  -- The model that wrote the summary and decisions. A manual edit clears it.
  notes_model text,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (project_id, organization_id)
    references public.projects (id, organization_id) on delete cascade,
  unique (id, project_id),
  unique (id, organization_id)
);

create index project_meetings_project_idx on public.project_meetings (project_id, organization_id);
create index project_meetings_day_idx on public.project_meetings (project_id, met_on desc);
create index project_meetings_org_idx on public.project_meetings (organization_id);
create index project_meetings_created_by_idx on public.project_meetings (created_by);

alter table public.project_meetings enable row level security;
create policy "readers see meetings" on public.project_meetings
  for select using (private.can_read_project(project_id));
create policy "editors add meetings" on public.project_meetings
  for insert with check (
    private.can_write_project(project_id)
    and organization_id = private.project_org(project_id)
    and created_by = (select auth.uid())
  );
create policy "editors change meetings" on public.project_meetings
  for update using (private.can_write_project(project_id))
  with check (
    private.can_write_project(project_id)
    and organization_id = private.project_org(project_id)
  );
create policy "editors delete meetings" on public.project_meetings
  for delete using (private.can_write_project(project_id));

-- A table of its own, so a list of meetings never loads the words that were
-- said and retention can delete them while the meeting stays. `created_at` is
-- the day the transcript was added, and a replaced one starts again.
create table public.meeting_transcripts (
  id text primary key,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  project_id text not null,
  meeting_id text not null unique,
  body text not null check (char_length(body) between 1 and 200000),
  created_at timestamptz not null default now(),
  foreign key (meeting_id, project_id)
    references public.project_meetings (id, project_id) on delete cascade
);

create index meeting_transcripts_meeting_idx on public.meeting_transcripts (meeting_id, project_id);
create index meeting_transcripts_retention_idx on public.meeting_transcripts (organization_id, created_at, id);

alter table public.meeting_transcripts enable row level security;
create policy "readers see transcripts" on public.meeting_transcripts
  for select using (private.can_read_project(project_id));
create policy "editors add transcripts" on public.meeting_transcripts
  for insert with check (
    private.can_write_project(project_id)
    and organization_id = private.project_org(project_id)
  );
create policy "editors replace transcripts" on public.meeting_transcripts
  for update using (private.can_write_project(project_id))
  with check (
    private.can_write_project(project_id)
    and organization_id = private.project_org(project_id)
  );
create policy "editors delete transcripts" on public.meeting_transcripts
  for delete using (private.can_write_project(project_id));

-- The meeting a Task came from. The Task outlives it.
alter table public.tasks add column meeting_id text;
alter table public.tasks add constraint tasks_meeting_fkey
  foreign key (meeting_id, organization_id)
  references public.project_meetings (id, organization_id) on delete set null (meeting_id);
create index tasks_meeting_idx on public.tasks (meeting_id, organization_id) where meeting_id is not null;

-- The summary and decisions are metered under their own stage. The list is
-- restated in full from 20261229140100_task_suggestion_stage.sql, the newest
-- migration that set it.
alter table public.ai_usage drop constraint if exists ai_usage_stage_check;
alter table public.ai_usage add constraint ai_usage_stage_check
  check (stage in (
    'classify', 'generate', 'embed', 'enrich', 'verify', 'goal_eval',
    'evaluation', 'compost', 'improvement_proposal', 'graph_search',
    'graph_cognify', 'rerank', 'memory_extract', 'agent_memory', 'decide',
    'escalation_summary', 'operator_draft', 'conversation_summary',
    'task_suggestion', 'meeting_notes'
  ));

-- Transcripts follow the Organization's transcript window with the Work
-- Activity. The body is the one of 20261009170000_work_retention.sql plus the
-- second delete, bounded like the first and left out of the count.
create or replace function public.delete_expired_work_activity(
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
begin
  with expired as (
    select a.id
    from public.work_activity a
    where a.organization_id = p_organization_id
      and a.created_at < p_cutoff
    order by a.created_at, a.id
    limit greatest(p_limit, 1)
  )
  delete from public.work_activity a
  using expired
  where a.id = expired.id;
  get diagnostics deleted = row_count;

  with expired as (
    select t.id
    from public.meeting_transcripts t
    where t.organization_id = p_organization_id
      and t.created_at < p_cutoff
    order by t.created_at, t.id
    limit greatest(p_limit, 1)
  )
  delete from public.meeting_transcripts t
  using expired
  where t.id = expired.id;
  return deleted;
end;
$$;

revoke all on function public.delete_expired_work_activity(uuid, timestamptz, integer) from public, anon, authenticated;
grant execute on function public.delete_expired_work_activity(uuid, timestamptz, integer) to service_role;
