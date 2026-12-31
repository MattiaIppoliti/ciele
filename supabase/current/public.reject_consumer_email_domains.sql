CREATE OR REPLACE FUNCTION public.reject_consumer_email_domains()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
$function$;
