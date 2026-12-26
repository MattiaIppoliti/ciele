-- Invitations expire, and an invitation that names an address is that
-- address's alone.
--
-- Until now an invitation lived until someone used it, and `accept_invite`
-- gave its Role to whichever account presented the token. A link sent to one
-- person and forwarded, leaked or found a year later still worked, for an
-- Admin Role as for a Viewer one.
--
-- Three rules, all enforced here because `accept_invite` is the only way a
-- membership comes out of an invitation (the table has no member write policy
-- the accepting account could use, it is not a Member yet):
--
--   1. An invitation expires 7 days after it was sent. `expires_at` defaults
--      to that, so an insert that does not name it (every deployed insert, and
--      the code one migration behind this file) gets the rule for free.
--   2. An invitation with an address is accepted only by the account whose
--      email is that address, compared without case. An invitation with no
--      address ("anyone with the link") stays a bearer link, on purpose: that
--      is what the admin asked for when they created it. It expires too.
--   3. Sending an invitation again renews it for another 7 days. That is the
--      one column a Member may move, so it is a function and not an update
--      policy: a policy sees a row, not which column changed, and an update
--      policy here would also let a manager re-point the Role or the address.
--
-- Additive: one column with a default and three functions. The token, the
-- policies and every existing row's Role are untouched.

alter table public.organization_invites
  add column if not exists expires_at timestamptz;

-- Pending invitations get the full window from today: their holders were told
-- nothing about an expiry, so none of them loses a link the day this lands.
update public.organization_invites
set expires_at = now() + interval '7 days'
where expires_at is null and accepted_at is null;

-- An accepted invitation is history. The value only has to be non-null.
update public.organization_invites
set expires_at = created_at + interval '7 days'
where expires_at is null;

alter table public.organization_invites
  alter column expires_at set default (now() + interval '7 days'),
  alter column expires_at set not null;

-- Accepting ----------------------------------------------------------------
--
-- The messages are read by a person on the invitation page when the page's
-- own check was skipped (an old tab, a direct RPC call), so they say what to
-- do. The errcodes let a caller tell the cases apart without parsing prose:
-- P0002 unknown or used, P0003 expired, P0004 another address.
create or replace function public.accept_invite(invite_token text)
returns uuid language plpgsql security definer set search_path = public as $$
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
end $$;

-- `create or replace` keeps the grants 0018 set (authenticated and the service
-- role, never anon). Restated so this file reads complete on its own.
revoke execute on function public.accept_invite(text) from public, anon;
grant execute on function public.accept_invite(text) to authenticated, service_role;

-- Reading one invitation by its token ---------------------------------------
--
-- The invitation page has to say who invited whom before anyone signs in: the
-- person holding the link may have no account yet, and the page is where they
-- create one. The token is the secret, so whoever presents it learns what the
-- link already says about itself and nothing else: the Organization's name,
-- the invited address, the Role's name and whether it has expired. Never the
-- id of anything, never another invitation. An unknown token and a used one
-- answer the same null.
create or replace function public.invite_preview(invite_token text)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'organization_name', o.name,
    'email', coalesce(i.email, ''),
    'role_name', coalesce(r.name, initcap(replace(i.role::text, '_', ' '))),
    'expires_at', i.expires_at,
    'expired', i.expires_at <= now()
  )
  from public.organization_invites i
  join public.organizations o on o.id = i.organization_id
  left join public.org_roles r on r.id = i.role_id
  where i.token = invite_token and i.accepted_at is null
$$;

revoke execute on function public.invite_preview(text) from public;
grant execute on function public.invite_preview(text) to anon, authenticated, service_role;

-- Sending again --------------------------------------------------------------
--
-- Whoever may read an invitation may renew it: `members:manage` and a Role
-- they could hand on themselves, the read policy's own two conditions
-- (20261104140000). A renewal moves `expires_at` and nothing else, so it can
-- never give more than the invitation already gave. Returns the new expiry,
-- or null when there was nothing the caller may renew, which is how a refusal
-- reads everywhere else in this schema (RLS filters, it does not raise).
create or replace function public.renew_invite(invite_id uuid)
returns timestamptz language plpgsql security definer set search_path = public as $$
declare
  renewed timestamptz;
begin
  update public.organization_invites i
  set expires_at = now() + interval '7 days'
  where i.id = invite_id
    and i.accepted_at is null
    and (
      private.grants_unbounded(i.organization_id)
      or (
        i.organization_id in (select private.orgs_with('members:manage'))
        and private.may_hand_on(i.organization_id, i.role_id)
      )
    )
  returning i.expires_at into renewed;
  return renewed;
end $$;

revoke execute on function public.renew_invite(uuid) from public, anon;
grant execute on function public.renew_invite(uuid) to authenticated, service_role;
