-- Re-processing a Source follows the rule that already decides its rows.
--
-- A Member raised to Editor on one Assistant may write a Source that answers
-- for that Assistant alone (`private.can_write_source`, 20260819180000), and
-- the console offers them Retry and Re-process on it. This function still asked
-- for the Organization-level Capability only, so it refused them after the
-- Source had been marked as processing, and the row stayed that way.
--
-- It now accepts either: the Organization-level Capability, as before, or
-- write access to this Source. A Source with no Assistant is refused further
-- down, as before, because the Assistant named has to be linked to it.
--
-- Rewritten from its own definition, like 20261104170000, so the rest of the
-- body is not retyped. The change is asserted: a definition that no longer
-- holds this check stops the migration instead of passing without effect.
do $$
declare
  f record;
  definition text;
  found_check boolean := false;
  org_check constant text := '(v_organization_id in (select private.orgs_with(''knowledge:edit'')))';
begin
  for f in
    select p.oid
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'stage_source_ingest_job'
  loop
    definition := pg_get_functiondef(f.oid);
    if position(org_check in definition) > 0 then
      execute replace(definition, org_check, '(' || org_check || ' or private.can_write_source(p_source_id))');
      found_check := true;
    end if;
  end loop;
  if not found_check then
    raise exception 'stage_source_ingest_job no longer checks knowledge:edit the way this migration expects';
  end if;
end $$;
