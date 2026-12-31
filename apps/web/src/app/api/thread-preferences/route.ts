import { listThreadPreferencesOp } from "@ciele/ops";
import { NO_STORE, runConsoleOperation } from "@/lib/console-route";

/**
 * The signed-in Member's own archived and flagged threads, for the console
 * shell (`lib/thread-preferences-read.ts` says why this is not a Server
 * Action). A read of the caller's own rows: the operation takes no Member id
 * and answers for the session.
 */

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const ran = await runConsoleOperation(request, listThreadPreferencesOp, {});
  return ran instanceof Response ? ran : Response.json({ preferences: ran.result }, { headers: NO_STORE });
}
