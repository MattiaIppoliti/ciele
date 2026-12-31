CREATE OR REPLACE FUNCTION private.seed_builtin_roles_trigger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  perform private.seed_builtin_roles(new.id);
  update public.org_roles set member_default = true where organization_id = new.id and key = 'editor';
  update public.org_roles set assistant_default = true where organization_id = new.id and key = 'viewer';
  return new;
end $function$;
