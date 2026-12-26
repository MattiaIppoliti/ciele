import { describe, expect, it, vi } from "vitest";
import { zendeskOAuth } from "./zendesk";

const settings = { baseUrl: "https://acme.zendesk.com/agent/home" };
const resolve = (url: typeof zendeskOAuth.tokenUrl, baseUrl: string) =>
  typeof url === "function" ? url({ baseUrl }) : url;

function identify(token: Record<string, unknown>, response = Response.json({ brands: [] })) {
  const fetcher = vi.fn<typeof fetch>(async () => response);
  return {
    fetcher,
    result: zendeskOAuth.identify({ token, accessToken: "access", settings, fetcher }),
  };
}

describe("zendesk OAuth", () => {
  it("builds both endpoints on the Organization's own site", () => {
    expect(resolve(zendeskOAuth.authorizationUrl, settings.baseUrl)).toBe(
      "https://acme.zendesk.com/oauth/authorizations/new"
    );
    expect(resolve(zendeskOAuth.tokenUrl, settings.baseUrl)).toBe(
      "https://acme.zendesk.com/oauth/tokens"
    );
  });

  it.each(["https://help.acme.example", "https://zendesk.com.evil.example", "http://acme.zendesk.com", ""])(
    "refuses %j as a site",
    (baseUrl) => {
      expect(() => resolve(zendeskOAuth.tokenUrl, baseUrl)).toThrow("Zendesk");
      expect(() => resolve(zendeskOAuth.authorizationUrl, baseUrl)).toThrow("Zendesk");
    }
  );

  it("proves the token can read and stores where to renew it", async () => {
    const { fetcher, result } = identify({ expires_in: 1800, refresh_token: "refresh" });
    await expect(result).resolves.toEqual({
      name: "acme.zendesk.com",
      providerAccountId: "acme.zendesk.com",
      metadata: { baseUrl: "https://acme.zendesk.com" },
      credentials: {
        baseUrl: "https://acme.zendesk.com",
        tokenUrl: "https://acme.zendesk.com/oauth/tokens",
      },
    });
    expect(fetcher.mock.calls[0][0]).toBe(
      "https://acme.zendesk.com/api/v2/brands?page%5Bsize%5D=1"
    );
    expect(fetcher.mock.calls[0][1]?.headers).toEqual({ authorization: "Bearer access" });
  });

  it("drops the unusable refresh token of a token that never expires", async () => {
    const { credentials } = await identify({ expires_in: null, refresh_token: "refresh" }).result;
    expect({ refreshToken: "refresh", expiresAt: "now", ...credentials }).toMatchObject({
      refreshToken: undefined,
      expiresAt: undefined,
    });
  });

  it("fails when the account may not read brands", async () => {
    await expect(
      identify({ expires_in: 1800 }, Response.json({ error: "Forbidden" }, { status: 403 })).result
    ).rejects.toThrow("HTTP 403");
  });
});
