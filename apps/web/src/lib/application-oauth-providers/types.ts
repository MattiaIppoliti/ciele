import type { ApplicationCredentials } from "@agent-hub/agent";

/** What an admin typed into the Connect form; never returned to the browser. */
export interface ApplicationProviderSettings {
  /** Human-readable name chosen by the Organization administrator. */
  connectionName?: string;
  /** Salesforce production, sandbox, or validated My Domain origin. */
  loginUrl?: string;
  /** The Organization's own site at the provider. */
  baseUrl?: string;
  /** Customer-owned OAuth registration. */
  clientId?: string;
  clientSecret?: string;
  /** The account a key belongs to, when the provider asks for both. */
  username?: string;
  /** SAP SuccessFactors tenant. */
  companyId?: string;
}

/** The connected account, as its Application Connection row stores it. */
export interface ApplicationGrant {
  credentials: ApplicationCredentials;
  name: string;
  providerAccountId: string | null;
  scopes: string[];
  metadata: Record<string, unknown>;
}

/**
 * Connects a provider that takes a key instead of a consent screen: proves the
 * key can read, and returns what to store. Errors are shown to the admin.
 */
export type ApplicationKeyConnect = (input: {
  settings: ApplicationProviderSettings;
  apiKey: string;
  fetcher?: typeof fetch;
}) => Promise<ApplicationGrant>;

/**
 * One OAuth provider as data. Every URL that depends on what an admin typed
 * is built through `trustedApplicationSite`, so a form field can never point
 * the client secret at another host.
 */
export interface ApplicationOAuthDescriptor {
  /**
   * Environment prefix of the deployment's own app (`<PREFIX>_APPLICATION_CLIENT_ID`
   * and `_SECRET`), or null when each Organization enters its registration.
   */
  deploymentClient: | "MICROSOFT"
    // Two apps, not one: Atlassian keeps one grant per app and account, and
    // consenting to the second product replaces the first one's scopes.
    | "CONFLUENCE"
    | "JIRA"
    | "NOTION"
    | "BOX"
    | "DROPBOX"
    | "HUBSPOT"
    | "INTERCOM"
    | "ZOHO"
    | "GITHUB"
    | "GITLAB"
    | null;
  /** `unsupported` only when the provider ignores or rejects PKCE; say why beside it. */
  pkce: "s256" | "unsupported";
  scopes: string[];
  /** Between scopes in the authorization URL; a space unless the provider wants otherwise. */
  scopeSeparator?: ",";
  /** Scopes that name the Organization's own site, such as a Dataverse resource. */
  siteScopes?: (settings: ApplicationProviderSettings) => string[];
  authorizationUrl: string | ((settings: ApplicationProviderSettings) => string);
  /** Extra authorization parameters, such as `access_type`. */
  authorizationParams?: Record<string, string>;
  tokenUrl: string | ((settings: ApplicationProviderSettings) => string);
  /** Form encoding with the client in the body unless the provider wants otherwise. */
  tokenRequest?: {
    format?: "form" | "json";
    clientAuth?: "body" | "basic";
    headers?: Record<string, string>;
  };
  /**
   * Names the authorized account, proving the token can read. `token` is the
   * raw token response; `credentials` is merged over what the exchange stores.
   */
  identify(input: {
    token: Record<string, unknown>;
    accessToken: string;
    settings: ApplicationProviderSettings;
    fetcher: typeof fetch;
  }): Promise<{
    name: string;
    providerAccountId: string | null;
    metadata: Record<string, unknown>;
    credentials?: Partial<ApplicationCredentials>;
  }>;
}

/** The https origin of an admin-entered site, when it is on one of `suffixes`. */
export function trustedApplicationSite(
  raw: string | undefined,
  suffixes: string[],
  label: string
): string {
  const invalid = () => new Error(`Enter your ${label} https:// address`);
  let url: URL;
  try {
    url = new URL(raw?.trim() ?? "");
  } catch {
    throw invalid();
  }
  const host = url.hostname.toLowerCase();
  if (
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    !suffixes.some((suffix) => host.endsWith(`.${suffix}`))
  ) {
    throw invalid();
  }
  return url.origin;
}

/** One JSON call to a provider while connecting; a refusal never echoes its body. */
export async function applicationProviderJson(
  url: string,
  init: RequestInit,
  fetcher: typeof fetch
): Promise<Record<string, unknown>> {
  const response = await fetcher(url, { cache: "no-store", ...init, redirect: "error" });
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || !body || body.ok === false || body.error) {
    throw new Error(`Provider authorization failed (HTTP ${response.status})`);
  }
  return body;
}
