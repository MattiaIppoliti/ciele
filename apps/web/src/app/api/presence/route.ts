import { touchPresenceOp } from "@ciele/ops";
import { NO_STORE, runConsoleOperation } from "@/lib/console-route";

/**
 * One presence beat of an open console tab. A route and not a Server Action:
 * the browser runs one page's actions one at a time, so a slow beat would hold
 * back Send and Take over. No request diagnostics of its own, because it runs
 * every few seconds and the operation already logs itself.
 */
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const ran = await runConsoleOperation(request, touchPresenceOp, () => request.json().catch(() => null));
  return ran instanceof Response ? ran : Response.json({ others: ran.result }, { headers: NO_STORE });
}
