-- Ten more Application providers. Box and Dropbox authorize one person's files,
-- so their Connections belong to the Member; the other eight are institutional
-- systems and belong to the Organization (ADR-0021).

alter table public.application_connections
  drop constraint if exists application_connections_provider_check;
alter table public.application_connections
  add constraint application_connections_provider_check
  check (provider in (
    'salesforce', 'servicenow', 'slack', 'onedrive', 'google_drive', 'microsoft_mail',
    'sharepoint', 'confluence', 'notion', 'zendesk', 'microsoft_teams', 'box', 'dropbox',
    'jira', 'dynamics365', 'freshservice'
  ));

-- One Organization Connection per provider. Only the personal drives connected
-- before Connections had an owner stay outside the rule: those rows are paused.
drop index if exists public.application_connections_organization_provider_uidx;
create unique index application_connections_organization_provider_uidx
  on public.application_connections (organization_id, provider)
  where owner_type = 'organization'
    and provider not in ('onedrive', 'google_drive');

create or replace view public.application_connections_safe
with (security_barrier = true)
as
select id, organization_id, provider, name, status, scopes,
  provider_account_id, metadata, error, last_connected_at, created_at, updated_at,
  owner_type, owner_member_id
from public.application_connections
where private.is_org_member(organization_id)
  and (
    (owner_type = 'organization'
      and provider not in ('onedrive', 'google_drive'))
    or owner_member_id = (select auth.uid())
    or private.has_org_role(organization_id, 3)
  );
revoke all on public.application_connections_safe from public;
grant select on public.application_connections_safe to authenticated;
