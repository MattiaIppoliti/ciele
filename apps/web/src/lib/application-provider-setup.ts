import type { ApplicationProvider } from "@agent-hub/core";

/** One value the admin types before a provider can be connected. */
export interface ApplicationSetupField {
  name: "baseUrl" | "companyId" | "username" | "clientId" | "clientSecret" | "apiKey";
  label: string;
  placeholder?: string;
  hint?: string;
  /** Shown masked, with a button to reveal it. */
  secret?: true;
}

const site = (placeholder: string, hint: string): ApplicationSetupField => ({
  name: "baseUrl",
  label: "Site address",
  placeholder,
  hint,
});

const apiKey = (label = "API key", hint?: string): ApplicationSetupField => ({
  name: "apiKey",
  label,
  hint,
  secret: true,
});

/** The Organization's own OAuth registration. */
const CLIENT: ApplicationSetupField[] = [
  { name: "clientId", label: "OAuth client ID" },
  { name: "clientSecret", label: "OAuth client secret", secret: true },
];

/**
 * What the Connect form asks for. Every other provider connects with the
 * deployment's own app and one consent screen; a form with an `apiKey` has no
 * consent screen at all.
 */
export const APPLICATION_PROVIDER_SETUP: Partial<
  Record<ApplicationProvider, ApplicationSetupField[]>
> = {
  salesforce: [
    site(
      "https://login.salesforce.com",
      "login.salesforce.com, test.salesforce.com or your https:// My Domain URL."
    ),
    ...CLIENT,
  ],
  servicenow: [
    site("https://your-instance.service-now.com", "Your ServiceNow https:// instance URL."),
    ...CLIENT,
  ],
  zendesk: [
    site(
      "https://your-company.zendesk.com",
      "Your Zendesk https:// address, not a custom help center domain."
    ),
    ...CLIENT,
  ],
  dynamics365: [
    site("https://your-org.crm.dynamics.com", "Your Dynamics 365 https:// environment URL."),
  ],
  freshservice: [
    site("https://your-company.freshservice.com", "Your Freshservice https:// address."),
    apiKey(),
  ],
  freshdesk: [
    site("https://your-company.freshdesk.com", "Your Freshdesk https:// address."),
    apiKey(),
  ],
  topdesk: [
    site("https://your-company.topdesk.net", "Your TOPdesk https:// address."),
    { name: "username", label: "Operator login name" },
    apiKey("Application password", "Create it in TOPdesk under My Settings."),
  ],
  guru: [
    { name: "username", label: "Guru account email or collection ID" },
    apiKey("User or collection token", "A collection token is read only and reaches one collection."),
  ],
  intercom: [
    site("https://app.intercom.com", "The https:// address you see when you open Intercom."),
  ],
  zoho_desk: [
    site("https://desk.zoho.eu", "The https:// address you see when you open Zoho Desk."),
  ],
  sap_successfactors: [
    site("https://api55.sapsf.eu", "The API server of your SAP SuccessFactors data center."),
    { name: "companyId", label: "Company ID" },
    { name: "username", label: "API user ID" },
    { name: "clientId", label: "OAuth client API key" },
    apiKey("OAuth client private key"),
  ],
  sap_s4hana: [
    site("https://my300000-api.s4hana.cloud.sap", "The API address of your SAP S/4HANA Cloud system."),
    { name: "username", label: "Communication user" },
    apiKey("Password"),
  ],
};
