CREATE OR REPLACE FUNCTION private.can_access_conversation(p_conversation_id text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1
    from public.conversations c
    left join public.teammates t on t.id = c.teammate_id
    where c.id = p_conversation_id
      and (
        (c.assistant_id is not null and private.has_assistant_role(c.assistant_id, 1))
        or (
          c.teammate_id is not null
          and c.subject_type = 'member'
          and c.subject_id = (select auth.uid())::text
          and private.is_org_member(t.organization_id)
        )
      )
  )
$function$;
