import { describe, expect, it, vi } from "vitest";
import { connectFreshdesk } from "./freshdesk";

const settings = { baseUrl: "https://acme.freshdesk.com/a/solutions" };
const answer = (status: number, body: unknown = []) =>
  vi.fn<typeof fetch>(async () => Response.json(body, { status }));

describe("connectFreshdesk", () => {
  it("proves the key can read solutions and returns a grant that never refreshes", async () => {
    const fetcher = answer(200);
    await expect(
      connectFreshdesk({ settings, apiKey: " key ", fetcher })
    ).resolves.toEqual({
      credentials: { accessToken: "key", baseUrl: "https://acme.freshdesk.com" },
      name: "acme.freshdesk.com",
      providerAccountId: "acme.freshdesk.com",
      scopes: [],
      metadata: {},
    });
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe("https://acme.freshdesk.com/api/v2/solutions/categories");
    expect(init).toMatchObject({
      redirect: "error",
      headers: { authorization: `Basic ${Buffer.from("key:X").toString("base64")}` },
    });
  });

  it("uses the name the admin chose", async () => {
    const grant = await connectFreshdesk({
      settings: { ...settings, connectionName: " Support " },
      apiKey: "key",
      fetcher: answer(200),
    });
    expect(grant.name).toBe("Support");
  });

  it.each([
    [401, /rejected this API key/],
    [403, /permission to view solutions/],
    [404, /HTTP 404/],
  ])("explains HTTP %i", async (status, message) => {
    await expect(
      connectFreshdesk({ settings, apiKey: "key", fetcher: answer(status, {}) })
    ).rejects.toThrow(message);
  });

  it("refuses a 200 that is not the solutions API", async () => {
    await expect(
      connectFreshdesk({ settings, apiKey: "key", fetcher: answer(200, {}) })
    ).rejects.toThrow(/HTTP 200/);
  });

  it("sends the key nowhere without a Freshdesk site and a key", async () => {
    const fetcher = answer(200);
    for (const baseUrl of ["https://freshdesk.com.evil.test", "http://acme.freshdesk.com", ""]) {
      await expect(
        connectFreshdesk({ settings: { baseUrl }, apiKey: "key", fetcher })
      ).rejects.toThrow("Enter your Freshdesk https:// address");
    }
    await expect(connectFreshdesk({ settings, apiKey: " ", fetcher })).rejects.toThrow(
      "Enter your Freshdesk API key"
    );
    expect(fetcher).not.toHaveBeenCalled();
  });
});
