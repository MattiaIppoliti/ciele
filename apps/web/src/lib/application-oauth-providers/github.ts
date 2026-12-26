import { applicationProviderJson, type ApplicationOAuthDescriptor } from "./types";

export const gitHubOAuth: ApplicationOAuthDescriptor = {
  deploymentClient: "GITHUB",
  pkce: "s256",
  // A GitHub App reads what its registration and installation allow. This
  // scope grants nothing: it asks for a token that expires, with a refresh
  // token, even when the registration has expiry turned off.
  scopes: ["offline_access"],
  authorizationUrl: "https://github.com/login/oauth/authorize",
  tokenUrl: "https://github.com/login/oauth/access_token",
  // GitHub answers in form encoding unless asked for JSON.
  tokenRequest: { headers: { accept: "application/json" } },
  async identify({ accessToken, fetcher }) {
    // Not the installations: the app may be installed after this consent.
    const user = await applicationProviderJson(
      "https://api.github.com/user",
      {
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${accessToken}`,
          "user-agent": "Ciele",
          "x-github-api-version": "2022-11-28",
        },
      },
      fetcher
    );
    const login = String(user.login ?? "");
    return {
      name: login || "GitHub",
      providerAccountId: String(user.id ?? "") || null,
      metadata: { login },
    };
  },
};
