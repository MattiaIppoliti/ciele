import { ZodError } from "zod";
import { OperationError, suggestTasksOp } from "@ciele/ops";
import { getSession } from "@/lib/auth";
import { CapabilityRefusedError } from "@/lib/authz";
import { runOperation } from "@/lib/operations";
import { withRequestDiagnostics } from "@/lib/request-diagnostics";

// A meeting's transcript is read whole.
export const maxDuration = 180;

const STATUS: Partial<Record<OperationError["code"], number>> = { not_found: 404, conflict: 409 };

/**
 * Tasks suggested by AI. A route and not a Server Action: the browser runs one
 * page's actions one at a time, and an action cannot be cancelled when the
 * dialog closes.
 */
export const POST = withRequestDiagnostics("/api/work/suggestions", "console", async function POST(request: Request) {
  const session = await getSession();
  if (!session?.organization) return Response.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  try {
    return Response.json({ suggestions: await runOperation(suggestTasksOp, body, { signal: request.signal }) });
  } catch (error) {
    // Nobody reads the answer to a cancelled request.
    if (request.signal.aborted) return new Response(null, { status: 499 });
    if (error instanceof CapabilityRefusedError) {
      return Response.json({ error: "Your Role cannot create tasks." }, { status: 403 });
    }
    if (error instanceof ZodError) {
      return Response.json({ error: "Type or paste some text, up to 20,000 characters." }, { status: 400 });
    }
    if (error instanceof OperationError) {
      return Response.json({ error: error.message }, { status: STATUS[error.code] ?? 400 });
    }
    throw error;
  }
});
