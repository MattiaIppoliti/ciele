import { describe, expect, it, vi } from "vitest";
import { zohoDeskOAuth } from "./zoho-desk";

const resolve = (url: typeof zohoDeskOAuth.tokenUrl, baseUrl: string) =>
  typeof url === "function" ? url({ baseUrl }) : url;

function identify(response: Response) {
  const fetcher = vi.fn<typeof fetch>(async () => response);
  return {
    fetcher,
    result: zohoDeskOAuth.identify({
      token: { api_domain: "https://evil.example" },
      accessToken: "access",
      settings: { baseUrl: "https://desk.zoho.eu/agent/acme" },
      fetcher,
    }),
  };
}

describe("zoho desk OAuth", () => {
  it.each([
    ["https://desk.zoho.com", "https://accounts.zoho.com"],
    ["https://desk.zoho.eu/agent/acme/support", "https://accounts.zoho.eu"],
    ["https://desk.zoho.com.au", "https://accounts.zoho.com.au"],
    ["https://desk.zohocloud.ca", "https://accounts.zohocloud.ca"],
    ["https://desk.zoho.uk", "https://accounts.zoho.uk"],
  ])("sends %s to its own account server", (baseUrl, accounts) => {
    expect(resolve(zohoDeskOAuth.authorizationUrl, baseUrl)).toBe(`${accounts}/oauth/v2/auth`);
    expect(resolve(zohoDeskOAuth.tokenUrl, baseUrl)).toBe(`${accounts}/oauth/v2/token`);
  });

  it.each([
    "https://desk.zoho.com.cn",
    "https://crm.zoho.eu",
    "https://desk.zoho.eu.evil.example",
    "https://desk.evil.example",
    "https://x.desk.zoho.eu",
    "http://desk.zoho.eu",
    "",
  ])("never gives the client secret to %j", (baseUrl) => {
    expect(() => resolve(zohoDeskOAuth.tokenUrl, baseUrl)).toThrow("Zoho Desk");
    expect(() => resolve(zohoDeskOAuth.authorizationUrl, baseUrl)).toThrow("Zoho Desk");
  });

  it("asks for a refresh token", () => {
    expect(zohoDeskOAuth.authorizationParams).toEqual({
      access_type: "offline",
      prompt: "consent",
    });
    expect(zohoDeskOAuth.pkce).toBe("s256");
  });

  it("names the organization the token is bound to", async () => {
    const { fetcher, result } = identify(
      Response.json({ data: [{ id: "3981311", companyName: "Zylker INC.", portalName: "zylker" }] })
    );
    await expect(result).resolves.toEqual({
      name: "Zylker INC.",
      providerAccountId: "3981311",
      metadata: { baseUrl: "https://desk.zoho.eu", organizationId: "3981311" },
      credentials: { baseUrl: "https://desk.zoho.eu" },
    });
    expect(fetcher.mock.calls[0][0]).toBe("https://desk.zoho.eu/api/v1/accessibleOrganizations");
    expect(fetcher.mock.calls[0][1]?.headers).toEqual({ authorization: "Bearer access" });
  });

  it("fails without an organization or without access", async () => {
    await expect(identify(Response.json({ data: [] })).result).rejects.toThrow("no Zoho Desk");
    await expect(
      identify(Response.json({ errorCode: "SCOPE_MISMATCH" }, { status: 403 })).result
    ).rejects.toThrow("HTTP 403");
  });
});
