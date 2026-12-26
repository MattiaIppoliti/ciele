import { applicationProviderJson, type ApplicationOAuthDescriptor } from "./types";

interface AccessibleResource {
  id: string;
  name: string;
  url: string;
  scopes?: string[];
}

export const confluenceOAuth: ApplicationOAuthDescriptor = {
  deploymentClient: "CONFLUENCE",
  // Not in the 3LO guide, but advertised by the authorization server:
  // https://auth.atlassian.com/.well-known/openid-configuration
  pkce: "s256",
  // The page scope covers blog posts and restriction states; the folder scope
  // is what lets a page inherit the restriction of the folder it sits in.
  scopes: [
    "offline_access",
    "read:space:confluence",
    "read:page:confluence",
    "read:folder:confluence",
  ],
  authorizationUrl: "https://auth.atlassian.com/authorize",
  authorizationParams: { audience: "api.atlassian.com", prompt: "consent" },
  tokenUrl: "https://auth.atlassian.com/oauth/token",
  tokenRequest: { format: "json" },
  async identify({ accessToken, fetcher }) {
    const resources = (await applicationProviderJson(
      "https://api.atlassian.com/oauth/token/accessible-resources",
      { headers: { accept: "application/json", authorization: `Bearer ${accessToken}` } },
      fetcher
    )) as unknown as AccessibleResource[];
    // A self-hoster may use one Atlassian app for Jira too; its sites are listed as well.
    const sites = resources.filter((site) => site.scopes?.includes("read:space:confluence"));
    if (sites.length === 0) {
      throw new Error("This Atlassian account granted no Confluence site");
    }
    return {
      name: sites.map((site) => site.name).join(", "),
      providerAccountId: sites.map((site) => new URL(site.url).hostname).join(", "),
      metadata: { cloudIds: sites.map((site) => site.id) },
    };
  },
};
