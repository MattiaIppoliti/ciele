import { applicationProviderJson, type ApplicationOAuthDescriptor } from "./types";

export const boxOAuth: ApplicationOAuthDescriptor = {
  deploymentClient: "BOX",
  // Box's authorize and token references list no PKCE parameter, so sending
  // one would look like a control and be none.
  // https://developer.box.com/reference/get-authorize
  pkce: "unsupported",
  // Box refuses file downloads to `root_readonly`; `root_readwrite` is the
  // narrowest scope that can read content. The Connector only ever reads.
  // https://developer.box.com/guides/api-calls/permissions-and-errors/scopes
  scopes: ["root_readwrite"],
  authorizationUrl: "https://account.box.com/api/oauth2/authorize",
  tokenUrl: "https://api.box.com/oauth2/token",
  async identify({ accessToken, fetcher }) {
    const user = await applicationProviderJson(
      "https://api.box.com/2.0/users/me?fields=id,name,login",
      { headers: { accept: "application/json", authorization: `Bearer ${accessToken}` } },
      fetcher
    );
    return {
      name: String(user.login || user.name || "Box"),
      providerAccountId: String(user.id ?? "") || null,
      metadata: { login: user.login ?? null },
    };
  },
};
