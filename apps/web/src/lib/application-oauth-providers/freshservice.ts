import { trustedApplicationSite, type ApplicationKeyConnect } from "./types";

/** Freshservice's API takes a key, so connecting has no redirect. */
export const connectFreshservice: ApplicationKeyConnect = async (input) => {
  const baseUrl = trustedApplicationSite(
    input.settings.baseUrl,
    ["freshservice.com"],
    "Freshservice"
  );
  const apiKey = input.apiKey.trim();
  if (!apiKey) throw new Error("Enter your Freshservice API key");
  const response = await (input.fetcher ?? fetch)(`${baseUrl}/api/v2/solutions/categories`, {
    cache: "no-store",
    redirect: "error",
    headers: {
      accept: "application/json",
      // The key is the username; Freshservice ignores the password.
      authorization: `Basic ${Buffer.from(`${apiKey}:X`).toString("base64")}`,
    },
  });
  if (response.status === 401) {
    throw new Error("Freshservice rejected this API key. Copy it again from Profile settings.");
  }
  if (response.status === 403) {
    throw new Error(
      "This API key's agent does not have permission to view solutions in Freshservice."
    );
  }
  const body = (await response.json().catch(() => null)) as { categories?: unknown } | null;
  if (!response.ok || !Array.isArray(body?.categories)) {
    throw new Error(`Freshservice could not be reached at this address (HTTP ${response.status})`);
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
