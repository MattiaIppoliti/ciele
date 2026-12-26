import { describe, expect, it, vi } from "vitest";
import { gitHubOAuth } from "./github";

const identify = (response: Response) => {
  const fetcher = vi.fn<typeof fetch>(async () => response);
  return {
    fetcher,
    result: gitHubOAuth.identify({ token: {}, accessToken: "ghu_1", settings: {}, fetcher }),
  };
};

describe("gitHubOAuth", () => {
  it("names the account that authorized the app", async () => {
    const { fetcher, result } = identify(Response.json({ login: "octocat", id: 1, name: null }));
    await expect(result).resolves.toEqual({
      name: "octocat",
      providerAccountId: "1",
      metadata: { login: "octocat" },
    });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe("https://api.github.com/user");
    expect(init?.headers).toMatchObject({ authorization: "Bearer ghu_1", "user-agent": "Ciele" });
  });

  it("refuses a token GitHub does not accept", async () => {
    const refused = Response.json({ message: "Bad credentials" }, { status: 401 });
    await expect(identify(refused).result).rejects.toThrow("HTTP 401");
  });

  it("asks for an expiring token with PKCE and no permission scope", () => {
    expect(gitHubOAuth).toMatchObject({
      deploymentClient: "GITHUB",
      pkce: "s256",
      scopes: ["offline_access"],
      authorizationUrl: "https://github.com/login/oauth/authorize",
      tokenUrl: "https://github.com/login/oauth/access_token",
      tokenRequest: { headers: { accept: "application/json" } },
    });
  });
});
