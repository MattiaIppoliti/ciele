-- What an Organization looks like outside the console: member emails,
-- invitation pages and link previews. One jsonb because the fields are always
-- read together and never filtered on. Images are storage paths, not URLs, so
-- an API key cannot place a remote image in mail Ciele sends. `logo_url`
-- stays where it is. The existing `organization:edit` update policy covers it.
alter table public.organizations add column if not exists branding jsonb not null default '{}'::jsonb;

alter table public.organizations drop constraint if exists organizations_branding_object;
alter table public.organizations add constraint organizations_branding_object
  check (jsonb_typeof(branding) = 'object');

notify pgrst, 'reload schema';
