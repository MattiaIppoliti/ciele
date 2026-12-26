import { describe, expect, it, vi } from "vitest";
import { hubSpotOAuth } from "./hubspot";

function identify(response: Response) {
  const fetcher = vi.fn<typeof fetch>(async () => response);
  return {
    fetcher,
    result: hubSpotOAuth.identify({
      token: { hub_id: 1234567 },
      accessToken: "access",
      settings: {},
      fetcher,
    }),
  };
}

describe("hubspot OAuth", () => {
  it("asks for read scopes only", () => {
    expect(hubSpotOAuth.scopes.filter((scope) => !scope.endsWith(".read"))).toEqual(["oauth"]);
  });

  it("proves the token can read and names the account after its website", async () => {
    const { fetcher, result } = identify(
      Response.json({
        total: 2,
        results: [
          { id: "1", domain: "1234567.hs-sites.com", isPrimarySitePage: false },
          { id: "2", domain: "www.example.com", isPrimarySitePage: true },
        ],
      })
    );
    await expect(result).resolves.toEqual({
      name: "www.example.com",
      providerAccountId: "1234567",
      metadata: { hubId: "1234567" },
    });
    expect(fetcher.mock.calls[0][0]).toBe("https://api.hubapi.com/cms/domains/2026-09?limit=100");
    expect(fetcher.mock.calls[0][1]?.headers).toEqual({ authorization: "Bearer access" });
  });

  it("falls back to the account number", async () => {
    await expect(identify(Response.json({ total: 0, results: [] })).result).resolves.toMatchObject({
      name: "HubSpot 1234567",
    });
  });

  it("fails when the token may not read", async () => {
    await expect(
      identify(Response.json({ category: "MISSING_SCOPES" }, { status: 403 })).result
    ).rejects.toThrow("HTTP 403");
  });
});
