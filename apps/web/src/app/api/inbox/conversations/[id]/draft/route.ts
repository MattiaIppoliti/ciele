import { ZodError } from "zod";
import { OperationError, draftConversationReplyOp } from "@ciele/ops";
import { getSession } from "@/lib/auth";
import { CapabilityRefusedError } from "@/lib/authz";
import { runOperation } from "@/lib/operations";
import { withRequestDiagnostics } from "@/lib/request-diagnostics";

export const maxDuration = 60;

const DRAFT_TIMEOUT_MS = 45_000;

/**
 * Draft with AI in the Inbox reply box. A route and not a Server Action: the
 * browser runs one page's actions one at a time, so a draft would hold back
 * Send, Release and the live poll, and an action cannot be cancelled.
 */
export const POST = withRequestDiagnostics("/api/inbox/conversations/[id]/draft", "console", async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSession();
  if (!session?.organization) return new Response("Unauthorized", { status: 401 });

  const { id } = await params;
  const body = (await request.json().catch(() => null)) as { started?: string } | null;
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(DRAFT_TIMEOUT_MS)]);
  try {
    return Response.json(
      await runOperation(draftConversationReplyOp, { id, started: body?.started }, { signal })
    );
  } catch (error) {
    if (error instanceof CapabilityRefusedError) return new Response("Forbidden", { status: 403 });
    if (error instanceof ZodError) return new Response("Invalid input", { status: 400 });
    if (error instanceof OperationError) {
      return new Response(error.message, { status: error.code === "not_found" ? 404 : 409 });
    }
    // Nobody reads the answer to a cancelled request; the timeout is a failure.
    if (request.signal.aborted) return new Response(null, { status: 499 });
    if (signal.aborted) return new Response("Timed out", { status: 504 });
    throw error;
  }
});
