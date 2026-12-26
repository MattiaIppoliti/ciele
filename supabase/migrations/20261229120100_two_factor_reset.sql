-- An Organization's half of two-factor sign-in (20261229120000): who of its
-- Members uses it, and taking it off a Member who lost their phone. Service
-- role only: the operations layer decides who may ask.

create or replace function public.two_factor_users(p_users uuid[])
returns uuid[] language plpgsql stable security definer set search_path = '' as $$
begin
  return coalesce((
    select array_agg(distinct f.user_id)
      from auth.mfa_factors f
     where f.user_id = any (p_users) and f.status = 'verified'
  ), '{}'::uuid[]);
end $$;

-- 'reset', or why not: 'elsewhere' when the account also opens something this
-- Organization has no say over (another Organization, or all of them), 'off'
-- when there is nothing to reset. Together with the change, so nobody can join
-- another Organization in between.
create or replace function public.reset_member_two_factor(p_organization uuid, p_user uuid)
returns text language plpgsql security definer set search_path = '' as $$
begin
  if not exists (
    select 1 from public.organization_members m
     where m.organization_id = p_organization and m.user_id = p_user
  ) then
    raise exception 'Not a Member of this Organization' using errcode = '42501';
  end if;
  if exists (
    select 1 from public.organization_members m
     where m.organization_id <> p_organization and m.user_id = p_user
  ) or exists (select 1 from private.platform_superusers s where s.user_id = p_user) then
    return 'elsewhere';
  end if;
  if cardinality(public.two_factor_users(array[p_user])) = 0 then return 'off'; end if;
  perform public.clear_two_factor(p_user);
  perform public.end_user_sessions(p_user);
  return 'reset';
end $$;

revoke all on function public.two_factor_users(uuid[]) from public, anon, authenticated;
revoke all on function public.reset_member_two_factor(uuid, uuid) from public, anon, authenticated;
grant execute on function public.two_factor_users(uuid[]) to service_role;
grant execute on function public.reset_member_two_factor(uuid, uuid) to service_role;

notify pgrst, 'reload schema';
