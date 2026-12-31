import {
  isAvailableSsoProvider,
  oidcSsoConfig,
  validateEndpointIdempotency,
} from "@agent-hub/core";
import type {
  AnthropicWifFederatedConfig,
  ApiEndpointSpec,
  ApiIntegration,
  IdempotencyRejection,
  ApiIntegrationAuthType,
  AzureOpenAiFederatedConfig,
  GoogleVertexFederatedConfig,
  OpenAiCompatibleConfig,
  ProviderConnection,
  AvailableSsoProvider,
  SsoConnectionConfig,
} from "@agent-hub/core";
import { sealSecret } from "@agent-hub/core";
import { z } from "zod";
import { OperationError, defineOperation } from "./operation";
import { requireAssistant } from "./assistants";

const TAKES_CREDENTIAL = { withheld: "It takes a credential, which would have to be typed into a chat that keeps it." };

const idSchema = z.string().min(1);
const identityClaimSchema = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9_.:-]{1,64}$/, "That identity claim name isn't valid")
  .optional();

export interface ApiIntegrationView {
  name: string;
  baseUrl: string;
  authType: ApiIntegrationAuthType;
  authHeaderName: string;
  authUsername: string;
  hasCredential: boolean;
  endpoints: ApiEndpointSpec[];
}

/** What leaves the server: the sealed credential only as whether one is set. */
function apiIntegrationView(integration: ApiIntegration): ApiIntegrationView {
  return {
    name: integration.name,
    baseUrl: integration.baseUrl,
    authType: integration.authType,
    authHeaderName: integration.authHeaderName,
    authUsername: integration.authUsername,
    hasCredential: integration.encryptedCredential !== null,
    endpoints: integration.endpoints,
  };
}

const endpointSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1).max(200),
  path: z.string().trim().min(1).max(2_000),
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
  purpose: z.string().trim().min(1).max(5_000),
  params: z.array(z.object({
    name: z.string(),
    description: z.string().optional(),
    type: z.enum(["string", "number", "boolean"]).optional(),
    in: z.enum(["path", "query", "header"]).optional(),
    required: z.boolean().optional(),
    value: z.string().optional(),
  })).optional(),
  responseKeys: z.array(z.string()).optional(),
  // #901. Optional on purpose: an API that accepts no idempotency key still
  // belongs in the catalogue, and refusing those endpoints would be worse
  // than recording the exposure.
  idempotency: z
    .object({
      in: z.enum(["header", "body"]),
      name: z.string().trim().min(1).max(200),
    })
    .optional(),
}) satisfies z.ZodType<ApiEndpointSpec>;

export const apiIntegrationInputSchema = z.object({
  name: z.string().trim().max(200),
  baseUrl: z.string().trim().min(1),
  authType: z.enum(["none", "bearer", "api_key", "basic"]),
  authHeaderName: z.string().trim().max(200).optional(),
  authUsername: z.string().trim().max(500).optional(),
  credential: z.string().optional(),
  endpoints: z.array(endpointSchema).min(1).max(200),
});

export const getApiIntegrationOp = defineOperation({
  name: "apiIntegrations.get",
  capability: "apiIntegrations:view",
  effect: "read",
  agents: "offered",
  input: z.object({ assistantId: idSchema }),
  entities: () => [],
  run: async (ctx, { assistantId }): Promise<ApiIntegrationView | null> => {
    await requireAssistant(ctx, assistantId);
    const integration = await ctx.db.getApiIntegration(assistantId);
    return integration ? apiIntegrationView(integration) : null;
  },
});

/** One sentence per refusal, naming the endpoint the admin has to go and fix. */
const IDEMPOTENCY_REFUSALS: Record<IdempotencyRejection, (where: string) => string> = {
  empty_name: (where) =>
    `Name the header or body field that carries the idempotency key on "${where}", or remove the declaration.`,
  reserved_header: (where) =>
    `"${where}" cannot send its idempotency key in that header: it is one the request already uses for the integration's credential or its framing.`,
  illegal_header_name: (where) =>
    `The idempotency header on "${where}" must be a plain header name, with no spaces, colons or line breaks.`,
  illegal_body_field: (where) =>
    `The idempotency body field on "${where}" must be one top-level JSON key, e.g. request_id.`,
};

export const setApiIntegrationOp = defineOperation({
  name: "apiIntegrations.set",
  capability: "apiIntegrations:edit",
  effect: "write",
  agents: TAKES_CREDENTIAL,
  input: z.object({ assistantId: idSchema, input: apiIntegrationInputSchema }),
  entities: ({ assistantId }) => [{ kind: "assistantEditor" as const, assistantId }],
  run: async (ctx, { assistantId, input }): Promise<ApiIntegrationView> => {
    await requireAssistant(ctx, assistantId);
    let base: URL;
    try {
      base = new URL(input.baseUrl);
    } catch {
      throw new OperationError(
        "invalid_input",
        "Enter a valid base URL, e.g. https://api.example.com"
      );
    }
    if (base.protocol !== "https:") {
      throw new OperationError("invalid_input", "The base URL must use https");
    }
    const endpoints = input.endpoints.filter((endpoint) => endpoint.path.trim());
    if (!endpoints.length) {
      throw new OperationError("invalid_input", "Describe at least one endpoint");
    }
    // The idempotency declaration lands in the same header map as the sealed
    // credential, so it is refused here, in the editor's own round trip,
    // rather than filtered at send time where nobody would see it (#901).
    for (const endpoint of endpoints) {
      if (!endpoint.idempotency) continue;
      const verdict = validateEndpointIdempotency(endpoint.idempotency);
      if (verdict.ok) continue;
      throw new OperationError(
        "invalid_input",
        IDEMPOTENCY_REFUSALS[verdict.reason](endpoint.name || endpoint.path)
      );
    }
    const stored = await ctx.db.setApiIntegration({
      assistantId,
      organizationId: ctx.organizationId,
      name: input.name || base.hostname,
      baseUrl: base.toString().replace(/\/$/, ""),
      authType: input.authType,
      authHeaderName: input.authHeaderName ?? "",
      authUsername: input.authUsername ?? "",
      ...(input.credential === undefined
        ? {}
        : { encryptedCredential: input.credential ? sealSecret(input.credential) : null }),
      endpoints,
    });
    return apiIntegrationView(stored);
  },
});

export const deleteApiIntegrationOp = defineOperation({
  name: "apiIntegrations.delete",
  capability: "apiIntegrations:edit",
  effect: "consequential",
  agents: "offered",
  input: z.object({ assistantId: idSchema }),
  entities: ({ assistantId }) => [{ kind: "assistantEditor" as const, assistantId }],
  run: async (ctx, { assistantId }) => {
    await requireAssistant(ctx, assistantId);
    await ctx.db.deleteApiIntegration(assistantId);
  },
});

export const getSsoConnectionOp = defineOperation({
  name: "sso.connection.get",
  capability: "sso:manage",
  effect: "read",
  agents: "offered",
  input: z.object({}),
  entities: () => [],
  run: async (ctx) => {
    const connection = await ctx.db.getSsoConnection(ctx.organizationId);
    return connection
      ? {
          connected: true as const,
          provider: connection.provider,
          config: connection.config,
          hasClientSecret: connection.hasClientSecret,
          validationStatus: connection.validationStatus,
          validatedAt: connection.validatedAt,
        }
      : { connected: false as const };
  },
});

export const ssoConnectionInputSchema = z.object({
  provider: z.enum(["entra", "okta", "auth0", "google", "clerk", "oidc", "workos"]),
  clientId: z.string().trim().min(1),
  /** Entra only. */
  tenantId: z.string().trim().min(1).optional(),
  /** Okta, Auth0, Clerk and other OpenID Connect providers: domain or issuer URL. */
  issuer: z.string().trim().min(1).max(500).optional(),
  /** Google only: the Workspace domain accounts must belong to. */
  hostedDomain: z.string().trim().min(1).max(253).optional(),
  clientSecret: z.string().trim().min(1),
  identityClaim: identityClaimSchema,
});

function ssoConfig(
  provider: AvailableSsoProvider,
  input: z.infer<typeof ssoConnectionInputSchema>
): SsoConnectionConfig {
  if (provider === "entra") {
    if (!input.tenantId) {
      throw new OperationError("invalid_input", "Enter the Directory (tenant) ID");
    }
    return {
      clientId: input.clientId,
      tenantId: input.tenantId,
      ...(input.identityClaim ? { identityClaim: input.identityClaim } : {}),
    };
  }
  const result = oidcSsoConfig(provider, input);
  if (!result.ok) throw new OperationError("invalid_input", result.error);
  return result.config;
}

export const setSsoConnectionOp = defineOperation({
  name: "sso.connection.set",
  capability: "sso:manage",
  effect: "consequential",
  agents: TAKES_CREDENTIAL,
  input: ssoConnectionInputSchema,
  entities: () => [{ kind: "assistantList" as const }],
  run: async (ctx, input) => {
    if (!isAvailableSsoProvider(input.provider)) {
      throw new OperationError("invalid_input", "This provider isn't available yet");
    }
    await ctx.db.setSsoConnection(ctx.organizationId, {
      provider: input.provider,
      config: ssoConfig(input.provider, input),
      encryptedSecret: sealSecret(input.clientSecret),
    });
    return getSsoConnectionOp.run(ctx, {});
  },
});

export const disconnectSsoConnectionOp = defineOperation({
  name: "sso.connection.disconnect",
  capability: "sso:manage",
  effect: "consequential",
  agents: "offered",
  input: z.object({}),
  entities: () => [{ kind: "assistantList" as const }],
  run: (ctx) => ctx.db.clearSsoConnection(ctx.organizationId),
});

export interface ProviderConnectionView
  extends Omit<ProviderConnection, "encryptedKey"> {
  hasCredential: boolean;
}

function providerView(connection: ProviderConnection): ProviderConnectionView {
  const { encryptedKey, ...safe } = connection;
  return { ...safe, hasCredential: encryptedKey !== null };
}

export const listProviderConnectionsOp = defineOperation({
  name: "providers.list",
  capability: "providers:manage",
  effect: "read",
  agents: "offered",
  input: z.object({}),
  entities: () => [],
  run: async (ctx) =>
    (await ctx.db.listProviderConnections(ctx.organizationId)).map(providerView),
});

export function keyHintOf(secret: string): string {
  return secret.length >= 4 ? `…${secret.slice(-4)}` : "";
}

export const createProviderApiKeyOp = defineOperation({
  name: "providers.createApiKey",
  capability: "providers:manage",
  effect: "consequential",
  agents: TAKES_CREDENTIAL,
  input: z.object({
    // `ai_gateway` is one key for every catalog provider's models through AI
    // Gateway, the Organization's own account.
    provider: z.enum(["anthropic", "openai", "google", "elevenlabs", "ai_gateway"]),
    apiKey: z.string().trim().min(1),
    displayName: z.string().trim().max(200).optional(),
  }),
  entities: () => [{ kind: "aiSettings" as const }],
  run: async (ctx, input): Promise<{ connection?: ProviderConnectionView; error?: string }> => {
    const validation = await ctx.ports?.validateProviderApiKey?.(
      input.provider,
      input.apiKey
    );
    if (!validation) return { error: "Provider validation is not configured" };
    if (!validation.ok) return { error: validation.error };
    try {
      const connection = await ctx.db.createProviderConnection(ctx.organizationId, {
        type: "api_key",
        provider: input.provider,
        displayName: input.displayName ?? "",
        encryptedKey: sealSecret(input.apiKey),
        keyHint: keyHintOf(input.apiKey),
        createdBy: ctx.userId || null,
      });
      return { connection: providerView(connection) };
    } catch (error) {
      // Deploys can precede the additive constraint migration.
      if (
        (input.provider === "elevenlabs" || input.provider === "ai_gateway") &&
        typeof error === "object" && error !== null &&
        "code" in error && error.code === "23514" &&
        "message" in error && typeof error.message === "string" &&
        error.message.includes("provider_connections_provider_check")
      ) {
        const name = input.provider === "elevenlabs" ? "ElevenLabs" : "AI Gateway";
        return { error: `${name} connections are not ready yet. Apply the latest database migration and try again.` };
      }
      throw error;
    }
  },
});

export const openAiCompatibleInputSchema = z.object({
  contextWindow: z.number().int().min(8192).max(10_000_000),
  displayName: z.string().trim().max(200).optional(),
  baseUrl: z.string().trim().min(1),
  apiKey: z.string().trim().optional(),
  chatModel: z.string().trim().min(1),
  embeddingModel: z.string().trim().optional(),
});

export const createOpenAiCompatibleConnectionOp = defineOperation({
  name: "providers.createOpenAiCompatible",
  capability: "providers:manage",
  effect: "consequential",
  agents: TAKES_CREDENTIAL,
  input: openAiCompatibleInputSchema,
  entities: () => [{ kind: "aiSettings" as const }],
  run: async (ctx, input): Promise<{ connection?: ProviderConnectionView; error?: string }> => {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(input.baseUrl);
    } catch {
      return { error: "Base URL must be a valid http(s) URL" };
    }
    if (!["http:", "https:"].includes(parsedUrl.protocol)) {
      return { error: "Base URL must be a valid http(s) URL" };
    }
    // The endpoint is called from our servers, so the host must pass the same
    // egress policy every other tenant-configured request does.
    if (!ctx.ports?.checkOpenAiCompatibleBaseUrl) {
      return { error: "Base URL checks are unavailable, so the connection was not saved." };
    }
    const refusal = await ctx.ports.checkOpenAiCompatibleBaseUrl(input.baseUrl);
    if (refusal) return { error: refusal };
    const config: OpenAiCompatibleConfig = {
      kind: "openai_compatible",
      contextWindow: input.contextWindow,
      baseUrl: input.baseUrl,
      chatModel: input.chatModel,
      ...(input.embeddingModel ? { embeddingModel: input.embeddingModel } : {}),
    };
    const connection = await ctx.db.createProviderConnection(ctx.organizationId, {
      type: "api_key",
      provider: "openai_compatible",
      displayName: input.displayName || "OpenAI-compatible",
      encryptedKey: input.apiKey ? sealSecret(input.apiKey) : null,
      keyHint: input.apiKey ? keyHintOf(input.apiKey) : "",
      createdBy: ctx.userId || null,
      config,
    });
    return { connection: providerView(connection) };
  },
});

export const federatedProviderInputSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("google_vertex"),
    displayName: z.string().trim().max(200).optional(),
    projectId: z.string().trim().min(1),
    location: z.string().trim().min(1),
    workloadIdentityAudience: z.string().trim().min(1),
    serviceAccountEmail: z.string().trim().optional(),
  }),
  z.object({
    kind: z.literal("anthropic_wif"),
    displayName: z.string().trim().max(200).optional(),
    workloadIdentityAudience: z.string().trim().min(1),
    organizationId: z.string().trim().optional(),
    workspaceId: z.string().trim().optional(),
  }),
  z.object({
    kind: z.literal("azure_openai"),
    displayName: z.string().trim().max(200).optional(),
    tenantId: z.string().trim().min(1),
    endpoint: z.string().trim().min(1),
    deployment: z.string().trim().min(1),
    clientId: z.string().trim().optional(),
    audience: z.string().trim().optional(),
  }),
]);

export const createFederatedProviderConnectionOp = defineOperation({
  name: "providers.createFederated",
  capability: "providers:manage",
  effect: "consequential",
  agents: TAKES_CREDENTIAL,
  input: federatedProviderInputSchema,
  entities: () => [{ kind: "aiSettings" as const }],
  run: async (ctx, input): Promise<ProviderConnectionView> => {
    let provider: "google" | "anthropic" | "azure_openai";
    let displayName: string;
    let config:
      | GoogleVertexFederatedConfig
      | AnthropicWifFederatedConfig
      | AzureOpenAiFederatedConfig;
    if (input.kind === "google_vertex") {
      provider = "google";
      displayName = input.displayName || `Google Vertex (${input.projectId}/${input.location})`;
      config = {
        kind: input.kind,
        projectId: input.projectId,
        location: input.location,
        workloadIdentityAudience: input.workloadIdentityAudience,
        ...(input.serviceAccountEmail ? { serviceAccountEmail: input.serviceAccountEmail } : {}),
      };
    } else if (input.kind === "anthropic_wif") {
      provider = "anthropic";
      displayName = input.displayName || "Anthropic WIF";
      config = {
        kind: input.kind,
        workloadIdentityAudience: input.workloadIdentityAudience,
        ...(input.organizationId ? { organizationId: input.organizationId } : {}),
        ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      };
    } else {
      provider = "azure_openai";
      displayName = input.displayName || `Azure OpenAI (${input.deployment})`;
      config = {
        kind: input.kind,
        tenantId: input.tenantId,
        endpoint: input.endpoint,
        deployment: input.deployment,
        ...(input.clientId ? { clientId: input.clientId } : {}),
        ...(input.audience ? { audience: input.audience } : {}),
      };
    }
    return providerView(
      await ctx.db.createProviderConnection(ctx.organizationId, {
        type: "federated",
        provider,
        displayName,
        encryptedKey: null,
        keyHint: "",
        createdBy: ctx.userId || null,
        config,
      })
    );
  },
});

export const deleteProviderConnectionOp = defineOperation({
  name: "providers.delete",
  capability: "providers:manage",
  effect: "consequential",
  agents: "offered",
  input: z.object({ id: idSchema }),
  entities: () => [{ kind: "aiSettings" as const }],
  run: async (ctx, { id }) => {
    const connection = (await ctx.db.listProviderConnections(ctx.organizationId)).find(
      (item) => item.id === id
    );
    if (!connection) throw new OperationError("not_found", "Connection not found");
    await ctx.db.deleteProviderConnection(id);
  },
});

export const setEmbeddingConnectionOp = defineOperation({
  name: "providers.setEmbedding",
  capability: "providers:manage",
  effect: "consequential",
  agents: "offered",
  input: z.object({ connectionId: idSchema.nullable() }),
  entities: () => [{ kind: "aiSettings" as const }],
  run: async (ctx, { connectionId }) => {
    if (connectionId) {
      const owned = (await ctx.db.listProviderConnections(ctx.organizationId)).some(
        (connection) => connection.id === connectionId
      );
      if (!owned) throw new OperationError("not_found", "Connection not found");
    }
    await ctx.db.setEmbeddingConnectionId(ctx.organizationId, connectionId);
    return { connectionId };
  },
});
