import { describe, expect, it, vi } from "vitest";
import { notionOAuth } from "./notion";

const token = {
  access_token: "secret",
  token_type: "bearer",
  refresh_token: "nrt_1",
  bot_id: "bot-1",
  workspace_id: "workspace-1",
  workspace_name: "Campus",
  workspace_icon: null,
  duplicated_template_id: null,
};

const identify = (response: Response, overrides: Record<string, unknown> = {}) => {
  const fetcher = vi.fn<typeof fetch>(async () => response);
  return {
    fetcher,
    result: notionOAuth.identify({
      token: { ...token, ...overrides }, accessToken: "secret", settings: {}, fetcher,
    }),
  };
};
const list = () => Response.json({ object: "list", results: [], has_more: false, next_cursor: null });

describe("notionOAuth", () => {
  it("names the workspace after proving the token can read", async () => {
    const { fetcher, result } = identify(list());
    await expect(result).resolves.toEqual({
      name: "Campus",
      providerAccountId: "workspace-1",
      metadata: { workspaceName: "Campus", botId: "bot-1" },
    });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe("https://api.notion.com/v1/search");
    expect(init).toMatchObject({
      method: "POST",
      headers: { authorization: "Bearer secret", "notion-version": "2026-12-01" },
    });
  });

  it("falls back to a name when the workspace has none", async () => {
    await expect(identify(list(), { workspace_name: null }).result).resolves.toMatchObject({ name: "Notion" });
  });

  it("refuses a connection registered without the read capability", async () => {
    const refused = Response.json({ object: "error", code: "restricted_resource" }, { status: 403 });
    await expect(identify(refused).result).rejects.toThrow("HTTP 403");
  });

  it("asks for the user-owned grant Notion requires, without PKCE or scopes", () => {
    expect(notionOAuth).toMatchObject({
      pkce: "unsupported",
      scopes: [],
      authorizationParams: { owner: "user" },
      tokenRequest: { format: "json", clientAuth: "basic", headers: { "notion-version": "2026-12-01" } },
    });
  });
});
