import {
  applicationProviderJson,
  trustedApplicationSite,
  type ApplicationOAuthDescriptor,
  type ApplicationProviderSettings,
} from "./types";

/**
 * Zoho Desk address to account server, one line per documented data center.
 * China is left out: an app's multi-data-center setting does not reach it.
 */
const ACCOUNT_SERVERS: Record<string, string> = {
  "desk.zoho.com": "accounts.zoho.com",
  "desk.zoho.eu": "accounts.zoho.eu",
  "desk.zoho.in": "accounts.zoho.in",
  "desk.zoho.com.au": "accounts.zoho.com.au",
  "desk.zoho.jp": "accounts.zoho.jp",
  "desk.zohocloud.ca": "accounts.zohocloud.ca",
  "desk.zoho.sa": "accounts.zoho.sa",
  "desk.zoho.uk": "accounts.zoho.uk",
  "desk.zoho.sg": "accounts.zoho.sg",
  "desk.zoho.ae": "accounts.zoho.ae",
};
const SITE_SUFFIXES = Object.keys(ACCOUNT_SERVERS).map((host) => host.slice("desk.".length));

function dataCenter(settings: ApplicationProviderSettings) {
  const baseUrl = trustedApplicationSite(settings.baseUrl, SITE_SUFFIXES, "Zoho Desk");
  const { hostname } = new URL(baseUrl);
  if (!Object.hasOwn(ACCOUNT_SERVERS, hostname)) {
    throw new Error("Enter your Zoho Desk https:// address, such as https://desk.zoho.eu");
  }
  return { baseUrl, accounts: `https://${ACCOUNT_SERVERS[hostname]}` };
}

export const zohoDeskOAuth: ApplicationOAuthDescriptor = {
  deploymentClient: "ZOHO",
  // Optional for a server-based app, and recommended by Zoho.
  pkce: "s256",
  scopes: ["Desk.articles.READ", "Desk.basic.READ"],
  scopeSeparator: ",",
  authorizationUrl: (settings) => `${dataCenter(settings).accounts}/oauth/v2/auth`,
  authorizationParams: {
    // Without `consent`, a second connection gets no refresh token.
    access_type: "offline",
    prompt: "consent",
  },
  tokenUrl: (settings) => `${dataCenter(settings).accounts}/oauth/v2/token`,
  async identify({ accessToken, settings, fetcher }) {
    const { baseUrl } = dataCenter(settings);
    const { data } = await applicationProviderJson(
      `${baseUrl}/api/v1/accessibleOrganizations`,
      { headers: { authorization: `Bearer ${accessToken}` } },
      fetcher
    );
    const organization = (Array.isArray(data) ? data[0] : undefined) as
      | { id?: unknown; companyName?: unknown }
      | undefined;
    if (!organization?.id) throw new Error("This account has no Zoho Desk organization");
    const organizationId = String(organization.id);
    return {
      name: String(organization.companyName || `Zoho Desk ${organizationId}`),
      providerAccountId: organizationId,
      metadata: { baseUrl, organizationId },
      credentials: { baseUrl },
    };
  },
};
