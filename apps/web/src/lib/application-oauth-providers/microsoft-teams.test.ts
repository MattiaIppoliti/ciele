import { describe, expect, it, vi } from "vitest";
import { microsoftTeamsOAuth } from "./microsoft-teams";

function identify(fetcher: typeof fetch) {
  return microsoftTeamsOAuth.identify({
    token: {},
    accessToken: "token",
    settings: {},
    fetcher,
  });
}

describe("microsoftTeamsOAuth", () => {
  it("names the account and proves it can read Teams", async () => {
    const fetcher = vi.fn<typeof fetch>(async (url) =>
      Response.json(
        String(url).includes("joinedTeams")
          ? { value: [] }
          : { id: "user-1", displayName: "Robin Kline", userPrincipalName: "robin@contoso.com" }
      )
    );
    await expect(identify(fetcher)).resolves.toEqual({
      name: "Robin Kline",
      providerAccountId: "user-1",
      metadata: { principal: "robin@contoso.com" },
      credentials: { tenantId: "organizations" },
    });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      "https://graph.microsoft.com/v1.0/me?$select=id,displayName,userPrincipalName",
      "https://graph.microsoft.com/v1.0/me/joinedTeams",
    ]);
    expect(fetcher.mock.calls[1]![1]).toMatchObject({
      headers: { authorization: "Bearer token" },
      redirect: "error",
    });
  });

  it("refuses an account that cannot read Teams", async () => {
    const fetcher = vi.fn<typeof fetch>(async (url) =>
      String(url).includes("joinedTeams")
        ? Response.json({ error: { code: "Forbidden" } }, { status: 403 })
        : Response.json({ id: "user-1" })
    );
    await expect(identify(fetcher)).rejects.toThrow("HTTP 403");
  });

  it("requests only read scopes", () => {
    expect(microsoftTeamsOAuth.scopes.filter((scope) => /write|send/i.test(scope))).toEqual([]);
    expect(microsoftTeamsOAuth.scopes).toContain("offline_access");
  });
});
