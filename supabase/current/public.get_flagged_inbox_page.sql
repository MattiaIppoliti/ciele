CREATE OR REPLACE FUNCTION public.get_flagged_inbox_page(p_organization_id uuid, p_query jsonb)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 select coalesce(jsonb_agg(to_jsonb(page)),'[]'::jsonb) from public.get_inbox_page(
  p_organization_id=>p_organization_id, p_limit=>(p_query->>'p_limit')::integer,
  p_cursor_updated_at=>(p_query->>'p_cursor_updated_at')::timestamptz,p_cursor_id=>p_query->>'p_cursor_id',
  p_search=>p_query->>'p_search',p_user_info=>p_query->>'p_user_info',p_location=>p_query->>'p_location',
  p_city=>p_query->>'p_city',p_role=>p_query->>'p_role',p_from=>(p_query->>'p_from')::date,p_to=>(p_query->>'p_to')::date,
  p_assistant_id=>p_query->>'p_assistant_id',p_language=>p_query->>'p_language',p_workflow=>p_query->>'p_workflow',
  p_conversation_ids=>array(select c.id from public.conversations c join public.assistants a on a.id=c.assistant_id
    where a.organization_id=p_organization_id and c.metadata @> '{"flaggedAnswer":true}'::jsonb
      and (jsonb_typeof(p_query->'p_conversation_ids') is distinct from 'array' or c.id in (select jsonb_array_elements_text(case when jsonb_typeof(p_query->'p_conversation_ids')='array' then p_query->'p_conversation_ids' else '[]'::jsonb end)))),
  p_feedback=>p_query->>'p_feedback',p_escalation=>p_query->>'p_escalation',p_staff=>p_query->>'p_staff',
  p_triage_status=>p_query->>'p_triage_status',p_triage_priority=>p_query->>'p_triage_priority',
  p_triage_assignee=>p_query->>'p_triage_assignee',p_triage_label=>p_query->>'p_triage_label'
 ) page;
$function$;
