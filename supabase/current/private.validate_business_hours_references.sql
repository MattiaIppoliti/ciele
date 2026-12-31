CREATE OR REPLACE FUNCTION private.validate_business_hours_references()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
end $function$;
