-- Ten more Application providers, all institutional systems, so the existing
-- one-per-Organization index and the safe view already cover them (ADR-0021).

alter table public.application_connections
  drop constraint if exists application_connections_provider_check;
alter table public.application_connections
  add constraint application_connections_provider_check
  check (provider in (
    'salesforce', 'servicenow', 'slack', 'onedrive', 'google_drive', 'microsoft_mail',
    'sharepoint', 'confluence', 'notion', 'zendesk', 'microsoft_teams', 'box', 'dropbox',
    'jira', 'dynamics365', 'freshservice', 'sap_successfactors', 'sap_s4hana', 'hubspot',
    'freshdesk', 'intercom', 'topdesk', 'zoho_desk', 'github', 'gitlab', 'guru'
  ));
