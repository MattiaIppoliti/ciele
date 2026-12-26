-- The Trash: a deleted Assistant, Flow, Help Desk, FAQ, Knowledge Source, project
-- file or Teammate can be restored for 30 days.
--
-- A delete moves the rows into one table as a snapshot and really deletes them,
-- so no reader, policy, job or widget route has to know that the Trash exists.
-- What can be forgotten is a new child table: `trash-access.security.test.ts` in
-- packages/db compares every foreign key with `private.trash_manifest`.
-- A Teammate is the exception. It already was a tombstone (`deleted_at`), so its
-- item holds no rows and a restore clears the column.

-- 1. The table ----------------------------------------------------------------------

create table public.trash_items (
  id text primary key,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  kind text not null check (kind in ('assistant', 'flow', 'help_desk', 'faq', 'source', 'project_file', 'teammate')),
  entity_id text not null,
  name text not null,
  -- A Flow's Assistant, a file's Project. No foreign key: it can be in the Trash too.
  parent_id text,
  -- Who could reach it: an Assistant's access rows, a Source's Assistants.
  access jsonb not null default '[]',
  assistant_ids text[] not null default '{}',
  -- The upload the item keeps in Storage until it leaves the Trash.
  object_path text,
  deleted_by uuid references auth.users (id) on delete set null,
  deleted_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '30 days',
  -- {table: [row, ...]}. It can hold sealed secrets, so no Member reads this table.
  rows jsonb not null,
  unique (kind, entity_id)
);
create index trash_items_org_idx on public.trash_items (organization_id, deleted_at desc);
create index trash_items_expiry_idx on public.trash_items (expires_at);
create index trash_items_deleted_by_idx on public.trash_items (deleted_by);
create index trash_items_object_idx on public.trash_items (object_path) where object_path is not null;
alter table public.trash_items enable row level security;
revoke all on public.trash_items from public, anon, authenticated;
grant all on public.trash_items to service_role;

-- 2. What each kind keeps -------------------------------------------------------------

-- The root first, then its children in the order a restore inserts them.
create function private.trash_manifest(p_kind text) returns table (ord int, tbl text, filter text)
language sql immutable set search_path = '' as $$
  select m.ord, m.tbl, m.filter from (values
    ('assistant', 1, 'assistants', 'id = $1'),
    ('assistant', 2, 'flows', 'assistant_id = $1'),
    ('assistant', 3, 'publications', 'assistant_id = $1'),
    ('assistant', 4, 'assistant_skills', 'assistant_id = $1'),
    ('assistant', 5, 'assistant_goals', 'assistant_id = $1'),
    ('assistant', 6, 'assistant_access', 'assistant_id = $1'),
    ('assistant', 7, 'assistant_api_integrations', 'assistant_id = $1'),
    ('assistant', 8, 'assistant_sources', 'assistant_id = $1'),
    ('assistant', 9, 'application_import_assistants', 'assistant_id = $1'),
    ('assistant', 10, 'email_addresses', 'assistant_id = $1'),
    ('flow', 1, 'flows', 'id = $1'),
    ('help_desk', 1, 'help_desks', 'id = $1'),
    ('help_desk', 2, 'support_channels', 'help_desk_id = $1'),
    ('help_desk', 3, 'help_desk_operators', 'help_desk_id = $1'),
    ('help_desk', 4, 'escalation_tickets', 'help_desk_id = $1'),
    ('faq', 1, 'sources', 'id = $1 and kind = ''faq'''),
    ('faq', 2, 'concepts', 'source_id = $1'),
    ('faq', 3, 'concept_chunks', 'concept_id in (select id from public.concepts where source_id = $1)'),
    ('faq', 4, 'assistant_sources', 'source_id = $1'),
    ('faq', 5, 'faq_history', 'source_id = $1'),
    -- Chunks and vectors are left out: they are many times the size of the text
    -- and the `reindex_source` job makes them again.
    ('source', 1, 'sources', 'id = $1 and kind not in (''faq'', ''application'')'),
    ('source', 2, 'concepts', 'source_id = $1 and is_active'),
    ('source', 3, 'assistant_sources', 'source_id = $1'),
    ('project_file', 1, 'project_files', 'id = $1'),
    ('teammate', 1, 'teammates', 'id = $1 and deleted_at is null and system_kind is distinct from ''ciele_ai''')
  ) m(kind, ord, tbl, filter) where m.kind = p_kind order by m.ord
$$;

-- 3. In and out -------------------------------------------------------------------------

create function public.move_to_trash(
  p_organization_id uuid, p_kind text, p_id text, p_trash_id text, p_member uuid default null
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  m record;
  part jsonb;
  snapshot jsonb := '{}';
  root jsonb;
  owner uuid;
begin
  for m in select * from private.trash_manifest(p_kind) loop
    if m.ord = 1 then
      execute format('select 1 from public.%I where %s for update', m.tbl, m.filter) using p_id;
    end if;
    execute format('select coalesce(jsonb_agg(to_jsonb(t)), ''[]'') from public.%I t where %s', m.tbl, m.filter)
      into part using p_id;
    if m.ord = 1 then
      root := part -> 0;
      owner := case
        when p_kind = 'flow' then (select a.organization_id from public.assistants a where a.id = root ->> 'assistant_id')
        when p_kind in ('faq', 'source') then (select c.organization_id from public.knowledge_collections c where c.id = root ->> 'collection_id')
        else (root ->> 'organization_id')::uuid end;
      if root is null or owner is distinct from p_organization_id then
        raise exception 'Nothing to delete' using errcode = 'P0002';
      end if;
    end if;
    snapshot := snapshot || jsonb_build_object(m.tbl, part);
  end loop;
  if root is null then raise exception 'Nothing to delete' using errcode = 'P0002'; end if;
  insert into public.trash_items (
    id, organization_id, kind, entity_id, name, parent_id, access, assistant_ids, object_path, deleted_by, rows
  ) values (
    p_trash_id, p_organization_id, p_kind, p_id,
    case p_kind when 'assistant' then root ->> 'title' else root ->> 'name' end,
    case p_kind when 'flow' then root ->> 'assistant_id' when 'project_file' then root ->> 'project_id' end,
    coalesce((
      select jsonb_agg(jsonb_build_object('userId', r -> 'user_id', 'role', r -> 'role', 'roleId', r -> 'role_id'))
      from jsonb_array_elements(snapshot -> 'assistant_access') r), '[]'),
    case when p_kind in ('faq', 'source')
      then array(select r ->> 'assistant_id' from jsonb_array_elements(snapshot -> 'assistant_sources') r)
      else '{}' end,
    coalesce(root ->> 'original_object_path', root ->> 'storage_path'),
    p_member, case when p_kind = 'teammate' then '{}' else snapshot end
  )
  -- An expired item the sweep has not reached yet. A live one cannot be there:
  -- its entity would have to exist twice.
  on conflict (kind, entity_id) do update set
    id = excluded.id, organization_id = excluded.organization_id, name = excluded.name,
    parent_id = excluded.parent_id, access = excluded.access, assistant_ids = excluded.assistant_ids,
    object_path = excluded.object_path, deleted_by = excluded.deleted_by, deleted_at = excluded.deleted_at,
    expires_at = excluded.expires_at, rows = excluded.rows;
  if p_kind = 'teammate' then
    update public.teammates set deleted_at = now() where id = p_id;
  else
    select * into m from private.trash_manifest(p_kind) where ord = 1;
    execute format('delete from public.%I where %s', m.tbl, m.filter) using p_id;
  end if;
end $$;

create function public.restore_from_trash(p_organization_id uuid, p_trash_id text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  item public.trash_items;
  m record;
  fk record;
  cols text;
  n bigint;
begin
  delete from public.trash_items
  where id = p_trash_id and organization_id = p_organization_id and expires_at > now()
  returning * into item;
  if item.id is null then raise exception 'Not in the Trash' using errcode = 'P0002'; end if;
  if item.kind = 'teammate' then
    update public.teammates set deleted_at = null, updated_at = now()
    where id = item.entity_id and organization_id = p_organization_id;
    if not found then raise exception 'What it belonged to is gone' using errcode = '23503'; end if;
    return;
  end if;
  perform set_config('ciele.restoring', 'on', true);
  for m in select * from private.trash_manifest(item.kind) loop
    execute format('create temp table trash_row on commit drop as select * from public.%I with no data', m.tbl);
    execute format('insert into pg_temp.trash_row select * from jsonb_populate_recordset(null::public.%I, $1)', m.tbl)
      using coalesce(item.rows -> m.tbl, '[]');

    -- Deleting an Assistant closes its Flow gates, and a trigger keeps them
    -- closed for ever. A new epoch stops a run that was paused before the delete.
    if m.tbl = 'assistants' then
      update pg_temp.trash_row set gate_admission_closed = false, continuation_epoch = continuation_epoch + 1;
    elsif m.tbl = 'flows' then
      update pg_temp.trash_row set continuation_epoch = continuation_epoch + 1;
    -- Leaving the Organization removes these by trigger, not by foreign key.
    elsif m.tbl = 'assistant_access' then
      delete from pg_temp.trash_row r where not exists (
        select 1 from public.organization_members x where x.organization_id = p_organization_id and x.user_id = r.user_id);
    elsif m.tbl = 'help_desk_operators' then
      delete from pg_temp.trash_row r where not exists (
        select 1 from public.organization_members x where x.organization_id = p_organization_id and x.user_id = r.member_id);
    -- Another Assistant took the address meanwhile.
    elsif m.tbl = 'email_addresses' then
      delete from pg_temp.trash_row r where exists (
        select 1 from public.email_addresses x where x.local_part = r.local_part);
    -- The file outlives its Task, and a Task that moved to another Project.
    elsif m.tbl = 'project_files' then
      update pg_temp.trash_row r set task_id = null where not exists (
        select 1 from public.tasks t where t.id = r.task_id and t.project_id = r.project_id);
    elsif m.tbl = 'sources' then
      -- The run that was filling it stopped with the delete.
      update pg_temp.trash_row set status = 'error',
        error = 'It was deleted before it was ready. Refresh it, or add it again.'
      where status = 'processing';
      update pg_temp.trash_row set crawl_finalize_locked_at = null, crawl_finalize_locked_by = null;
    end if;

    -- What each foreign key would have done had its target been deleted while the row was live.
    for fk in
      select c.confrelid::regclass::text as target,
        c.confdeltype = 'c' or bool_and(a.attnotnull) as drops,
        string_agg(format('t.%I = r.%I', ra.attname, a.attname), ' and ') as pairs,
        string_agg(format('r.%I is not null', a.attname), ' and ') as filled,
        string_agg(format('%I = null', a.attname), ', ') filter (where not a.attnotnull) as nulls
      from pg_catalog.pg_constraint c
      cross join lateral unnest(c.conkey, c.confkey) as k(lk, rk)
      join pg_catalog.pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.lk
      join pg_catalog.pg_attribute ra on ra.attrelid = c.confrelid and ra.attnum = k.rk
      where c.contype = 'f' and c.conrelid = format('public.%I', m.tbl)::regclass
      group by c.oid, c.confrelid, c.confdeltype
    loop
      execute format(
        case when fk.drops
          then 'delete from pg_temp.trash_row r where %s and not exists (select 1 from %s t where %s)'
          else 'update pg_temp.trash_row r set ' || fk.nulls || ' where %s and not exists (select 1 from %s t where %s)' end,
        fk.filled, fk.target, fk.pairs);
    end loop;

    select count(*) into n from pg_temp.trash_row;
    if m.ord = 1 and n = 0 then raise exception 'What it belonged to is gone' using errcode = '23503'; end if;
    -- Columns added since keep their default. Generated ones compute themselves.
    select string_agg(quote_ident(a.attname), ', ') into cols from pg_catalog.pg_attribute a
      where a.attrelid = format('public.%I', m.tbl)::regclass and a.attnum > 0 and not a.attisdropped
        and a.attgenerated = '' and item.rows -> m.tbl -> 0 ? a.attname;
    if n > 0 then
      execute format('insert into public.%I (%s) select %s from pg_temp.trash_row', m.tbl, cols, cols);
    end if;
    drop table pg_temp.trash_row;
  end loop;
  perform set_config('ciele.restoring', '', true);
  if item.kind = 'source' then
    insert into public.background_jobs (id, organization_id, kind, source_id, payload, max_attempts, next_run_at)
    values (
      'reindex-source:' || item.id, p_organization_id, 'reindex_source', item.entity_id,
      jsonb_build_object('sourceId', item.entity_id), 3, now());
  end if;
end $$;

-- Deletes one item for good, or, with no arguments, every expired one. An
-- Assistant takes its own Flows' items with it: nothing could restore them.
-- `objectPaths` are the uploads the caller now removes from Storage.
create function public.purge_trash(p_trash_id text default null, p_organization_id uuid default null, p_limit integer default 500)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  result jsonb;
begin
  with gone as (
    delete from public.trash_items where id in (
      select id from public.trash_items
      where case when p_trash_id is null then expires_at <= now()
        else id = p_trash_id and organization_id = p_organization_id end
      order by expires_at limit p_limit for update skip locked)
    returning kind, entity_id, object_path
  ), theirs as (
    delete from public.trash_items t using gone g
    where g.kind = 'assistant' and t.kind = 'flow' and t.parent_id = g.entity_id
    returning 1
  )
  select jsonb_build_object(
    'removed', count(*),
    'objectPaths', coalesce(jsonb_agg(object_path) filter (where object_path is not null), '[]')
  ) into result from gone;
  return result;
end $$;

revoke all on function private.trash_manifest(text),
  public.move_to_trash(uuid, text, text, text, uuid),
  public.restore_from_trash(uuid, text),
  public.purge_trash(text, uuid, integer) from public, anon, authenticated;
grant execute on function public.move_to_trash(uuid, text, text, text, uuid),
  public.restore_from_trash(uuid, text),
  public.purge_trash(text, uuid, integer) to service_role;

-- 4. The job that indexes a restored Source again --------------------------------------------

-- Same list as 20261228150000_flow_events.sql plus reindex_source.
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
    'run_event_flow',
    'reindex_source'
  ));

-- 5. Restoring is not writing --------------------------------------------------------------

-- Same body as 20261022180000_business_hours.sql, plus the first line: a restore
-- puts back what was valid when it was deleted, and an old Publication can name a
-- schedule that was removed since.
create or replace function private.validate_business_hours_references() returns trigger language plpgsql security definer set search_path = '' as $$
declare org_id uuid; references_json jsonb; reference_id text;
begin
  if current_setting('ciele.restoring', true) = 'on' then return new; end if;
  if tg_table_name = 'support_channels' then
    select organization_id into org_id from public.help_desks where id=new.help_desk_id;
    references_json = case when new.availability->>'mode'='business_hours' then jsonb_build_array(new.availability->>'businessHoursId') else '[]'::jsonb end;
  elsif tg_table_name = 'flows' then
    select organization_id into org_id from public.assistants where id=new.assistant_id;
    select coalesce(jsonb_agg(c->>'businessHoursId'),'[]'::jsonb) into references_json
    from jsonb_array_elements(coalesce(new.conditions,'[]'::jsonb)) c where c->>'kind'='schedule' and c->>'mode'='business_hours';
  else
    select organization_id into org_id from public.assistants where id=new.assistant_id;
    select coalesce(jsonb_agg(c->>'businessHoursId'),'[]'::jsonb) into references_json
    from jsonb_array_elements(coalesce(new.config->'flows','[]'::jsonb)) f
    cross join lateral jsonb_array_elements(coalesce(f->'conditions','[]'::jsonb)) c where c->>'kind'='schedule' and c->>'mode'='business_hours';
  end if;
  for reference_id in select jsonb_array_elements_text(references_json) loop
    perform 1 from public.business_hours where id=reference_id and organization_id=org_id for key share;
    if not found then raise exception 'Business hours not found' using errcode='23503'; end if;
  end loop;
  return new;
end $$;
revoke all on function private.validate_business_hours_references() from public, anon, authenticated;

-- Same body as 20261228140000_flow_waits.sql, plus what is in the Trash.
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
    union all
    -- A Flow keeps the id in a condition or a Branch rule, a channel in its
    -- availability, a Help Desk in a column, an Assistant in its latest version.
    select t.name || ' in the Trash' from public.trash_items t
    where t.organization_id=old.organization_id and t.expires_at > now() and (
      position('"businessHoursId": "' || old.id || '"' in
        coalesce(t.rows->>'flows','') || coalesce(t.rows->>'support_channels','') || coalesce((
          select p->>'config' from jsonb_array_elements(coalesce(t.rows->'publications','[]'::jsonb)) p
          order by (p->>'version')::int desc limit 1), '')) > 0
      or t.rows->'help_desks' @> jsonb_build_array(jsonb_build_object('target_business_hours_id', old.id))
    )
  ) references_in_use;
  if used_by is not null then raise exception 'Business hours is used by: %', used_by using errcode='23503'; end if;
  return old;
end $$;
revoke all on function private.refuse_used_business_hours_delete() from public, anon, authenticated;

-- Same body as 20261022110000_outbound_webhooks.sql, plus the first line.
create or replace function private.emit_publication_created() returns trigger
language plpgsql security definer set search_path = '' as $$
declare org uuid;
begin
  if current_setting('ciele.restoring', true) = 'on' then return new; end if;
  select organization_id into org from public.assistants where id = new.assistant_id;
  perform private.emit_outbound_webhook_event(org, 'publication.created', jsonb_build_object(
    'assistantId', new.assistant_id, 'version', new.version, 'publishedBy', new.created_by
  ));
  return new;
end $$;
revoke all on function private.emit_publication_created() from public, anon, authenticated;

-- Same body as 20261012020000_work_write_guards.sql, plus the first line: a file
-- whose Task moved keeps the path of the Project it was uploaded to.
create or replace function private.guard_project_file_path()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if current_setting('ciele.restoring', true) = 'on' then return new; end if;
  if tg_op = 'INSERT' then
    if new.storage_path not like
      'org/' || new.organization_id || '/projects/' || new.project_id || '/%' then
      raise exception 'A file''s storage path is set by the server.' using errcode = '42501';
    end if;
  elsif new.storage_path is distinct from old.storage_path and pg_trigger_depth() <= 1 then
    raise exception 'A file''s storage path never changes.' using errcode = '42501';
  end if;
  return new;
end $$;
