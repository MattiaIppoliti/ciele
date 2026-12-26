import {
  applicationConnectionOwnerType,
  type ApplicationConnection,
  type ApplicationImport,
  type ApplicationProvider,
  type SelectedApplicationScope,
} from "@agent-hub/core";
import type { ApplicationCredentials } from "../application-connectors";
import type { ApplicationHttpClient, ApplicationHttpResponse } from "../application-provider-http";

/** Fixtures shared by the provider Connector tests. */

export function fakeResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {}
): ApplicationHttpResponse {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: new Headers(headers),
    text,
    bytes: new TextEncoder().encode(text),
  };
}

export interface FakeRequest {
  url: URL;
  method: string;
  headers: Record<string, string>;
  body: string;
}

/** Records every request and answers it with `handler`. */
export function fakeHttpClient(
  handler: (request: FakeRequest) => ApplicationHttpResponse
): { client: ApplicationHttpClient; requests: FakeRequest[] } {
  const requests: FakeRequest[] = [];
  return {
    requests,
    client: async (url, options) => {
      const request: FakeRequest = {
        url: new URL(url),
        method: options.method ?? "GET",
        headers: options.headers ?? {},
        body: options.body ?? "",
      };
      requests.push(request);
      return handler(request);
    },
  };
}

export function fakeConnection(
  provider: ApplicationProvider,
  credentials: Partial<ApplicationCredentials> = {}
): ApplicationConnection {
  const ownerType = applicationConnectionOwnerType(provider);
  return {
    id: `connection-${provider}`,
    organizationId: "org-1",
    ownerType,
    ownerMemberId: ownerType === "member" ? "member-1" : null,
    provider,
    name: provider,
    status: "connected",
    sealedCredentials: `plain:${JSON.stringify({
      accessToken: "token",
      expiresAt: "2999-01-01T00:00:00.000Z",
      ...credentials,
    })}`,
    scopes: [],
    providerAccountId: null,
    metadata: {},
    error: "",
    lastConnectedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

export function fakeImport(
  selectedScopes: SelectedApplicationScope[],
  checkpoint: Record<string, unknown> = {}
): ApplicationImport {
  return {
    id: "import-1",
    organizationId: "org-1",
    connectionId: "connection-1",
    collectionId: "collection-1",
    name: "Import",
    config: { scopeIds: selectedScopes.map((scope) => scope.id), selectedScopes },
    cadence: "daily",
    enabled: true,
    status: "idle",
    checkpoint,
    error: "",
    lastSyncedAt: null,
    nextSyncAt: null,
    reservedBytes: 0,
    assistantIds: ["assistant-1"],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}
