# Sign-in gate and lockouts

The database decides whether a Member's sign-in is finished.
`private.check_session` (`20261229120000_two_factor_sessions.sql`) runs before every
PostgREST request, through the `pgrst.db_pre_request` setting on the `authenticator`
role, and Storage has the restrictive policy "finished sign-in only". It refuses with a
403 whose `code` is `session_ended`, `two_factor` or `two_factor_setup`. The service role
and the anonymous role are never refused, so the Widget, the API keys, cron and the MCP
endpoint do not depend on it.

## Everybody is refused: turn the gate off

Run this as `postgres` (hosted: the SQL editor). It takes effect in seconds:

```sql
alter role authenticator reset pgrst.db_pre_request;
notify pgrst, 'reload config';
drop policy "finished sign-in only" on storage.objects;
```

With an external database, also remove `PGRST_DB_PRE_REQUEST` from the `rest` service in
`deploy/docker-compose.external-db.yml` and run `docker compose up -d rest`.

While the gate is off, two-factor sign-in protects nothing and an ended session works
until its token expires, at most an hour. Settings, Security says "Not available yet."
because `my_security()` refuses to answer when the gate did not run.

Turn it on again with the last block of the migration, and create the policy again.

## Check that the gate is on

```sql
select setconfig from pg_db_role_setting s
  join pg_roles r on r.oid = s.setrole where r.rolname = 'authenticator';
```

The answer contains `pgrst.db_pre_request=private.check_session`. On an external database
the setting is in the environment of the `rest` container instead.

## One person is locked out

First what they can do alone: a second authenticator app, or "Use a recovery code" on the
code page. Then a colleague: Settings, Members, "Reset two-factor sign-in", for a person who
belongs to that Organization only. An Owner can be reset only by another Owner.

What is left is ours: the only Owner of an Organization, a person in several
Organizations, a platform superuser. Check who asks before anything else. After the reset
a password alone opens the account, so a mail from the account's own address is not enough:

- Call them on a number that was known before the request, or have a second Member of the
  same Organization confirm them.
- For a person in several Organizations, tell an Owner of each one.
- Write down who asked, who checked and how.

Then, as `postgres` or with the service role:

```sql
select id from auth.users where email = 'person@example.edu';
select public.clear_two_factor('<id>');
select public.end_user_sessions('<id>');
```

They sign in with their password and set it up again. The SQL sends no email and writes no
audit entry, so tell them yourself.

## An Organization cannot meet its own requirement

The person who turns the requirement on already uses it, so somebody can always turn it off
in Settings, General. If nobody can, as `postgres`:

```sql
update public.organizations set require_two_factor = false where id = '<organization id>';
```
