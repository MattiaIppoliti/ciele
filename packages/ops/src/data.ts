import { z } from "zod";
import type { Memory } from "@agent-hub/core";
import { OperationError, defineOperation, type OperationContext } from "./operation";

const idSchema = z.object({ id: z.string().min(1) });

const IDENTITY_CLAIM_PATTERN = /^[a-zA-Z0-9_.:-]{1,64}$/;

export const getSsoIdentityOp = defineOperation({
  name: "sso.identity.get",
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
          identityClaim: connection.config.identityClaim ?? null,
          validationStatus: connection.validationStatus,
        }
      : { connected: false as const };
  },
});

export const setSsoIdentityOp = defineOperation({
  name: "sso.identity.set",
  capability: "sso:manage",
  effect: "consequential",
  agents: "offered",
  input: z.object({ identityClaim: z.string().nullable() }),
  entities: () => [{ kind: "aiSettings" as const }],
  run: async (ctx, { identityClaim }) => {
    const connection = await ctx.db.getSsoConnection(ctx.organizationId);
    if (!connection) throw new OperationError("not_found", "SSO connection not found");
    const claim = identityClaim?.trim() || null;
    if (claim && !IDENTITY_CLAIM_PATTERN.test(claim)) {
      throw new OperationError("invalid_input", "Identity claim name is invalid");
    }
    const { identityClaim: _identityClaim, ...baseConfig } = connection.config;
    await ctx.db.setSsoConnection(ctx.organizationId, {
      provider: connection.provider,
      config: claim ? { ...baseConfig, identityClaim: claim } : baseConfig,
      // encryptedSecret omitted: the stored secret is kept as it is.
    });
    return { identityClaim: claim };
  },
});

export const validateSsoIdentityOp = defineOperation({
  name: "sso.identity.validate",
  capability: "sso:manage",
  effect: "write",
  agents: "offered",
  input: z.object({}),
  entities: () => [{ kind: "aiSettings" as const }],
  run: async (ctx) => {
    const connection = await ctx.db.getSsoConnection(ctx.organizationId);
    if (!connection) throw new OperationError("not_found", "SSO connection not found");
    if (!ctx.ports?.validateSsoConnection) {
      throw new OperationError("invalid_input", "SSO validation is unavailable");
    }
    const result = await ctx.ports.validateSsoConnection(connection);
    await ctx.db.setSsoConnectionValidation(
      ctx.organizationId,
      result.ok ? "valid" : "invalid"
    );
    return result;
  },
});

export const getMemorySettingsOp = defineOperation({
  name: "memories.settings.get", capability: "memories:view", effect: "read", agents: "offered", input: z.object({}), entities: () => [],
  run: async (ctx) => ({ enabled: await ctx.db.getMemoryEnabled(ctx.organizationId) }),
});
export const setMemorySettingsOp = defineOperation({
  name: "memories.settings.set", capability: "memories:settings", effect: "write", agents: "offered", input: z.object({ enabled: z.boolean() }),
  entities: () => [{ kind: "aiSettings" as const }],
  run: async (ctx, { enabled }) => { await ctx.db.setMemoryEnabled(ctx.organizationId, enabled); return { enabled }; },
});
/**
 * A page's cursor is `[lastMemoryAt, subjectId]` as JSON, as the Db writes it.
 * Anything else is refused here as invalid input: the Db throws on it, and a
 * throw from the Db is a 500 to an API caller who only mistyped a cursor.
 */
const memorySubjectCursor = z.string().min(1).refine((cursor) => {
  try {
    const decoded: unknown = JSON.parse(cursor);
    return Array.isArray(decoded) && typeof decoded[0] === "string" && typeof decoded[1] === "string";
  } catch {
    return false;
  }
}, "Invalid cursor");
export const listMemorySubjectsPageOp = defineOperation({
  name: "memories.subjects.listPage", capability: "memories:view", effect: "read", agents: "offered",
  input: z.object({
    limit: z.number().int().min(1).max(100),
    cursor: memorySubjectCursor.nullable().optional(),
  }),
  entities: () => [],
  run: (ctx, input) => ctx.db.listMemorySubjectsPage(ctx.organizationId, input),
});
export const listSubjectMemoriesOp = defineOperation({
  name: "memories.subject.list", capability: "memories:view", effect: "read", agents: "offered", input: z.object({ subjectId: z.string().min(1) }), entities: () => [],
  run: (ctx, { subjectId }) =>
    ctx.db.listMemories({ organizationId: ctx.organizationId, subjectId }),
});
async function requireMemory(ctx: OperationContext, id: string): Promise<Memory> {
  const memory = await ctx.db.getMemory(id);
  if (memory?.organizationId === ctx.organizationId) return memory;
  throw new OperationError("not_found", "Memory not found");
}
export const deleteMemoryOp = defineOperation({
  name: "memories.delete", capability: "memories:edit", effect: "consequential", agents: "offered", input: idSchema, entities: () => [{ kind: "aiSettings" as const }],
  run: async (ctx, { id }) => { await requireMemory(ctx, id); await ctx.db.deleteMemory(id); },
});
export const wipeSubjectMemoriesOp = defineOperation({
  name: "memories.subject.wipe", capability: "memories:edit", effect: "consequential", agents: "offered", input: z.object({ subjectId: z.string().min(1) }), entities: () => [{ kind: "aiSettings" as const }],
  run: async (ctx, { subjectId }) =>
    ctx.db.deleteSubjectMemories({ organizationId: ctx.organizationId, subjectId }),
});
