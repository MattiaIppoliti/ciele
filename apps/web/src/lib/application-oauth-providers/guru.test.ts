import { describe, expect, it, vi } from "vitest";
import { connectGuru } from "./guru";

const COLLECTION = "796ea6f8-6132-4202-a1db-64635f1cf2e7";
const TEAM = [
  { status: "ACTIVE", id: "team-1", dateCreated: "2025-01-01T00:00:00.000+0000", name: "My Guru Team" },
];
const answer = (status: number, body: unknown = TEAM) =>
  vi.fn<typeof fetch>(async () => Response.json(body, { status }));

describe("connectGuru", () => {
  it("proves a user token and returns a grant that never refreshes", async () => {
    const fetcher = answer(200);
    await expect(
      connectGuru({ settings: { username: " reader@acme.test " }, apiKey: " token ", fetcher })
    ).resolves.toEqual({
      credentials: { accessToken: "token", username: "reader@acme.test" },
      name: "My Guru Team",
      providerAccountId: "team-1",
      scopes: [],
      metadata: { tokenType: "user" },
    });
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe("https://api.getguru.com/api/v1/teams");
    expect(init).toMatchObject({
      redirect: "error",
      headers: {
        authorization: `Basic ${Buffer.from("reader@acme.test:token").toString("base64")}`,
      },
    });
  });

  it("takes a read-only collection token through the same two fields", async () => {
    const grant = await connectGuru({
      settings: { username: COLLECTION, connectionName: " HR cards " },
      apiKey: "token",
      fetcher: answer(200),
    });
    expect(grant).toMatchObject({
      name: "HR cards",
      providerAccountId: `team-1:${COLLECTION}`,
      metadata: { tokenType: "collection" },
    });
  });

  it.each([
    [401, TEAM, /rejected these credentials/],
    [500, TEAM, /HTTP 500/],
    [200, {}, /HTTP 200/],
  ])("explains HTTP %i", async (status, body, message) => {
    await expect(
      connectGuru({
        settings: { username: "reader@acme.test" },
        apiKey: "token",
        fetcher: answer(status, body),
      })
    ).rejects.toThrow(message);
  });

  it("sends nothing without a usable username and a token", async () => {
    const fetcher = answer(200);
    for (const username of [undefined, " ", "reader", "reader@acme.test:x"]) {
      await expect(
        connectGuru({ settings: { username }, apiKey: "token", fetcher })
      ).rejects.toThrow("Enter your Guru account email, or a collection ID");
    }
    await expect(
      connectGuru({ settings: { username: "reader@acme.test" }, apiKey: " ", fetcher })
    ).rejects.toThrow("Enter your Guru API token");
    expect(fetcher).not.toHaveBeenCalled();
  });
});
