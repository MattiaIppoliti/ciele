CREATE OR REPLACE FUNCTION private.handle_new_user()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  insert into public.profiles (id, email, username)
  values (
    new.id,
    coalesce(new.email, ''),
    nullif(split_part(coalesce(new.email, ''), '@', 1), '')
  )
  on conflict (id) do update set email = excluded.email;
  if exists (
    select 1 from private.platform_superuser_emails
    where email = lower(coalesce(new.email, ''))
  ) then
    insert into private.platform_superusers (user_id) values (new.id)
    on conflict (user_id) do nothing;
  end if;
  return new;
end $function$;
