import { boxOAuth } from "./box";
import { confluenceOAuth } from "./confluence";
import { dropboxOAuth } from "./dropbox";
import { dynamics365OAuth } from "./dynamics365";
import { connectFreshservice } from "./freshservice";
import { jiraOAuth } from "./jira";
import { microsoftTeamsOAuth } from "./microsoft-teams";
import { notionOAuth } from "./notion";
import { sharePointOAuth } from "./sharepoint";
import { zendeskOAuth } from "./zendesk";
import { hubSpotOAuth } from "./hubspot";
import { intercomOAuth } from "./intercom";
import { zohoDeskOAuth } from "./zoho-desk";
import { gitHubOAuth } from "./github";
import { gitLabOAuth } from "./gitlab";
import { connectSapSuccessFactors } from "./sap-successfactors";
import { connectSapS4Hana } from "./sap-s4hana";
import { connectFreshdesk } from "./freshdesk";
import { connectTopdesk } from "./topdesk";
import { connectGuru } from "./guru";
import type { ApplicationKeyConnect, ApplicationOAuthDescriptor } from "./types";

export * from "./types";

export const APPLICATION_OAUTH_DESCRIPTORS = {
  sharepoint: sharePointOAuth,
  confluence: confluenceOAuth,
  notion: notionOAuth,
  zendesk: zendeskOAuth,
  microsoft_teams: microsoftTeamsOAuth,
  box: boxOAuth,
  dropbox: dropboxOAuth,
  jira: jiraOAuth,
  dynamics365: dynamics365OAuth,
  hubspot: hubSpotOAuth,
  intercom: intercomOAuth,
  zoho_desk: zohoDeskOAuth,
  github: gitHubOAuth,
  gitlab: gitLabOAuth,
} as const satisfies Record<string, ApplicationOAuthDescriptor>;

export type DescribedOAuthProvider = keyof typeof APPLICATION_OAUTH_DESCRIPTORS;

/** The provider's descriptor; undefined for a key provider and the original six, wired by hand. */
export function applicationOAuthDescriptor(
  provider: string
): ApplicationOAuthDescriptor | undefined {
  return Object.hasOwn(APPLICATION_OAUTH_DESCRIPTORS, provider)
    ? APPLICATION_OAUTH_DESCRIPTORS[provider as DescribedOAuthProvider]
    : undefined;
}

/** Providers that authenticate with a key the admin enters, so connecting has no redirect. */
export const APPLICATION_KEY_PROVIDERS = {
  freshservice: connectFreshservice,
  sap_successfactors: connectSapSuccessFactors,
  sap_s4hana: connectSapS4Hana,
  freshdesk: connectFreshdesk,
  topdesk: connectTopdesk,
  guru: connectGuru,
} as const satisfies Record<string, ApplicationKeyConnect>;

export type ApplicationKeyProvider = keyof typeof APPLICATION_KEY_PROVIDERS;

export function isApplicationKeyProvider(provider: string): provider is ApplicationKeyProvider {
  return Object.hasOwn(APPLICATION_KEY_PROVIDERS, provider);
}
