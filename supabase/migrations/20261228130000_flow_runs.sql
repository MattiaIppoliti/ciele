-- Flow Runs: every real run of a published Flow, not only the HTTP ones (#843).
--
-- http_flow_runs already had the retention, the index, the key pinning and four
-- public readers, so it is widened rather than joined by a second ledger, and
-- keeps its name so that a deploy in progress keeps working. A message run or a
-- widget-event run has a Conversation and no method or status; an HTTP run has
-- the reverse. Still no body, no Visitor text, and no member write policy.
--
-- `trigger` has no check on purpose: a new kind of trigger needs no migration.

alter table public.http_flow_runs
  alter column method drop not null,
  alter column status drop not null,
  add column if not exists trigger text not null default 'http_request',
  add column if not exists state text not null default 'succeeded'
    check (state in ('succeeded', 'failed', 'waiting', 'stopped')),
  add column if not exists steps jsonb not null default '[]'::jsonb,
  add column if not exists finished_at timestamptz,
  add column if not exists conversation_id text references public.conversations (id) on delete cascade;

update public.http_flow_runs set state = 'failed' where failed_action is not null or status >= 500;
update public.http_flow_runs set finished_at = created_at where finished_at is null;

create index if not exists http_flow_runs_conversation_idx
  on public.http_flow_runs (conversation_id) where conversation_id is not null;

-- The first policy (20260909180000) asked for membership only, which ignores a
-- Role without flows:view and a Member limited to other Assistants.
drop policy if exists "members read http flow runs" on public.http_flow_runs;
create policy "flow viewers read flow runs" on public.http_flow_runs
  for select using (private.has_assistant_capability(assistant_id, 'flows:view'));

comment on table public.http_flow_runs is
  'Flow Runs: one row per real run of a published Flow, whatever started it, written by the runtime.';
comment on column public.http_flow_runs.steps is
  'The steps in order: path, type, state, duration and a fixed sentence. Never Visitor text, a body, a URL or an address.';

-- sweep_runtime_ledgers takes 500 rows a day on the hosted plan, which was
-- enough for HTTP calls and is not for one row per chat turn. Same shape as
-- purge_expired_member_notifications (20261009140000); the caller repeats it
-- until a batch comes back short, and holds the window.
create or replace function public.purge_expired_flow_runs(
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
  delete from public.http_flow_runs
  where id in (
    select id from public.http_flow_runs
    where created_at < p_cutoff
    order by created_at, id
    limit greatest(p_limit, 1)
  );
  get diagnostics purged = row_count;
  return purged;
end;
$$;

revoke all on function public.purge_expired_flow_runs(timestamptz, integer) from public, anon, authenticated;
grant execute on function public.purge_expired_flow_runs(timestamptz, integer) to service_role;
