import { trustedApplicationSite, type ApplicationKeyConnect } from "./types";

/** International, its former address, and the system operated in China. */
const HOST_SUFFIXES = ["s4hana.cloud.sap", "s4hana.ondemand.com", "s4hana.sapcloud.cn"];

/** The user of a communication arrangement signs in with a password, so there is no redirect. */
export const connectSapS4Hana: ApplicationKeyConnect = async (input) => {
  const site = new URL(
    trustedApplicationSite(input.settings.baseUrl, HOST_SUFFIXES, "SAP S/4HANA Cloud")
  );
  // Integrations are answered on the "-api" host only; people know the other one.
  const [system, ...domain] = site.hostname.split(".");
  const hostname = [system.endsWith("-api") ? system : `${system}-api`, ...domain].join(".");
  const baseUrl = `https://${hostname}`;
  const username = input.settings.username?.trim();
  if (!username) throw new Error("Enter the communication user's name");
  const password = input.apiKey.trim();
  if (!password) throw new Error("Enter the communication user's password");
  const response = await (input.fetcher ?? fetch)(
    `${baseUrl}/sap/opu/odata4/sap/api_product/srvd_a2x/sap/product/0003/Product?$select=Product&$top=1`,
    {
      cache: "no-store",
      redirect: "error",
      headers: {
        accept: "application/json",
        authorization: `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`,
      },
    }
  );
  if (response.status === 401) {
    throw new Error("SAP rejected this communication user. Check the user name and password.");
  }
  if (response.status === 403) {
    throw new Error(
      "This communication user cannot read products. Add it to a communication arrangement for scenario SAP_COM_0009."
    );
  }
  const body = (await response.json().catch(() => null)) as { value?: unknown } | null;
  if (!response.ok || !Array.isArray(body?.value)) {
    throw new Error(`SAP could not be reached at this address (HTTP ${response.status})`);
  }
  return {
    credentials: { accessToken: password, username, password, baseUrl },
    name: input.settings.connectionName?.trim() || hostname,
    providerAccountId: hostname,
    scopes: [],
    metadata: {},
  };
};
