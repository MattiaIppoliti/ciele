import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openSecret } from "@agent-hub/core";
import type { discoverApplicationConnectionScopes } from "@agent-hub/agent";
import { connectSapSuccessFactors } from "./sap-successfactors";

const discover = vi.hoisted(() => vi.fn<typeof discoverApplicationConnectionScopes>());
vi.mock("@agent-hub/agent", () => ({ discoverApplicationConnectionScopes: discover }));

const settings = {
  baseUrl: "https://api55.sapsf.eu/odata/v2",
  companyId: " acmeCo ",
  username: "api_user",
  clientId: "client-key",
};
const scope = {
  id: "job_classifications",
  label: "Job classifications",
  kind: "database" as const,
  parentId: null,
  metadata: {},
};
const refreshedCredentials = { accessToken: "fresh" };

describe("connectSapSuccessFactors", () => {
  afterEach(() => vi.unstubAllEnvs());
  beforeEach(() => {
    vi.stubEnv("APP_ENCRYPTION_KEY", "a".repeat(64));
    discover.mockReset();
    discover.mockResolvedValue({ scopes: [scope], refreshedCredentials });
  });

  it("proves the key through the Connector and stores the credentials it returns", async () => {
    await expect(connectSapSuccessFactors({ settings, apiKey: " key " })).resolves.toEqual({
      credentials: refreshedCredentials,
      name: "acmeCo",
      providerAccountId: "api55.sapsf.eu/acmeCo",
      scopes: [],
      metadata: {},
    });
    const [connection] = discover.mock.calls[0];
    expect(connection.provider).toBe("sap_successfactors");
    expect(JSON.parse(openSecret(connection.sealedCredentials))).toEqual({
      accessToken: "none",
      expiresAt: "1970-01-01T00:00:00.000Z",
      baseUrl: "https://api55.sapsf.eu",
      username: "api_user",
      clientId: "client-key",
      tenantId: "acmeCo",
      refreshToken: "key",
    });
  });

  it("uses the name the admin chose", async () => {
    const grant = await connectSapSuccessFactors({
      settings: { ...settings, connectionName: " HR " },
      apiKey: "key",
    });
    expect(grant.name).toBe("HR");
  });

  it("refuses an API user that can read nothing", async () => {
    discover.mockResolvedValue({ scopes: [], refreshedCredentials });
    await expect(connectSapSuccessFactors({ settings, apiKey: "key" })).rejects.toThrow(
      /cannot read job postings/
    );
  });

  it.each([
    "https://api2.successfactors.eu",
    "https://api10.successfactors.com",
    "https://api17.sapsf.com",
    "https://api15.sapsf.cn",
    "https://api-in10.hr.cloud.sap",
  ])("accepts the documented API server %s", async (baseUrl) => {
    await expect(
      connectSapSuccessFactors({ settings: { ...settings, baseUrl }, apiKey: "key" })
    ).resolves.toBeDefined();
  });

  it("sends nothing without an SAP API server and every field", async () => {
    for (const baseUrl of ["https://sapsf.eu.evil.test", "http://api55.sapsf.eu", ""]) {
      await expect(
        connectSapSuccessFactors({ settings: { ...settings, baseUrl }, apiKey: "key" })
      ).rejects.toThrow("Enter your SAP SuccessFactors API server https:// address");
    }
    for (const missing of ["companyId", "username", "clientId"]) {
      await expect(
        connectSapSuccessFactors({ settings: { ...settings, [missing]: " " }, apiKey: "key" })
      ).rejects.toThrow("Enter the company ID");
    }
    expect(discover).not.toHaveBeenCalled();
  });
});
