import { applicationProviderJson, type ApplicationOAuthDescriptor } from "./types";

const NOTION_VERSION = "2026-12-01";

export const notionOAuth: ApplicationOAuthDescriptor = {
  deploymentClient: "NOTION",
  // The REST API's OAuth flow documents no PKCE parameter (only Notion's MCP
  // server does); the client secret and `state` bind the exchange instead.
  // https://developers.notion.com/guides/authorization/overview
  pkce: "unsupported",
  // Notion has none: read access is a capability of the registered connection.
  scopes: [],
  authorizationUrl: "https://api.notion.com/v1/oauth/authorize",
  authorizationParams: { owner: "user" },
  tokenUrl: "https://api.notion.com/v1/oauth/token",
  tokenRequest: {
    format: "json",
    clientAuth: "basic",
    headers: { "notion-version": NOTION_VERSION },
  },
  async identify({ token, accessToken, fetcher }) {
    await applicationProviderJson(
      "https://api.notion.com/v1/search",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${accessToken}`,
          "content-type": "application/json",
          "notion-version": NOTION_VERSION,
        },
        body: JSON.stringify({ page_size: 1 }),
      },
      fetcher
    );
    const workspaceName = String(token.workspace_name ?? "");
    return {
      name: workspaceName || "Notion",
      providerAccountId: String(token.workspace_id ?? "") || null,
      metadata: { workspaceName, botId: String(token.bot_id ?? "") },
    };
  },
};
