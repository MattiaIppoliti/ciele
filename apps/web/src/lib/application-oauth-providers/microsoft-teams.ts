import { applicationProviderJson, type ApplicationOAuthDescriptor } from "./types";

const MICROSOFT_LOGIN = "https://login.microsoftonline.com/organizations/oauth2/v2.0";
const GRAPH = "https://graph.microsoft.com/v1.0";

export const microsoftTeamsOAuth: ApplicationOAuthDescriptor = {
  deploymentClient: "MICROSOFT",
  pkce: "s256",
  // ChannelMessage.Read.All always needs a tenant administrator's consent.
  scopes: [
    "offline_access",
    "User.Read",
    "Team.ReadBasic.All",
    "Channel.ReadBasic.All",
    "ChannelMessage.Read.All",
  ],
  authorizationUrl: `${MICROSOFT_LOGIN}/authorize`,
  tokenUrl: `${MICROSOFT_LOGIN}/token`,
  async identify({ accessToken, fetcher }) {
    const init = { headers: { authorization: `Bearer ${accessToken}` } };
    const profile = await applicationProviderJson(
      `${GRAPH}/me?$select=id,displayName,userPrincipalName`,
      init,
      fetcher
    );
    // A valid sign-in is not yet Teams access; fail here, not at the first sync.
    await applicationProviderJson(`${GRAPH}/me/joinedTeams`, init, fetcher);
    return {
      name: String(profile.displayName ?? profile.userPrincipalName ?? "Microsoft Teams"),
      providerAccountId: String(profile.id ?? "") || null,
      metadata: { principal: String(profile.userPrincipalName ?? "") },
      credentials: { tenantId: "organizations" },
    };
  },
};
