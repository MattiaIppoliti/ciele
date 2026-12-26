-- Two-factor sign-in and active sessions.
--
-- One gate, in the database. PostgREST calls `private.check_session` before
-- every request (`db_pre_request`), so one function covers every table, view
-- and RPC reached with a Member's token, and no policy changes. Storage does
-- not pass through PostgREST and gets one restrictive policy.
--
-- Who it stops: a token whose session has ended, a person with an
-- authenticator app who gave only a password, and a person without one whose
-- Organization requires it. Everybody else passes. A key (service role) and a
-- Visitor (anon) return at the first line.
--
-- `private.session_block()` must never be called in a table policy: the Rust
-- service sets the four claims in services/ciele-api/src/scope.rs, without the
-- session, and every forwarded operation would be refused.
--
-- plpgsql throughout: a `language sql` body is checked when it is created, and
-- on the first boot of a self-host GoTrue may not have made these tables yet.
--
-- Kill switch, if this ever refuses people it should not:
--   alter role authenticator reset pgrst.db_pre_request;
--   notify pgrst, 'reload config';
-- (docs/runbooks/two-factor-lockout.md)

alter table public.organizations
  add column if not exists require_two_factor boolean not null default false;

-- SHA-256 of ten 80-bit codes per person. Service role only.
create table if not exists private.two_factor_recovery_codes (
  user_id uuid not null references auth.users (id) on delete cascade,
  code_hash text not null,
  created_at timestamptz not null default now(),
  primary key (user_id, code_hash)
);
alter table private.two_factor_recovery_codes enable row level security;
revoke all on private.two_factor_recovery_codes from public, anon, authenticated;

-- The Organizations that make this person use a second factor. The rule is per
-- person: one Organization that requires it covers the whole account. A
-- platform superuser reads every Organization, so any of them counts.
create or replace function private.two_factor_required_by(p_user uuid)
returns text[] language plpgsql stable security definer set search_path = '' as $$
begin
  return coalesce((
    select array_agg(o.name order by o.name)
      from public.organizations o
     where o.require_two_factor
       and (
         exists (select 1 from public.organization_members m
                  where m.organization_id = o.id and m.user_id = p_user)
         or exists (select 1 from private.platform_superusers s where s.user_id = p_user)
       )
  ), '{}'::text[]);
end $$;
revoke all on function private.two_factor_required_by(uuid) from public, anon, authenticated;

-- Null when the caller may go on, else why not:
-- 'session_ended' | 'two_factor' | 'two_factor_setup'.
create or replace function private.session_block()
returns text language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
begin
  if me is null then return null; end if;
  if not exists (
    select 1 from auth.sessions s
     where s.user_id = me
       and s.id = nullif(auth.jwt() ->> 'session_id', '')::uuid
  ) then
    return 'session_ended';
  end if;
  if auth.jwt() ->> 'aal' = 'aal2' then return null; end if;
  if exists (
    select 1 from auth.mfa_factors f where f.user_id = me and f.status = 'verified'
  ) then
    return 'two_factor';
  end if;
  if cardinality(private.two_factor_required_by(me)) > 0 then
    return 'two_factor_setup';
  end if;
  return null;
end $$;

-- 403 and not 401: the app repeats a 401 read once (transient-retry.ts).
create or replace function private.check_session()
returns void language plpgsql set search_path = '' as $$
declare
  block text;
begin
  if current_user <> 'authenticated' then return; end if;
  block := private.session_block();
  if block is not null then
    raise sqlstate 'PGRST' using
      message = json_build_object('code', block, 'message', 'Sign-in is not complete')::text,
      detail = json_build_object('status', 403, 'headers', json_build_object())::text;
  end if;
  perform set_config('ciele.session_checked', '1', true);
end $$;

grant usage on schema private to anon, authenticated, service_role;
revoke all on function private.session_block() from public;
revoke all on function private.check_session() from public;
grant execute on function private.session_block() to anon, authenticated, service_role;
grant execute on function private.check_session() to anon, authenticated, service_role;

drop policy if exists "finished sign-in only" on storage.objects;
create policy "finished sign-in only" on storage.objects
  as restrictive for all to authenticated
  using ((select private.session_block()) is null)
  with check ((select private.session_block()) is null);

-- What Settings, Security shows. It refuses to answer when the gate above did
-- not run in this request, so the console never offers a protection that the
-- database is not enforcing.
create or replace function public.my_security()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
begin
  if me is null or coalesce(current_setting('ciele.session_checked', true), '') <> '1' then
    raise exception 'The session gate is not active' using errcode = '55000';
  end if;
  return jsonb_build_object(
    'sessions', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', s.id,
               'createdAt', s.created_at,
               -- GoTrue keeps this one without a zone, in UTC.
               'lastActiveAt', coalesce(s.refreshed_at at time zone 'utc', s.created_at),
               'userAgent', s.user_agent,
               'current', s.id = (auth.jwt() ->> 'session_id')::uuid
             ) order by coalesce(s.refreshed_at at time zone 'utc', s.created_at) desc)
        from auth.sessions s
       where s.user_id = me and (s.not_after is null or s.not_after > now())
    ), '[]'::jsonb),
    'apps', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', f.id, 'name', f.friendly_name, 'createdAt', f.created_at
             ) order by f.created_at)
        from auth.mfa_factors f
       where f.user_id = me and f.status = 'verified'
    ), '[]'::jsonb),
    'codesLeft', (select count(*) from private.two_factor_recovery_codes c where c.user_id = me),
    'requiredBy', to_jsonb(private.two_factor_required_by(me))
  );
end $$;

-- One of the caller's own sessions; its refresh tokens go with it.
create or replace function public.end_my_session(p_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  delete from auth.sessions where id = p_id and user_id = auth.uid();
  return found;
end $$;

-- ── Service role only from here ────────────────────────────────────────────

create or replace function public.two_factor_required_by(p_user uuid)
returns text[] language plpgsql stable security definer set search_path = '' as $$
begin
  return private.two_factor_required_by(p_user);
end $$;

create or replace function public.replace_recovery_codes(p_user uuid, p_hashes text[])
returns void language plpgsql security definer set search_path = '' as $$
begin
  -- Two calls at once would otherwise leave both sets.
  perform pg_advisory_xact_lock(hashtextextended('two_factor_recovery_codes:' || p_user::text, 0));
  delete from private.two_factor_recovery_codes where user_id = p_user;
  insert into private.two_factor_recovery_codes (user_id, code_hash)
    select p_user, h from unnest(p_hashes) as h;
end $$;

create or replace function public.end_user_sessions(p_user uuid, p_except uuid default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
  delete from auth.sessions where user_id = p_user and id is distinct from p_except;
end $$;

-- Every app and every code of one person, together: neither half may remain.
create or replace function public.clear_two_factor(p_user uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  delete from auth.mfa_factors where user_id = p_user;
  delete from private.two_factor_recovery_codes where user_id = p_user;
end $$;

-- A recovery code stands in for a lost phone. In one transaction it is used
-- up, the lost apps and the other codes go, and every other device is signed
-- out. If any part fails the code still works, so nobody is locked out halfway.
create or replace function public.use_recovery_code(p_user uuid, p_hash text, p_session uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  delete from private.two_factor_recovery_codes where user_id = p_user and code_hash = p_hash;
  if not found then return false; end if;
  perform public.clear_two_factor(p_user);
  perform public.end_user_sessions(p_user, p_session);
  return true;
end $$;

revoke all on function public.my_security() from public, anon;
revoke all on function public.end_my_session(uuid) from public, anon;
grant execute on function public.my_security() to authenticated;
grant execute on function public.end_my_session(uuid) to authenticated;

revoke all on function public.two_factor_required_by(uuid) from public, anon, authenticated;
revoke all on function public.replace_recovery_codes(uuid, text[]) from public, anon, authenticated;
revoke all on function public.end_user_sessions(uuid, uuid) from public, anon, authenticated;
revoke all on function public.clear_two_factor(uuid) from public, anon, authenticated;
revoke all on function public.use_recovery_code(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.two_factor_required_by(uuid) to service_role;
grant execute on function public.replace_recovery_codes(uuid, text[]) to service_role;
grant execute on function public.end_user_sessions(uuid, uuid) to service_role;
grant execute on function public.clear_two_factor(uuid) to service_role;
grant execute on function public.use_recovery_code(uuid, text, uuid) to service_role;

-- Turn the gate on. The two guards are those of 20260902090000: the test
-- harness has no `authenticator` role, and a managed Postgres refuses the
-- setting, where the compose hands PostgREST the same option as
-- PGRST_DB_PRE_REQUEST.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticator') then
    begin
      execute 'alter role authenticator set pgrst.db_pre_request = ''private.check_session''';
    exception when insufficient_privilege then
      raise notice 'two_factor_sessions: cannot set pgrst.db_pre_request on role authenticator here (%). Set PGRST_DB_PRE_REQUEST=private.check_session on PostgREST.', sqlerrm;
    end;
  end if;
  perform pg_notify('pgrst', 'reload config');
  perform pg_notify('pgrst', 'reload schema');
end
$$;
