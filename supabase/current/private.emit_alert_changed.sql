CREATE OR REPLACE FUNCTION private.emit_alert_changed()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  subject text := substr(new.source_key, strpos(new.source_key, ':') + 1);
  source_id text;
  import_id text;
begin
  if tg_op = 'INSERT' or old.status is distinct from new.status then
    perform private.emit_outbound_webhook_event(new.organization_id, case when new.status = 'active' then 'alert.raised' else 'alert.resolved' end,
      jsonb_build_object('id', new.id, 'type', new.type, 'title', new.title));
    if new.status = 'active' then
      if new.source_key like 'website-source:%' or new.source_key like 'ingest-source:%' then
        source_id := subject;
      elsif new.source_key like 'application-import:%' then
        import_id := subject;
      end if;
      if source_id is not null or import_id is not null then
        perform private.emit_outbound_webhook_event(new.organization_id, 'knowledge.sync_failed', jsonb_build_object(
          'sourceId', source_id, 'importId', import_id,
          'name', coalesce(
            (select s.name from public.sources s where s.id = source_id),
            (select i.name from public.application_imports i where i.id = import_id),
            new.title
          )
        ));
      end if;
    end if;
  end if;
  return new;
end $function$;
