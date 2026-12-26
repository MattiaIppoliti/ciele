-- The sign-up rule against personal mail domains, with two more ways through.
--
-- `public.reject_consumer_email_domains` (0022, last defined in
-- `20260720130000_signup_exception_allowlist.sql`) refuses a new `auth.users`
-- row whose address is at a personal provider unless the address is in
-- `private.signup_email_exceptions`. Two things changed around it:
--
--   1. An invited person can now create the account from the invitation page
--      (`20261226140050`). An admin of the Organization typed that address,
--      so a pending invitation that has not expired vouches for it. Without
--      this an invitation to a personal address could never be accepted by
--      someone who has no account yet.
--      What that allows, in full: ANY Organization's pending invitation lets
--      the address register, from the moment it is created. The account does
--      not have to accept it, may create an Organization of its own, and
--      stays if the invitation is revoked or expires later. So the rule stops
--      a personal address nobody invited; it does not limit how many of them
--      one Organization's admins can let in. Accepted on purpose: an admin
--      who invites an address answers for it.
--   2. A self-hosted install creates its first account from the browser, and
--      many of its operators have nothing but a personal address. The list
--      now reads `*` as "every address", so one row opens the install. No
--      migration inserts it: the list stays empty by default, here and on the
--      hosted product.
--
-- The blocked domains and the refusal are restated unchanged. `create or
-- replace` keeps the function's grants; the revokes are restated so the file
-- says what it leaves behind (`20260711160000_advisor_hardening.sql`).

create or replace function public.reject_consumer_email_domains()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  domain text;
  blocked_domains text[] := array[
    'gmail.com', 'googlemail.com',
    'outlook.com', 'hotmail.com', 'live.com', 'msn.com',
    'yahoo.com', 'yahoo.co.uk',
    'icloud.com', 'me.com', 'mac.com',
    'aol.com',
    'protonmail.com', 'proton.me',
    'gmx.com', 'mail.com', 'zoho.com', 'yandex.com'
  ];
begin
  if new.email is null then
    return new;
  end if;
  domain := lower(split_part(new.email, '@', 2));
  if not (domain = any (blocked_domains)) then
    return new;
  end if;
  if exists (
    select 1 from private.signup_email_exceptions
    where email in (lower(new.email), '*')
  ) then
    return new;
  end if;
  if exists (
    select 1 from public.organization_invites i
    where i.email <> ''
      and lower(i.email) = lower(new.email)
      and i.accepted_at is null
      and i.expires_at > now()
  ) then
    return new;
  end if;
  raise exception 'Please sign up with your company or institution email address.'
    using errcode = 'P0001';
end;
$$;

revoke execute on function public.reject_consumer_email_domains() from public, anon, authenticated;
