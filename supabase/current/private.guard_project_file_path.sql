CREATE OR REPLACE FUNCTION private.guard_project_file_path()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
end $function$;
