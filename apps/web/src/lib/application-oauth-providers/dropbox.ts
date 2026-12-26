import { applicationProviderJson, type ApplicationOAuthDescriptor } from "./types";

export const dropboxOAuth: ApplicationOAuthDescriptor = {
  deploymentClient: "DROPBOX",
  pkce: "s256",
  scopes: ["account_info.read", "files.metadata.read", "files.content.read"],
  authorizationUrl: "https://www.dropbox.com/oauth2/authorize",
  // Without it Dropbox returns a four-hour access token and no refresh token.
  authorizationParams: { token_access_type: "offline" },
  tokenUrl: "https://api.dropboxapi.com/oauth2/token",
  async identify({ accessToken, fetcher }) {
    const account = await applicationProviderJson(
      "https://api.dropboxapi.com/2/users/get_current_account",
      { method: "POST", headers: { authorization: `Bearer ${accessToken}` } },
      fetcher
    );
    const team = account.team as { name?: string } | undefined;
    return {
      name: account.email ? `Dropbox · ${String(account.email)}` : "Dropbox",
      providerAccountId: String(account.account_id ?? "") || null,
      metadata: team?.name ? { teamName: team.name } : {},
    };
  },
};
