import {
  applicationProviderJson,
  trustedApplicationSite,
  type ApplicationOAuthDescriptor,
  type ApplicationProviderSettings,
} from "./types";

const site = (settings: ApplicationProviderSettings) =>
  trustedApplicationSite(settings.baseUrl, ["zendesk.com"], "Zendesk");

const tokenUrl = (settings: ApplicationProviderSettings) => `${site(settings)}/oauth/tokens`;

export const zendeskOAuth: ApplicationOAuthDescriptor = {
  deploymentClient: null,
  // Zendesk recommends PKCE beside the client secret for confidential clients.
  pkce: "s256",
  // Each brand's help center has its own subdomain, which only brands:read lists.
  scopes: ["hc:read", "brands:read"],
  authorizationUrl: (settings) => `${site(settings)}/oauth/authorizations/new`,
  tokenUrl,
  async identify({ token, accessToken, settings, fetcher }) {
    const baseUrl = site(settings);
    // Refused to end users, who cannot list what an Import selects from.
    await applicationProviderJson(
      `${baseUrl}/api/v2/brands?page%5Bsize%5D=1`,
      { headers: { authorization: `Bearer ${accessToken}` } },
      fetcher
    );
    const { hostname } = new URL(baseUrl);
    return {
      name: hostname,
      providerAccountId: hostname,
      metadata: { baseUrl },
      credentials: {
        baseUrl,
        tokenUrl: tokenUrl(settings),
        // A client created before 30 April 2026 may issue a token that never
        // expires, and Zendesk refuses to refresh those: keep it as it is.
        ...((token.expires_in ?? null) === null
          ? { refreshToken: undefined, expiresAt: undefined }
          : {}),
      },
    };
  },
};
