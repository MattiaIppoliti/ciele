import { applicationProviderJson, type ApplicationOAuthDescriptor } from "./types";

export const sharePointOAuth: ApplicationOAuthDescriptor = {
  deploymentClient: "MICROSOFT",
  pkce: "s256",
  // Sites.Read.All covers sites, pages and library files, limited to what the
  // authorizing account can open.
  scopes: ["offline_access", "Sites.Read.All", "User.Read"],
  authorizationUrl: "https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize",
  tokenUrl: "https://login.microsoftonline.com/organizations/oauth2/v2.0/token",
  async identify({ accessToken, fetcher }) {
    const profile = await applicationProviderJson(
      "https://graph.microsoft.com/v1.0/me?$select=id,displayName,userPrincipalName",
      { headers: { authorization: `Bearer ${accessToken}` } },
      fetcher
    );
    const principal = String(profile.userPrincipalName ?? "");
    return {
      name: principal ? `SharePoint (${principal})` : "SharePoint",
      providerAccountId: String(profile.id ?? "") || null,
      metadata: { principal },
      credentials: { tenantId: "organizations" },
    };
  },
};
