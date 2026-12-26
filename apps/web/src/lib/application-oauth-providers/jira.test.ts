import { describe, expect, it, vi } from "vitest";
import { jiraOAuth } from "./jira";

const site = (name: string, scopes: string[]) => ({
  id: `cloud-${name}`,
  name,
  url: `https://${name}.atlassian.net`,
  scopes,
});

function identify(resources: unknown, status = 200) {
  const fetcher = vi.fn(
    async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(JSON.stringify(resources), { status })
  );
  return {
    fetcher,
    result: jiraOAuth.identify({ token: {}, accessToken: "token", settings: {}, fetcher }),
  };
}

describe("jira OAuth", () => {
  it("asks for read access and a refresh token, with the audience Atlassian requires", () => {
    expect(jiraOAuth.scopes).toEqual(["read:jira-work", "offline_access"]);
    expect(jiraOAuth.authorizationUrl).toBe("https://auth.atlassian.com/authorize");
    expect(jiraOAuth.tokenUrl).toBe("https://auth.atlassian.com/oauth/token");
    expect(jiraOAuth.authorizationParams).toEqual({ audience: "api.atlassian.com", prompt: "consent" });
    expect(jiraOAuth.tokenRequest?.format).toBe("json");
  });

  it("names the connection after the Jira sites the grant covers", async () => {
    const { fetcher, result } = identify([
      site("acme", ["read:jira-work"]),
      site("wiki", ["read:confluence-content.all"]),
      site("beta", ["read:jira-work"]),
    ]);
    await expect(result).resolves.toEqual({
      name: "acme, beta",
      providerAccountId: "acme.atlassian.net, beta.atlassian.net",
      metadata: {
        sites: [
          { cloudId: "cloud-acme", name: "acme", url: "https://acme.atlassian.net" },
          { cloudId: "cloud-beta", name: "beta", url: "https://beta.atlassian.net" },
        ],
      },
    });
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe("https://api.atlassian.com/oauth/token/accessible-resources");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer token");
  });

  it("refuses a grant without a Jira site, and a failed lookup", async () => {
    await expect(identify([site("wiki", ["read:confluence-content.all"])]).result).rejects.toThrow("Jira site");
    await expect(identify({ code: 401 }, 401).result).rejects.toThrow("HTTP 401");
  });
});
