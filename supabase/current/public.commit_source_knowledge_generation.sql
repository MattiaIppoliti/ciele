CREATE OR REPLACE FUNCTION public.commit_source_knowledge_generation(p_source_id text, p_expected_active_generation_id uuid, p_generation_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  v_active_generation_id uuid;
begin
  select s.active_generation_id
    into v_active_generation_id
  from public.sources s
  where s.id = p_source_id
  for update;

  if not found or v_active_generation_id is distinct from p_expected_active_generation_id then
    return false;
  end if;

  if not exists (
    select 1
    from public.concepts c
    where c.source_id = p_source_id
      and c.generation_id = p_generation_id
  ) then
    return false;
  end if;

  -- Carry the outgoing page's admin state onto the incoming page with the same
  -- path. distinct on keeps the pick deterministic if a Source ever carries two
  -- active rows for one path (the index is not unique); excluded desc makes the
  -- tie fail safe, an exclusion is never dropped by the tie-break.
  update public.concepts incoming
  set excluded = prior.excluded,
      recrawl_schedule = prior.recrawl_schedule,
      -- Only onto identical text. A changed page gets no summary and the next
      -- opener pays for one, which is the whole point of caching per
      -- generation rather than per page.
      summary = case when incoming.body = prior.body then prior.summary else null end,
      summary_generated_by = case
        when incoming.body = prior.body then prior.summary_generated_by else null
      end,
      summary_generated_at = case
        when incoming.body = prior.body then prior.summary_generated_at else null
      end
  from (
    select distinct on (path)
      path, excluded, recrawl_schedule, body,
      summary, summary_generated_by, summary_generated_at
    from public.concepts
    where source_id = p_source_id
      and is_active = true
    order by path, excluded desc, id
  ) prior
  where incoming.source_id = p_source_id
    and incoming.generation_id = p_generation_id
    and incoming.is_active = false
    and incoming.path = prior.path
    and (
      -- Something to carry: an admin decision that differs, or a summary that
      -- belongs to text this generation did not change.
      (incoming.excluded, incoming.recrawl_schedule)
        is distinct from (prior.excluded, prior.recrawl_schedule)
      or (incoming.body = prior.body and prior.summary is not null)
    );

  update public.concepts
  set is_active = false
  where source_id = p_source_id
    and is_active = true;

  update public.concepts
  set is_active = true
  where source_id = p_source_id
    and generation_id = p_generation_id;

  update public.sources
  set active_generation_id = p_generation_id,
      updated_at = now()
  where id = p_source_id;

  return true;
end;
$function$;
