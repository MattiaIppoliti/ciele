import { describe, expect, it, vi } from "vitest";
import { sharePointOAuth } from "./sharepoint";

const identify = (response: Response) => {
  const fetcher = vi.fn<typeof fetch>(async () => response);
  return {
    fetcher,
    result: sharePointOAuth.identify({ token: {}, accessToken: "token", settings: {}, fetcher }),
  };
};

describe("SharePoint OAuth", () => {
  it("asks for read-only delegated access on the deployment's Entra app", () => {
    expect(sharePointOAuth).toMatchObject({
      deploymentClient: "MICROSOFT",
      pkce: "s256",
      scopes: ["offline_access", "Sites.Read.All", "User.Read"],
      authorizationUrl: "https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize",
      tokenUrl: "https://login.microsoftonline.com/organizations/oauth2/v2.0/token",
    });
  });

  it("names the connection after the authorized account", async () => {
    const { fetcher, result } = identify(
      Response.json({
        id: "48d31887-5fad-4d73-a9f5-3c356e68a038",
        displayName: "Megan Bowen",
        userPrincipalName: "MeganB@contoso.com",
      })
    );
    expect(await result).toEqual({
      name: "SharePoint (MeganB@contoso.com)",
      providerAccountId: "48d31887-5fad-4d73-a9f5-3c356e68a038",
      metadata: { principal: "MeganB@contoso.com" },
      credentials: { tenantId: "organizations" },
    });
    expect(fetcher).toHaveBeenCalledWith(
      "https://graph.microsoft.com/v1.0/me?$select=id,displayName,userPrincipalName",
      expect.objectContaining({ headers: { authorization: "Bearer token" }, redirect: "error" })
    );
  });

  it("fails when Graph refuses the token", async () => {
    const { result } = identify(Response.json({ error: { code: "Forbidden" } }, { status: 403 }));
    await expect(result).rejects.toThrow("HTTP 403");
  });
});
