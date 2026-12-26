import { OperationError, summariseConversationOp } from "@ciele/ops";
import { getSession } from "@/lib/auth";
import { CapabilityRefusedError } from "@/lib/authz";
import { runOperation } from "@/lib/operations";
import { withRequestDiagnostics } from "@/lib/request-diagnostics";

export const maxDuration = 60;

const STATUS: Partial<Record<OperationError["code"], number>> = { not_found: 404, conflict: 409 };

/**
 * The Conversation Summary in the Inbox. A route and not a Server Action: the
 * browser runs one page's actions one at a time, so a summary would hold back
 * opening another Conversation, Send and the live poll.
 */
export const POST = withRequestDiagnostics("/api/inbox/conversations/[id]/summary", "console", async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSession();
  if (!session?.organization) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  try {
    return Response.json({ summary: await runOperation(summariseConversationOp, { id }) });
  } catch (error) {
    if (error instanceof CapabilityRefusedError) {
      return Response.json({ error: "Your Role cannot summarize conversations." }, { status: 403 });
    }
    if (error instanceof OperationError) {
      return Response.json({ error: error.message }, { status: STATUS[error.code] ?? 400 });
    }
    throw error;
  }
});
