import { applicationProviderJson, type ApplicationOAuthDescriptor } from "./types";

export const gitLabOAuth: ApplicationOAuthDescriptor = {
  deploymentClient: "GITLAB",
  // https://docs.gitlab.com/api/oauth2/#authorization-code-with-proof-key-for-code-exchange-pkce
  pkce: "s256",
  // The narrowest scope that lists projects and reads wikis: `read_repository`
  // opens only the files API.
  scopes: ["read_api"],
  authorizationUrl: "https://gitlab.com/oauth/authorize",
  tokenUrl: "https://gitlab.com/oauth/token",
  async identify({ accessToken, fetcher }) {
    const user = await applicationProviderJson(
      "https://gitlab.com/api/v4/user",
      { headers: { authorization: `Bearer ${accessToken}` } },
      fetcher
    );
    return {
      name: user.username ? `GitLab · ${String(user.username)}` : "GitLab",
      providerAccountId: String(user.id ?? "") || null,
      metadata: {},
    };
  },
};
