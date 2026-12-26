import { describe, expect, it, vi } from "vitest";
import { dynamics365OAuth } from "./dynamics365";

const settings = { baseUrl: "https://contoso.crm4.dynamics.com/main.aspx?appid=1" };

function identify(fetcher: typeof fetch) {
  return dynamics365OAuth.identify({ token: {}, accessToken: "token", settings, fetcher });
}

describe("dynamics365OAuth", () => {
  it("asks for the environment's own delegated scope", () => {
    expect(dynamics365OAuth.scopes).toEqual(["offline_access"]);
    expect(dynamics365OAuth.siteScopes?.(settings)).toEqual([
      "https://contoso.crm4.dynamics.com/user_impersonation",
    ]);
  });

  it.each([
    undefined,
    "http://contoso.crm.dynamics.com",
    "https://crm.dynamics.com",
    "https://contoso.operations.dynamics.com",
    "https://contoso.api.crm.dynamics.com",
    "https://contoso.crm.dynamics.com.evil.test",
    "https://contoso.crm.dynamics.com:8443",
    // These clouds sign in at another authority.
    "https://contoso.crm.microsoftdynamics.us",
    "https://contoso.crm.dynamics.cn",
  ])("refuses %s", (baseUrl) => {
    expect(() => dynamics365OAuth.siteScopes?.({ baseUrl })).toThrow(
      "Enter your Dynamics 365 https:// address"
    );
  });

  it("names the environment after proving the account reads articles", async () => {
    const fetcher = vi.fn<typeof fetch>(async (url) =>
      Response.json(
        String(url).endsWith("/WhoAmI")
          ? { BusinessUnitId: "bu", UserId: "user", OrganizationId: "org-guid" }
          : { value: [] }
      )
    );
    await expect(identify(fetcher)).resolves.toEqual({
      name: "contoso.crm4.dynamics.com",
      providerAccountId: "org-guid",
      metadata: { baseUrl: "https://contoso.crm4.dynamics.com" },
      credentials: {
        tenantId: "organizations",
        baseUrl: "https://contoso.crm4.dynamics.com",
      },
    });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      "https://contoso.crm4.dynamics.com/api/data/v9.2/WhoAmI",
      "https://contoso.crm4.dynamics.com/api/data/v9.2/knowledgearticles?$select=knowledgearticleid&$top=1",
    ]);
    expect(fetcher.mock.calls[0][1]?.headers).toMatchObject({ authorization: "Bearer token" });
  });

  it("refuses an account that cannot read articles", async () => {
    const fetcher = vi.fn<typeof fetch>(async (url) =>
      String(url).endsWith("/WhoAmI")
        ? Response.json({ OrganizationId: "org-guid" })
        : Response.json({ error: { code: "0x80040220" } }, { status: 403 })
    );
    await expect(identify(fetcher)).rejects.toThrow("HTTP 403");
  });
});
