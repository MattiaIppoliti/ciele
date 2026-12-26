-- Each person's Dashboard: the cards shown, their order and size. The twin of
-- `sidebar_preferences` (20261226100000): one row per person across
-- Organizations, covered by the row's own-row update policy. Null means the
-- default Dashboard, an empty list of cards is a choice.
alter table public.profiles add column if not exists dashboard_preferences jsonb;

alter table public.profiles drop constraint if exists profiles_dashboard_preferences_shape;
alter table public.profiles add constraint profiles_dashboard_preferences_shape check (
  dashboard_preferences is null
  or (jsonb_typeof(dashboard_preferences) = 'object' and octet_length(dashboard_preferences::text) <= 4096)
);

notify pgrst, 'reload schema';
