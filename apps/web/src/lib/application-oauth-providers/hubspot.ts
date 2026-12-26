import { applicationProviderJson, type ApplicationOAuthDescriptor } from "./types";

export const hubSpotOAuth: ApplicationOAuthDescriptor = {
  deploymentClient: "HUBSPOT",
  // The authorization URL documents no challenge parameter for this kind of
  // app; only HubSpot's own MCP server asks for one.
  // https://developers.hubspot.com/docs/apps/developer-platform/build-apps/authentication/oauth/working-with-oauth
  pkce: "unsupported",
  // Every scope the app marks as required has to be requested, `oauth` included.
  scopes: [
    "oauth",
    "cms.blogs.blog_posts.read",
    "cms.blogs.settings.read",
    "cms.domains.read",
    "cms.pages.landing_pages.read",
    "cms.pages.site_pages.read",
  ],
  authorizationUrl: "https://app.hubspot.com/oauth/authorize",
  tokenUrl: "https://api.hubapi.com/oauth/2026-09/token",
  async identify({ token, accessToken, fetcher }) {
    const hubId = String(token.hub_id ?? "");
    const { results } = await applicationProviderJson(
      "https://api.hubapi.com/cms/domains/2026-09?limit=100",
      { headers: { authorization: `Bearer ${accessToken}` } },
      fetcher
    );
    const domains = Array.isArray(results) ? (results as Array<Record<string, unknown>>) : [];
    // The guide and the schema name the primary flag differently.
    const primary = domains.find((domain) => domain.isPrimarySitePage || domain.primarySitePage);
    return {
      name: String(primary?.domain ?? "") || `HubSpot ${hubId}`.trim(),
      providerAccountId: hubId || null,
      metadata: { hubId },
    };
  },
};
