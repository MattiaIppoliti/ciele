CREATE OR REPLACE FUNCTION private.emit_outbound_webhook_event(p_org uuid, p_type text, p_data jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  event jsonb := jsonb_build_object(
    'id', gen_random_uuid()::text, 'type', p_type, 'createdAt', now(), 'organizationId', p_org, 'data', p_data
  );
begin
  perform private.queue_outbound_webhook_event(event);
  perform private.queue_event_flows(event);
end $function$;
