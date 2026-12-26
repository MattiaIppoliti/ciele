import type {
  ApplicationConnectionOwnerType,
  ApplicationProvider,
  ApplicationScopeOption,
} from "./types";

const MEMBER_OWNED_PROVIDERS: ReadonlySet<ApplicationProvider> = new Set([
  "onedrive",
  "google_drive",
  "box",
  "dropbox",
  // A mailbox is a person's (#841): the request is sent from the Editor's own
  // account so colleagues recognise the sender.
  "microsoft_mail",
]);

/** The external account decides whether its authorization belongs to an Organization or Member. */
export function applicationConnectionOwnerType(
  provider: ApplicationProvider
): ApplicationConnectionOwnerType {
  return MEMBER_OWNED_PROVIDERS.has(provider) ? "member" : "organization";
}

/**
 * Providers whose Import is one list of selected scopes: the config is
 * `scopeIds`, and `selectedScopes` once discovery has confirmed them. The
 * original five each keep the bespoke config their stored Imports already use.
 */
export const SELECTED_SCOPE_PROVIDERS = [
  "sharepoint",
  "confluence",
  "notion",
  "zendesk",
  "microsoft_teams",
  "box",
  "dropbox",
  "jira",
  "dynamics365",
  "freshservice",
  "sap_successfactors",
  "sap_s4hana",
  "hubspot",
  "freshdesk",
  "intercom",
  "topdesk",
  "zoho_desk",
  "github",
  "gitlab",
  "guru",
] as const satisfies readonly ApplicationProvider[];

/** Bounds one Import's checkpoint, which carries a cursor per selected scope. */
export const MAX_SELECTED_SCOPES = 20;

export type SelectedScopeProvider = (typeof SELECTED_SCOPE_PROVIDERS)[number];

export function isSelectedScopeProvider(
  provider: ApplicationProvider
): provider is SelectedScopeProvider {
  return (SELECTED_SCOPE_PROVIDERS as readonly ApplicationProvider[]).includes(provider);
}

/** One scope an Import reads, as discovery described it when the Import was saved. */
export type SelectedApplicationScope = Pick<
  ApplicationScopeOption,
  "id" | "label" | "kind" | "metadata"
>;
