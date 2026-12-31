CREATE OR REPLACE FUNCTION public.erase_subject_memories(p_organization_id uuid, p_subject_id text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'private'
AS $function$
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
$function$;
