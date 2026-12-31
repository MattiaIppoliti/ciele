import { suggestTasksOp } from "@ciele/ops";
import { runConsoleOperation } from "@/lib/console-route";
import { withRequestDiagnostics } from "@/lib/request-diagnostics";

// A meeting's transcript is read whole.
export const maxDuration = 180;

/**
 * Tasks suggested by AI. A route and not a Server Action: the browser runs one
 * page's actions one at a time, and an action cannot be cancelled when the
 * dialog closes.
 */
export const POST = withRequestDiagnostics("/api/work/suggestions", "console", async function POST(request: Request) {
  const ran = await runConsoleOperation(request, suggestTasksOp, () => request.json().catch(() => null), {
    signal: request.signal,
    forbidden: "Your Role cannot create tasks.",
    invalid: "Type or paste some text, up to 20,000 characters.",
  });
  return ran instanceof Response ? ran : Response.json({ suggestions: ran.result });
});
