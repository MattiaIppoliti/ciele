import { discoverApplicationConnectionScopes } from "@agent-hub/agent";
import { applicationConnectionOwnerType, sealSecret } from "@agent-hub/core";
import { trustedApplicationSite, type ApplicationKeyConnect } from "./types";

/** The domains of SAP's "List of SAP SuccessFactors API Servers". */
const API_SERVER_DOMAINS = [
  "sapsf.com",
  "sapsf.eu",
  "sapsf.cn",
  "successfactors.com",
  "successfactors.eu",
  "hr.cloud.sap",
];

/**
 * SAP SuccessFactors signs in with a SAML assertion signed by the OAuth
 * client's private key, so connecting has no redirect. The Connector owns that
 * signature; running its own discovery proves the key and the API user's
 * permissions, and returns the credentials with their first token.
 */
export const connectSapSuccessFactors: ApplicationKeyConnect = async ({ settings, apiKey }) => {
  const baseUrl = trustedApplicationSite(
    settings.baseUrl,
    API_SERVER_DOMAINS,
    "SAP SuccessFactors API server"
  );
  const companyId = settings.companyId?.trim();
  const username = settings.username?.trim();
  const clientId = settings.clientId?.trim();
  const privateKey = apiKey.trim();
  if (!companyId || !username || !clientId || !privateKey) {
    throw new Error("Enter the company ID, API user, OAuth client API key and private key");
  }
  const provider = "sap_successfactors";
  const now = new Date().toISOString();
  const { scopes, refreshedCredentials } = await discoverApplicationConnectionScopes({
    id: "",
    organizationId: "",
    ownerType: applicationConnectionOwnerType(provider),
    ownerMemberId: null,
    provider,
    name: companyId,
    status: "connected",
    sealedCredentials: sealSecret(
      JSON.stringify({
        // Already expired, so the Connector signs in before it reads.
        accessToken: "none",
        expiresAt: new Date(0).toISOString(),
        baseUrl,
        username,
        clientId,
        tenantId: companyId,
        refreshToken: privateKey,
      })
    ),
    scopes: [],
    providerAccountId: null,
    metadata: {},
    error: "",
    lastConnectedAt: null,
    createdAt: now,
    updatedAt: now,
  });
  if (!refreshedCredentials) throw new Error("SAP SuccessFactors returned no access token");
  if (scopes.length === 0) {
    throw new Error(
      "This API user cannot read job postings, job classifications or competencies in SAP SuccessFactors"
    );
  }
  return {
    credentials: refreshedCredentials,
    name: settings.connectionName?.trim() || companyId,
    providerAccountId: `${new URL(baseUrl).hostname}/${companyId}`,
    scopes: [],
    metadata: {},
  };
};
