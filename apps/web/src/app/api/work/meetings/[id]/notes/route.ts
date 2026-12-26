import { OperationError, writeMeetingNotesOp } from "@ciele/ops";
import { getSession } from "@/lib/auth";
import { CapabilityRefusedError } from "@/lib/authz";
import { runOperation } from "@/lib/operations";
import { withRequestDiagnostics } from "@/lib/request-diagnostics";

/** The model reads the whole transcript, for up to two minutes. */
export const maxDuration = 180;

const STATUS: Partial<Record<OperationError["code"], number>> = { not_found: 404, conflict: 409 };

/**
 * A Meeting's summary and decisions, written from its transcript. A route and
 * not a Server Action, so the page's other actions do not wait for it. Leaving
 * the page does not cancel it: the notes are there on the next visit.
 */
export const POST = withRequestDiagnostics("/api/work/meetings/[id]/notes", "console", async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getSession();
  if (!session?.organization) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  try {
    const { summary, decisions } = await runOperation(writeMeetingNotesOp, { id });
    return Response.json({ summary, decisions });
  } catch (error) {
    if (error instanceof CapabilityRefusedError) {
      return Response.json({ error: "Your Role cannot change meetings." }, { status: 403 });
    }
    if (error instanceof OperationError) {
      return Response.json({ error: error.message }, { status: STATUS[error.code] ?? 400 });
    }
    throw error;
  }
});
