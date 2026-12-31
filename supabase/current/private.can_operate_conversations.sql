CREATE OR REPLACE FUNCTION private.can_operate_conversations(org uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select private.has_capability(org, 'inbox:operate')
$function$;
