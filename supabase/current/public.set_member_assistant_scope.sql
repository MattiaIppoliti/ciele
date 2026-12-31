CREATE OR REPLACE FUNCTION public.set_member_assistant_scope(p_organization_id uuid, p_user_id uuid, p_scope text, p_grants jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  target_role public.org_role;
begin
  if coalesce((select auth.jwt())->>'role', current_setting('request.jwt.claim.role', true), '') <> 'service_role'
     and not private.has_capability(p_organization_id, 'members:manage') then
    raise exception 'Forbidden' using errcode = '42501';
  end if;
  if p_scope not in ('all', 'selected') then
    raise exception 'scope must be all or selected' using errcode = '22023';
  end if;
  select role into target_role
  from public.organization_members
  where organization_id = p_organization_id and user_id = p_user_id
  for update;
  if target_role is null then
    raise exception 'not a member of this organization' using errcode = 'P0002';
  end if;
  if target_role = 'owner' and p_scope = 'selected' then
    raise exception 'an owner always has access to every assistant' using errcode = '22023';
  end if;

  update public.organization_members
  set assistant_scope = p_scope
  where organization_id = p_organization_id and user_id = p_user_id;

  delete from public.assistant_access aa
  using public.assistants a
  where aa.assistant_id = a.id
    and a.organization_id = p_organization_id
    and aa.user_id = p_user_id;

  insert into public.assistant_access (assistant_id, user_id, role, role_id)
  select g.assistant_id, p_user_id, coalesce(g.role, 'viewer')::public.assistant_access_role, g.role_id
  from jsonb_to_recordset(coalesce(p_grants, '[]'::jsonb)) as g(assistant_id text, role text, role_id uuid)
  join public.assistants a on a.id = g.assistant_id
  where a.organization_id = p_organization_id;
end $function$;
