import { describe, expect, it, vi } from "vitest";
import { confluenceOAuth } from "./confluence";

const site = (name: string, scopes: string[]) => ({
  id: `cloud-${name}`,
  name,
  url: `https://${name}.atlassian.net`,
  scopes,
  avatarUrl: "https://site-admin-avatar-cdn.prod.public.atl-paas.net/avatars/240/flag.png",
});

function identify(resources: unknown, status = 200) {
  const fetcher = vi.fn<typeof fetch>(async () => Response.json(resources, { status }));
  return {
    fetcher,
    result: confluenceOAuth.identify({ token: {}, accessToken: "token", settings: {}, fetcher }),
  };
}

describe("confluenceOAuth", () => {
  it("names the Confluence sites of the grant, leaving Jira ones out", async () => {
    const { result, fetcher } = identify([
      site("acme", ["read:space:confluence", "read:page:confluence"]),
      site("acme", ["read:jira-work"]),
      site("beta", ["read:space:confluence"]),
    ]);
    await expect(result).resolves.toEqual({
      name: "acme, beta",
      providerAccountId: "acme.atlassian.net, beta.atlassian.net",
      metadata: { cloudIds: ["cloud-acme", "cloud-beta"] },
    });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe("https://api.atlassian.com/oauth/token/accessible-resources");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer token");
  });

  it("refuses a grant without a Confluence site", async () => {
    await expect(identify([site("acme", ["read:jira-work"])]).result).rejects.toThrow(
      "no Confluence site"
    );
    await expect(identify({ code: 401 }, 401).result).rejects.toThrow("HTTP 401");
  });

  it("asks for a refresh token and the documented audience", () => {
    expect(confluenceOAuth.scopes).toContain("offline_access");
    expect(confluenceOAuth.authorizationParams).toEqual({
      audience: "api.atlassian.com",
      prompt: "consent",
    });
  });
});
