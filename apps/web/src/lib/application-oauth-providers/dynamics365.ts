import {
  applicationProviderJson,
  trustedApplicationSite,
  type ApplicationOAuthDescriptor,
  type ApplicationProviderSettings,
} from "./types";

const SITE_LABEL = "Dynamics 365";

/**
 * The Dataverse environment origin. Every region that signs in at
 * login.microsoftonline.com is `{org}.crm{n}.dynamics.com`; US Government High
 * and China use other domains and another authority, and other dynamics.com
 * hosts are not Dataverse.
 */
function environmentOrigin(settings: ApplicationProviderSettings): string {
  const origin = trustedApplicationSite(settings.baseUrl, ["dynamics.com"], SITE_LABEL);
  if (!/^https:\/\/[a-z0-9-]+\.crm\d*\.dynamics\.com$/.test(origin)) {
    throw new Error(`Enter your ${SITE_LABEL} https:// address`);
  }
  return origin;
}

export const dynamics365OAuth: ApplicationOAuthDescriptor = {
  deploymentClient: "MICROSOFT",
  pkce: "s256",
  scopes: ["offline_access"],
  siteScopes: (settings) => [`${environmentOrigin(settings)}/user_impersonation`],
  authorizationUrl: "https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize",
  tokenUrl: "https://login.microsoftonline.com/organizations/oauth2/v2.0/token",
  async identify({ accessToken, settings, fetcher }) {
    const baseUrl = environmentOrigin(settings);
    const read = (path: string) =>
      applicationProviderJson(
        `${baseUrl}/api/data/v9.2/${path}`,
        { headers: { accept: "application/json", authorization: `Bearer ${accessToken}` } },
        fetcher
      );
    const account = await read("WhoAmI");
    // WhoAmI answers for any user; this fails now when the role cannot read articles.
    await read("knowledgearticles?$select=knowledgearticleid&$top=1");
    return {
      name: new URL(baseUrl).hostname,
      providerAccountId: String(account.OrganizationId ?? "") || null,
      metadata: { baseUrl },
      credentials: { tenantId: "organizations", baseUrl },
    };
  },
};
