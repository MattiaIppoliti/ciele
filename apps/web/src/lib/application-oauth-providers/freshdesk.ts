import { trustedApplicationSite, type ApplicationKeyConnect } from "./types";

/** Freshdesk's API takes a key, so connecting has no redirect. */
export const connectFreshdesk: ApplicationKeyConnect = async (input) => {
  // The API answers only on this domain, never on a custom help center one.
  const baseUrl = trustedApplicationSite(input.settings.baseUrl, ["freshdesk.com"], "Freshdesk");
  const apiKey = input.apiKey.trim();
  if (!apiKey) throw new Error("Enter your Freshdesk API key");
  const response = await (input.fetcher ?? fetch)(`${baseUrl}/api/v2/solutions/categories`, {
    cache: "no-store",
    redirect: "error",
    headers: {
      accept: "application/json",
      // The key is the username; Freshdesk ignores the password.
      authorization: `Basic ${Buffer.from(`${apiKey}:X`).toString("base64")}`,
    },
  });
  if (response.status === 401) {
    throw new Error("Freshdesk rejected this API key. Copy it again from Profile settings.");
  }
  if (response.status === 403) {
    throw new Error("This API key's agent does not have permission to view solutions in Freshdesk.");
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok || !Array.isArray(body)) {
    throw new Error(`Freshdesk could not be reached at this address (HTTP ${response.status})`);
  }
  const { hostname } = new URL(baseUrl);
  return {
    credentials: { accessToken: apiKey, baseUrl },
    name: input.settings.connectionName?.trim() || hostname,
    providerAccountId: hostname,
    scopes: [],
    metadata: {},
  };
};
