import { notFound } from "next/navigation";
import { OperationError, operationAssistantId, type Operation, type OperationContext } from "@ciele/ops";
import { isAssistantLevelCapability } from "@agent-hub/core";
import { withDiagnosticContext } from "@agent-hub/diagnostics";
import { carryActionMessage } from "@/lib/action-error";
import { profileName } from "@/lib/auth";
import { requireMember } from "@/lib/authz";
import { refuseInPublicDemo } from "@/lib/demo/refusal";
import { webOperationPorts } from "@/lib/op-ports";
import { revalidateEntities } from "@/lib/org-mutation";
import { sourceAssistantIds } from "@/lib/source-links";

/**
 * The web surface's adapter over the operations layer (#620): resolve the
 * signed-in Member with the operation's declared capability, validate,
 * run against the session's RLS-scoped Db, then revalidate the declared
 * entities. Server actions delegate here; the /api/v1 twin lives in
 * `api-v1/run.ts`: same operation, different context resolution.
 */
export async function runOperation<In, Out>(
  op: Operation<In, Out>,
  rawInput: In,
  options: { signal?: AbortSignal } = {}
): Promise<Out> {
  if (op.effect !== "read") refuseInPublicDemo();
  // An Organization-level operation is refused before its input is read. An
  // Assistant-level one needs its input first: the Member's Role on that
  // Assistant decides, and the input is what names the Assistant.
  const assistantLevel = op.capability !== "member" && isAssistantLevelCapability(op.capability);
  const early = assistantLevel ? null : await requireMember(op.capability);
  const input = parseInput(op, rawInput);
  const { db, session, capabilities } = early ?? await requireMember(op.capability, {
    assistantId: (db) =>
      operationAssistantId({ organizationId: "", userId: "", role: "viewer", db, ports: { sourceAssistantIds } } as OperationContext, op, input),
  });
  const ctx: OperationContext = {
    organizationId: session.organization.id,
    userId: session.userId,
    role: session.role ?? "viewer",
    capabilities,
    signal: options.signal,
    actorEmail: session.email,
    actorName: profileName(session.profile) ?? null,
    db,
    // The Member's own RLS session, which the Rust service rebuilds for a forwarded operation.
    dbScope: "session",
    ports: webOperationPorts(db, {
      organizationId: session.organization.id,
      memberId: session.userId,
    }),
  };
  return withDiagnosticContext({ surface: "console" }, async () => {
    const result = await op.run(ctx, input).catch((error: unknown) => {
      // An operation's refusal is written for the Member ("A Role called Admin
      // already exists"); a production build would otherwise redact it.
      throw error instanceof OperationError ? carryActionMessage(error) : error;
    });
    revalidateEntities(op.entities(input, result), session.organization.id);
    return result;
  });
}

/** Stands in for the text Zod would write itself, so it can be told apart. */
const UNWRITTEN = "\0unwritten";

/**
 * The operation's own words for a refused input, or null when it has none.
 *
 * Zod asks the schema for a message before it asks the parse, so parsing again
 * with a stand-in leaves the sentences the schema was written with and marks
 * every other issue. Those others can name fields and accepted values, which
 * the Member cannot act on. An issue forwarded from a nested parse carries
 * Zod's text as if it were written, and says so in its `params`.
 */
function writtenIssueMessage(op: Pick<Operation<never, unknown>, "input">, rawInput: unknown): string | null {
  const { error } = op.input.safeParse(rawInput, { error: () => UNWRITTEN });
  const written = error?.issues.find(
    (issue) => issue.message !== UNWRITTEN && !(issue.code === "custom" && issue.params?.forwarded),
  );
  return written?.message || null;
}

/** Validates the input; a refusal the schema has words for reaches the Member in them. */
function parseInput<In>(op: Pick<Operation<In, unknown>, "input">, rawInput: In): In {
  const parsed = op.input.safeParse(rawInput);
  if (parsed.success) return parsed.data;
  const words = writtenIssueMessage(op as Pick<Operation<never, unknown>, "input">, rawInput);
  // Still the ZodError itself: several actions read its issues.
  throw words ? carryActionMessage(parsed.error, words) : parsed.error;
}

/**
 * `runOperation` for a page render: an operation's `not_found` becomes the
 * route's 404. A row in another Organization and a row that never existed
 * answer the same way, so the console does not confirm that someone else's
 * row exists. Anything else is a real failure and keeps being one.
 */
export async function runPageOperation<In, Out>(
  op: Operation<In, Out>,
  rawInput: In
): Promise<Out> {
  try {
    return await runOperation(op, rawInput);
  } catch (error) {
    if (error instanceof OperationError && error.code === "not_found") notFound();
    throw error;
  }
}
