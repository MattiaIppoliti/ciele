import { describe, expect, it, vi } from "vitest";
import { connectSapS4Hana } from "./sap-s4hana";

const settings = { baseUrl: "https://my300000-api.s4hana.cloud.sap/", username: " CIELE " };
const answer = (status: number, body: unknown = { value: [] }) =>
  vi.fn<typeof fetch>(async () => Response.json(body, { status }));

describe("connectSapS4Hana", () => {
  it("proves the user can read products and returns a grant that never refreshes", async () => {
    const fetcher = answer(200);
    await expect(
      connectSapS4Hana({ settings, apiKey: " pass:word ", fetcher })
    ).resolves.toEqual({
      credentials: {
        accessToken: "pass:word",
        username: "CIELE",
        password: "pass:word",
        baseUrl: "https://my300000-api.s4hana.cloud.sap",
      },
      name: "my300000-api.s4hana.cloud.sap",
      providerAccountId: "my300000-api.s4hana.cloud.sap",
      scopes: [],
      metadata: {},
    });
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe(
      "https://my300000-api.s4hana.cloud.sap/sap/opu/odata4/sap/api_product/srvd_a2x/sap/product/0003/Product?$select=Product&$top=1"
    );
    expect(init).toMatchObject({
      redirect: "error",
      headers: { authorization: `Basic ${Buffer.from("CIELE:pass:word").toString("base64")}` },
    });
  });

  it.each([
    ["https://my300000.s4hana.cloud.sap/ui#Shell-home", "my300000-api.s4hana.cloud.sap"],
    ["https://my300000.s4hana.ondemand.com", "my300000-api.s4hana.ondemand.com"],
    ["https://my300000-api.s4hana.sapcloud.cn", "my300000-api.s4hana.sapcloud.cn"],
  ])("turns %s into the API host", async (baseUrl, host) => {
    const grant = await connectSapS4Hana({
      settings: { ...settings, baseUrl, connectionName: " ERP " },
      apiKey: "p",
      fetcher: answer(200),
    });
    expect(grant).toMatchObject({ name: "ERP", credentials: { baseUrl: `https://${host}` } });
  });

  it.each([
    [401, /rejected this communication user/],
    [403, /SAP_COM_0009/],
    [404, /HTTP 404/],
    [200, /HTTP 200/],
  ])("explains HTTP %i without the product list", async (status, message) => {
    await expect(
      connectSapS4Hana({ settings, apiKey: "p", fetcher: answer(status, {}) })
    ).rejects.toThrow(message);
  });

  it("sends the password nowhere without an SAP address, a user and a password", async () => {
    const fetcher = answer(200);
    for (const baseUrl of [
      "https://s4hana.cloud.sap.evil.test",
      "http://my300000-api.s4hana.cloud.sap",
      "https://my300000-api.s4hana.cloud.sap:8443",
      "",
    ]) {
      await expect(
        connectSapS4Hana({ settings: { ...settings, baseUrl }, apiKey: "p", fetcher })
      ).rejects.toThrow("Enter your SAP S/4HANA Cloud https:// address");
    }
    await expect(
      connectSapS4Hana({ settings: { ...settings, username: " " }, apiKey: "p", fetcher })
    ).rejects.toThrow("user's name");
    await expect(connectSapS4Hana({ settings, apiKey: " ", fetcher })).rejects.toThrow(
      "user's password"
    );
    expect(fetcher).not.toHaveBeenCalled();
  });
});
