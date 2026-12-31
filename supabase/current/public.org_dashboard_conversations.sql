CREATE OR REPLACE FUNCTION public.org_dashboard_conversations(p_organization_id uuid, p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS TABLE(day text, assistant_id text, escalated boolean, conversations bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select
    to_char(c.created_at at time zone 'utc', 'YYYY-MM-DD'),
    c.assistant_id,
    coalesce((c.metadata ->> 'escalated')::boolean, false),
    count(*)::bigint
  from public.conversations c
  join public.assistants a on a.id = c.assistant_id
  where a.organization_id = p_organization_id
    and c.subject_type <> 'member'
    and c.metadata ->> 'origin' is distinct from 'email'
    and c.created_at >= p_from
    and c.created_at < p_to
  group by 1, 2, 3;
$function$;
