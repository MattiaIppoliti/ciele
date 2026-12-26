import type { ApplicationOAuthDescriptor } from "./types";

export const jiraOAuth: ApplicationOAuthDescriptor = {
  deploymentClient: "JIRA",
  // Advertised by https://auth.atlassian.com/.well-known/openid-configuration
  // (`code_challenge_methods_supported`), though the 3LO guide never mentions it.
  pkce: "s256",
  scopes: ["read:jira-work", "offline_access"],
  authorizationUrl: "https://auth.atlassian.com/authorize",
  authorizationParams: { audience: "api.atlassian.com", prompt: "consent" },
  tokenUrl: "https://auth.atlassian.com/oauth/token",
  tokenRequest: { format: "json" },
  // The endpoint answers with a bare array, so it is read here rather than
  // through `applicationProviderJson`, which returns an object.
  async identify({ accessToken, fetcher }) {
    const response = await fetcher(
      "https://api.atlassian.com/oauth/token/accessible-resources",
      {
        headers: { accept: "application/json", authorization: `Bearer ${accessToken}` },
        cache: "no-store",
        redirect: "error",
      }
    );
    const resources: unknown = await response.json().catch(() => null);
    if (!response.ok || !Array.isArray(resources)) {
      throw new Error(`Provider authorization failed (HTTP ${response.status})`);
    }
    // One grant can also cover Confluence, whose entries carry no Jira scope.
    const sites = (resources as Array<Record<string, unknown>>)
      .filter(({ scopes }) => Array.isArray(scopes) && scopes.includes("read:jira-work"))
      .map(({ id, name, url }) => ({
        cloudId: String(id),
        name: String(name),
        url: String(url),
      }));
    if (sites.length === 0) {
      throw new Error("The authorization covers no Jira site");
    }
    return {
      name: sites.map((site) => site.name).join(", "),
      providerAccountId: sites.map((site) => new URL(site.url).hostname).join(", "),
      metadata: { sites },
    };
  },
};
