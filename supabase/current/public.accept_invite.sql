CREATE OR REPLACE FUNCTION public.accept_invite(invite_token text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  inv record;
  caller_email text;
begin
  if (select auth.uid()) is null then
    raise exception 'not authenticated';
  end if;
  select * into inv from organization_invites
  where token = invite_token and accepted_at is null;
  if inv is null then
    raise exception 'This invitation is not valid or was already used' using errcode = 'P0002';
  end if;
  if inv.expires_at <= now() then
    raise exception 'This invitation has expired. Ask an admin of the organization to send it again' using errcode = 'P0003';
  end if;
  if coalesce(inv.email, '') <> '' then
    -- auth.users, not the JWT: the claim is as old as the token, the row is
    -- the address the account holds now.
    select u.email into caller_email from auth.users u where u.id = (select auth.uid());
    if caller_email is null or lower(caller_email) <> lower(inv.email) then
      raise exception 'This invitation is for another email address' using errcode = 'P0004';
    end if;
  end if;
  insert into organization_members (organization_id, user_id, role, role_id)
  values (inv.organization_id, (select auth.uid()), inv.role, inv.role_id)
  on conflict (organization_id, user_id) do nothing;
  update organization_invites
  set accepted_by = (select auth.uid()), accepted_at = now()
  where id = inv.id;
  return inv.organization_id;
end $function$;
