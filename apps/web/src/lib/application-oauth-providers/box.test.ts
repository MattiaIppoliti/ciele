import { describe, expect, it, vi } from "vitest";
import { boxOAuth } from "./box";

function identify(fetcher: typeof fetch) {
  return boxOAuth.identify({ token: {}, accessToken: "token", settings: {}, fetcher });
}

describe("boxOAuth", () => {
  it("names the authorized Box account", async () => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      Response.json({
        type: "user",
        id: "11446498",
        name: "Aaron Levie",
        login: "ceo@example.com",
      })
    );
    await expect(identify(fetcher)).resolves.toEqual({
      name: "ceo@example.com",
      providerAccountId: "11446498",
      metadata: { login: "ceo@example.com" },
    });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe("https://api.box.com/2.0/users/me?fields=id,name,login");
    expect(init?.headers).toMatchObject({ authorization: "Bearer token" });
  });

  it("refuses a token Box does not accept", async () => {
    await expect(identify(async () => new Response("", { status: 401 }))).rejects.toThrow(
      "HTTP 401"
    );
  });
});
