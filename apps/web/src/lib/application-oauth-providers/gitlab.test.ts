import { describe, expect, it, vi } from "vitest";
import { gitLabOAuth } from "./gitlab";

function identify(response: Response) {
  const fetcher = vi.fn<typeof fetch>(async () => response);
  return {
    fetcher,
    result: gitLabOAuth.identify({ token: {}, accessToken: "access", settings: {}, fetcher }),
  };
}

describe("gitLabOAuth", () => {
  it("asks gitlab.com for read-only API access with PKCE", () => {
    expect(gitLabOAuth).toMatchObject({
      deploymentClient: "GITLAB",
      pkce: "s256",
      scopes: ["read_api"],
      authorizationUrl: "https://gitlab.com/oauth/authorize",
      tokenUrl: "https://gitlab.com/oauth/token",
    });
  });

  it("names the authorized account without keeping its profile", async () => {
    const { fetcher, result } = identify(
      Response.json({ id: 1, username: "john_smith", email: "john@example.com", name: "John Smith" })
    );
    await expect(result).resolves.toEqual({
      name: "GitLab · john_smith",
      providerAccountId: "1",
      metadata: {},
    });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe("https://gitlab.com/api/v4/user");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer access");
  });

  it("fails when the token cannot read the account", async () => {
    await expect(
      identify(Response.json({ message: "403 Forbidden" }, { status: 403 })).result
    ).rejects.toThrow("HTTP 403");
  });
});
