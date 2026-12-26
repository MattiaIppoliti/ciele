import { describe, expect, it, vi } from "vitest";
import { connectTopdesk } from "./topdesk";

const settings = { baseUrl: "https://acme.topdesk.net/tas/secure", username: " api-user " };
const answer = (status: number, body: unknown = { item: [{ id: "a", number: "KI 0001" }] }) =>
  vi.fn<typeof fetch>(async () =>
    status === 204 ? new Response(null, { status }) : Response.json(body, { status })
  );

describe("connectTopdesk", () => {
  it("proves the operator can read knowledge items and returns a grant that never refreshes", async () => {
    const fetcher = answer(206);
    await expect(connectTopdesk({ settings, apiKey: " pass ", fetcher })).resolves.toEqual({
      credentials: {
        accessToken: "pass",
        username: "api-user",
        baseUrl: "https://acme.topdesk.net",
      },
      name: "acme.topdesk.net",
      providerAccountId: "acme.topdesk.net",
      scopes: [],
      metadata: {},
    });
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe(
      "https://acme.topdesk.net/services/knowledge-base-v1/knowledgeItems?page_size=1"
    );
    expect(init).toMatchObject({
      redirect: "error",
      headers: { authorization: `Basic ${Buffer.from("api-user:pass").toString("base64")}` },
    });
  });

  it("accepts an empty knowledge base and the name the admin chose", async () => {
    const grant = await connectTopdesk({
      settings: { ...settings, connectionName: " IT desk " },
      apiKey: "pass",
      fetcher: answer(204),
    });
    expect(grant.name).toBe("IT desk");
  });

  it.each([
    [401, {}, /application password from My Settings/],
    [403, {}, /permission to read the knowledge base/],
    [403, { detail: "Feature flag not active" }, /Knowledge Base API is not active/],
    [404, {}, /HTTP 404/],
    [200, {}, /HTTP 200/],
  ])("explains HTTP %i %j", async (status, body, message) => {
    await expect(
      connectTopdesk({ settings, apiKey: "pass", fetcher: answer(status, body) })
    ).rejects.toThrow(message);
  });

  it("sends the password nowhere without a TOPdesk site, a login name and a password", async () => {
    const fetcher = answer(200);
    for (const baseUrl of ["https://topdesk.net.evil.test", "http://acme.topdesk.net", ""]) {
      await expect(
        connectTopdesk({ settings: { ...settings, baseUrl }, apiKey: "pass", fetcher })
      ).rejects.toThrow("Enter your TOPdesk https:// address");
    }
    await expect(
      connectTopdesk({ settings: { ...settings, username: " " }, apiKey: "pass", fetcher })
    ).rejects.toThrow("operator login name");
    await expect(connectTopdesk({ settings, apiKey: " ", fetcher })).rejects.toThrow(
      "application password"
    );
    expect(fetcher).not.toHaveBeenCalled();
  });
});
