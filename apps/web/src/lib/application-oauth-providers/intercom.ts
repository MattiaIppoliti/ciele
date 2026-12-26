import {
  applicationProviderJson,
  trustedApplicationSite,
  type ApplicationOAuthDescriptor,
} from "./types";

const API = "https://api.intercom.io";
/** Where a workspace's data lives. The default host forwards, but through the US. */
const REGION_API: Record<string, string> = {
  EU: "https://api.eu.intercom.io",
  AU: "https://api.au.intercom.io",
};

const SIGN_IN_HOSTS = ["app.intercom.com", "app.eu.intercom.com", "app.au.intercom.com"];

export const intercomOAuth: ApplicationOAuthDescriptor = {
  deploymentClient: "INTERCOM",
  // Intercom documents only client_id, state and redirect_uri: no challenge is
  // ever checked, so the client secret and `state` carry the binding.
  pkce: "unsupported",
  // Chosen on the app in the Developer Hub, never in the request.
  scopes: [],
  // Each region signs its admins in on its own host.
  authorizationUrl: ({ baseUrl }) => {
    const site = trustedApplicationSite(baseUrl, ["intercom.com"], "Intercom");
    if (!SIGN_IN_HOSTS.includes(new URL(site).hostname)) {
      throw new Error("Enter your Intercom https:// address, such as https://app.eu.intercom.com");
    }
    return `${site}/oauth`;
  },
  tokenUrl: `${API}/auth/eagle/token`,
  async identify({ accessToken, fetcher }) {
    const headers = {
      accept: "application/json",
      authorization: `Bearer ${accessToken}`,
      "intercom-version": "2.19",
    };
    const me = await applicationProviderJson(`${API}/me`, { headers }, fetcher);
    const app = (me.app ?? {}) as Record<string, unknown>;
    const region = String(app.region ?? "").toUpperCase();
    const baseUrl = REGION_API[region] ?? API;
    // Refused when the app was not given permission to read articles.
    await applicationProviderJson(`${baseUrl}/help_center/help_centers`, { headers }, fetcher);
    return {
      name: String(app.name || "Intercom"),
      providerAccountId: String(app.id_code ?? "") || null,
      metadata: { region },
      credentials: { baseUrl },
    };
  },
};
