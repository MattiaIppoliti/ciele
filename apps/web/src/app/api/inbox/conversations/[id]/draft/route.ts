import { draftConversationReplyOp } from "@ciele/ops";
import { runConsoleOperation } from "@/lib/console-route";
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
  const { id } = await params;
  const readInput = async () => {
    const body = (await request.json().catch(() => null)) as { started?: string } | null;
    return { id, started: body?.started };
  };
  const ran = await runConsoleOperation(request, draftConversationReplyOp, readInput, {
    signal: AbortSignal.any([request.signal, AbortSignal.timeout(DRAFT_TIMEOUT_MS)]),
  });
  return ran instanceof Response ? ran : Response.json(ran.result);
});
