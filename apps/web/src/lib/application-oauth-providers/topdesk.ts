import { trustedApplicationSite, type ApplicationKeyConnect } from "./types";

/** TOPdesk takes an operator's application password, so connecting has no redirect. */
export const connectTopdesk: ApplicationKeyConnect = async (input) => {
  const baseUrl = trustedApplicationSite(input.settings.baseUrl, ["topdesk.net"], "TOPdesk");
  const username = input.settings.username?.trim();
  if (!username) throw new Error("Enter the TOPdesk operator login name");
  const password = input.apiKey.trim();
  if (!password) throw new Error("Enter the TOPdesk application password");
  const response = await (input.fetcher ?? fetch)(
    `${baseUrl}/services/knowledge-base-v1/knowledgeItems?page_size=1`,
    {
      cache: "no-store",
      redirect: "error",
      headers: {
        accept: "application/json",
        authorization: `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`,
      },
    }
  );
  // An empty knowledge base is answered with 204 and no body.
  const body =
    response.status === 204
      ? { item: [] }
      : ((await response.json().catch(() => null)) as { item?: unknown; detail?: unknown } | null);
  if (body && "detail" in body && /feature flag/i.test(String(body.detail))) {
    throw new Error(
      "The Knowledge Base API is not active in this TOPdesk. Ask TOPdesk support to activate it."
    );
  }
  if (response.status === 401) {
    throw new Error(
      "TOPdesk rejected this login. Use an application password from My Settings, not the operator's own password."
    );
  }
  if (response.status === 403) {
    throw new Error("This TOPdesk operator does not have permission to read the knowledge base.");
  }
  if (!response.ok || !Array.isArray(body?.item)) {
    throw new Error(`TOPdesk could not be reached at this address (HTTP ${response.status})`);
  }
  const { hostname } = new URL(baseUrl);
  return {
    credentials: { accessToken: password, username, baseUrl },
    name: input.settings.connectionName?.trim() || hostname,
    providerAccountId: hostname,
    scopes: [],
    metadata: {},
  };
};
