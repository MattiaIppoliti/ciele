CREATE OR REPLACE FUNCTION private.refuse_used_business_hours_delete()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
end $function$;
