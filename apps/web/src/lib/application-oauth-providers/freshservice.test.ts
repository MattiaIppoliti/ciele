import { describe, expect, it, vi } from "vitest";
import { connectFreshservice } from "./freshservice";

const settings = { baseUrl: "https://acme.freshservice.com/a/solutions" };
const answer = (status: number, body: unknown = { categories: [] }) =>
  vi.fn<typeof fetch>(async () => Response.json(body, { status }));

describe("connectFreshservice", () => {
  it("proves the key can read solutions and returns a grant that never refreshes", async () => {
    const fetcher = answer(200);
    await expect(
      connectFreshservice({ settings, apiKey: " key ", fetcher })
    ).resolves.toEqual({
      credentials: { accessToken: "key", baseUrl: "https://acme.freshservice.com" },
      name: "acme.freshservice.com",
      providerAccountId: "acme.freshservice.com",
      scopes: [],
      metadata: {},
    });
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe("https://acme.freshservice.com/api/v2/solutions/categories");
    expect(init).toMatchObject({
      redirect: "error",
      headers: { authorization: `Basic ${Buffer.from("key:X").toString("base64")}` },
    });
  });

  it("uses the name the admin chose", async () => {
    const grant = await connectFreshservice({
      settings: { ...settings, connectionName: " IT desk " },
      apiKey: "key",
      fetcher: answer(200),
    });
    expect(grant.name).toBe("IT desk");
  });

  it.each([
    [401, /rejected this API key/],
    [403, /permission to view solutions/],
    [404, /HTTP 404/],
  ])("explains HTTP %i", async (status, message) => {
    await expect(
      connectFreshservice({ settings, apiKey: "key", fetcher: answer(status, {}) })
    ).rejects.toThrow(message);
  });

  it("refuses a 200 that is not the solutions API", async () => {
    await expect(
      connectFreshservice({ settings, apiKey: "key", fetcher: answer(200, {}) })
    ).rejects.toThrow(/HTTP 200/);
  });

  it("sends the key nowhere without a Freshservice site and a key", async () => {
    const fetcher = answer(200);
    for (const baseUrl of ["https://freshservice.com.evil.test", "http://acme.freshservice.com", ""]) {
      await expect(
        connectFreshservice({ settings: { baseUrl }, apiKey: "key", fetcher })
      ).rejects.toThrow("Enter your Freshservice https:// address");
    }
    await expect(connectFreshservice({ settings, apiKey: " ", fetcher })).rejects.toThrow(
      "Enter your Freshservice API key"
    );
    expect(fetcher).not.toHaveBeenCalled();
  });
});
