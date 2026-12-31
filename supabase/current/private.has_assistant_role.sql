CREATE OR REPLACE FUNCTION private.has_assistant_role(assistant text, min_rank integer)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select
    private.is_platform_superuser()
    or exists (
      select 1
      from public.assistants a
      join public.organization_members m on m.organization_id = a.organization_id
      left join public.assistant_access aa
        on aa.assistant_id = a.id and aa.user_id = m.user_id
      where a.id = assistant
        and m.user_id = auth.uid()
        and case
          when m.role = 'owner' then public.role_rank(m.role)
          when aa.role is not null then public.assistant_access_rank(aa.role)
          when m.assistant_scope = 'selected' then 0
          else public.role_rank(m.role)
        end >= min_rank
    )
$function$;
