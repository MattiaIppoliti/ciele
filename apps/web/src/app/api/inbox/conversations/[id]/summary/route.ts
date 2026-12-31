import { summariseConversationOp } from "@ciele/ops";
import { runConsoleOperation } from "@/lib/console-route";
import { withRequestDiagnostics } from "@/lib/request-diagnostics";

export const maxDuration = 60;

/**
 * The Conversation Summary in the Inbox. A route and not a Server Action: the
 * browser runs one page's actions one at a time, so a summary would hold back
 * opening another Conversation, Send and the live poll.
 */
export const POST = withRequestDiagnostics("/api/inbox/conversations/[id]/summary", "console", async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const ran = await runConsoleOperation(request, summariseConversationOp, { id }, {
    forbidden: "Your Role cannot summarize conversations.",
  });
  return ran instanceof Response ? ran : Response.json({ summary: ran.result });
});
