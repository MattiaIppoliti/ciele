-- Each person's sidebar: group names, order, hidden pages and what the rows
-- show. On `profiles`, one row per person across Organizations, which the
-- console already reads for every page, so the first paint has it. The row's
-- own-row update policy covers it; null means the default sidebar.
alter table public.profiles add column if not exists sidebar_preferences jsonb;

alter table public.profiles drop constraint if exists profiles_sidebar_preferences_shape;
alter table public.profiles add constraint profiles_sidebar_preferences_shape check (
  sidebar_preferences is null
  or (jsonb_typeof(sidebar_preferences) = 'object' and octet_length(sidebar_preferences::text) <= 4096)
);

notify pgrst, 'reload schema';
