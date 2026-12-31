import { writeMeetingNotesOp } from "@ciele/ops";
import { runConsoleOperation } from "@/lib/console-route";
import { withRequestDiagnostics } from "@/lib/request-diagnostics";

/** The model reads the whole transcript, for up to two minutes. */
export const maxDuration = 180;

/**
 * A Meeting's summary and decisions, written from its transcript. A route and
 * not a Server Action, so the page's other actions do not wait for it. Leaving
 * the page does not cancel it: the notes are there on the next visit.
 */
export const POST = withRequestDiagnostics("/api/work/meetings/[id]/notes", "console", async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const ran = await runConsoleOperation(request, writeMeetingNotesOp, { id }, {
    forbidden: "Your Role cannot change meetings.",
  });
  if (ran instanceof Response) return ran;
  const { summary, decisions } = ran.result;
  return Response.json({ summary, decisions });
});
