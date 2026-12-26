import { isAssistantLevelCapability } from "@agent-hub/core";
import { OrgPinnedDbError } from "@agent-hub/db";
import { observe, reportError } from "@agent-hub/diagnostics";
import { OperationError, authorizeOperation, type Operation, type OperationContext } from "@ciele/ops";
import {
  resolveApiKeyContext,
  requireApiCapability,
  type ApiKeyContext,
} from "@/lib/api-v1/auth";
import { getApiV1Db } from "@/lib/api-v1/db";
import { apiError } from "@/lib/api-v1/http";
import { webOperationPorts } from "@/lib/op-ports";
import { revalidateEntities } from "@/lib/org-mutation";
import { invalidatePublicationFromRoute } from "@/lib/widget-db";
import { requestDiagnosticContext, responseDiagnosticOutcome } from "@/lib/request-diagnostics";

/**
 * Postgres 22P02 (`invalid_text_representation`) on a uuid, as the Db adapter
 * throws it. Only the uuid case is the caller's: ids are the one input an
 * operation cannot validate first (the demo store's are not UUIDs). The same
 * code on an enum, a number or JSON means the server wrote a bad value, and
 * that stays a failure someone sees.
 */
function isMalformedUuid(error: unknown): boolean {
  const refused = error as { code?: unknown; message?: unknown } | null;
  return refused?.code === "22P02" && typeof refused.message === "string" && /\btype uuid\b/.test(refused.message);
}

/**
 * The /api/v1 twin of `lib/operations.ts` (#620): authenticate the key,
 * check the operation's declared capability, validate, run against the
 * org-pinned Db, then revalidate the declared entities so the admin UI
 * reflects API-made mutations. Routes shape the JSON; this shapes nothing.
 */
export async function runApiOperation<In, Out>(
  request: Request,
  op: Operation<In, Out>,
  rawInput: unknown,
  options: {
    /**
     * A per-key budget for an operation that spends money on every call
     * (`knowledge.search` embeds and reranks, `assistants.ask` runs a turn);
     * build one with `perKeyThrottle`. Runs after the key is known and before
     * anything else, so a refused call costs a map lookup.
     */
    throttle?: (ctx: ApiKeyContext) => Response | null;
  } = {}
): Promise<{ ctx: ApiKeyContext; result: Out } | Response> {
  return observe({
    name: "api.operation",
    context: { ...requestDiagnosticContext(request, "/api/v1", "api"), operation: op.name },
    outcome: (result) => result instanceof Response ? responseDiagnosticOutcome(result) : { status: "succeeded" },
  }, async () => {
    const ctx = await resolveApiKeyContext(request);
    if (ctx instanceof Response) return ctx;
    // Refused before the input is read, as before Roles. An Assistant-level
    // operation waits for its input, because the Role on that Assistant decides.
    const assistantLevel = op.capability !== "member" && isAssistantLevelCapability(op.capability);
    if (!assistantLevel) {
      const denied = requireApiCapability(ctx, op.capability);
      if (denied) return denied;
    }
    const throttled = options.throttle?.(ctx);
    if (throttled) return throttled;

    const parsed = op.input.safeParse(rawInput);
    if (!parsed.success) {
      return apiError(422, "invalid_input", parsed.error.issues[0]?.message ?? "Invalid input");
    }

    const opCtx: OperationContext = {
      surface: request.headers.get("x-ciele-surface") === "mcp" ? "mcp" : "api",
      organizationId: ctx.organizationId,
      userId: ctx.actorUserId,
      role: ctx.role,
      capabilities: ctx.capabilities,
      delegatedCapabilities: ctx.keyCapabilities,
      // A key has no email, so an assignee rule never matches it; its decisions
      // are the admin override's and are attributed to the key.
      actorName: `API key ${ctx.keyId}`,
      // Attribution only (#849): the key's Role is already in `role` above, so
      // nothing downstream may branch on this.
      apiKeyId: ctx.keyId,
      db: ctx.db,
      // Service role pinned to the key's Organization; the Rust service pins it the same way.
      dbScope: "pinned",
      // Ports need more Db surface than the pinned view exposes; the raw
      // service Db is confined to them, never handed to operations directly.
      ports: webOperationPorts(getApiV1Db(), {
        organizationId: ctx.organizationId,
        actorEmail: "an API key",
        invalidatePublication: invalidatePublicationFromRoute,
        // Indexing this call triggers is the key's spend, not the spend of
        // whoever minted it (#849).
        usage: { spenders: { apiKeyId: ctx.keyId }, surface: "api" },
        apiKey: { keyId: ctx.keyId, memberId: ctx.actorUserId },
      }),
    };

    if (assistantLevel) {
      const { allowed, capabilities } = await authorizeOperation(opCtx, op, parsed.data);
      if (!allowed) {
        // Refused by the Organization Role: 403, as for any other operation.
        // Refused only by the Role on this Assistant: 404, the answer a denied
        // Assistant already gives, so a key cannot tell it from one that does
        // not exist.
        return requireApiCapability(ctx, op.capability) ?? apiError(404, "not_found", "Not found");
      }
      opCtx.capabilities = capabilities;
    }

    let result: Out;
    try {
      result = await op.run(opCtx, parsed.data);
    } catch (error) {
      if (error instanceof OperationError) {
        const status =
          error.code === "not_found" ? 404
            : error.code === "conflict" ? 409
              : error.code === "invalid_input" ? 422
                : 400;
        return apiError(status, error.code, error.message);
      }
      if (isMalformedUuid(error)) {
        // A caller's id did not fit a uuid column (an email passed as a Member
        // id). Their mistake, so a reason they can act on and not a 500.
        return apiError(422, "invalid_input", "An id in this request has an invalid format");
      }
      if (error instanceof OrgPinnedDbError) {
        // cross_org should have been caught by the operation's own not_found
        // guard; if the wrapper fires it anyway, disclose nothing.
        if (error.reason === "cross_org") return apiError(404, "not_found", "Not found");
        throw error; // not_exposed = a server bug (missing allow-list entry)
      }
      throw error;
    }

    try {
      revalidateEntities(op.entities(parsed.data, result), ctx.organizationId);
    } catch (error) {
      // Outside a Next request scope (unit tests) revalidatePath throws;
      // UI freshness is best-effort and must never fail an API call.
      reportError("api.revalidation", error, { organizationId: ctx.organizationId, operation: op.name });
    }
    return { ctx, result };
  });
}
