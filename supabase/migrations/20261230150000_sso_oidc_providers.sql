-- Visitor sign-in beyond Entra ID: Okta, Auth0, Google Workspace, Clerk and any
-- other OpenID Connect provider. The settings stay in `config` (jsonb), so only
-- the provider check widens. Still one connection per Organization.

alter table public.sso_connections
  drop constraint sso_connections_provider_check;

alter table public.sso_connections
  add constraint sso_connections_provider_check
  check (provider in ('entra', 'okta', 'auth0', 'google', 'clerk', 'oidc', 'workos'));
