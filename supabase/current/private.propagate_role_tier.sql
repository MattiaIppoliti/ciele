CREATE OR REPLACE FUNCTION private.propagate_role_tier()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if new.tier is distinct from old.tier then
    update public.organization_members set role = new.tier where role_id = new.id;
    update public.organization_invites set role = new.tier where role_id = new.id;
    update public.organization_api_keys set role = new.tier where role_id = new.id;
    update public.assistant_access set role = private.assistant_access_tier(new.tier) where role_id = new.id;
  end if;
  return null;
end $function$;
