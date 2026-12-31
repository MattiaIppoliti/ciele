CREATE OR REPLACE FUNCTION private.emit_publication_created()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare org uuid;
begin
  if current_setting('ciele.restoring', true) = 'on' then return new; end if;
  select organization_id into org from public.assistants where id = new.assistant_id;
  perform private.emit_outbound_webhook_event(org, 'publication.created', jsonb_build_object(
    'assistantId', new.assistant_id, 'version', new.version, 'publishedBy', new.created_by
  ));
  return new;
end $function$;
