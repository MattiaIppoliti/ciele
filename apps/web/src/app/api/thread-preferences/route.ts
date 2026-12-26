import { OperationError, listThreadPreferencesOp } from "@ciele/ops";
import { getSession } from "@/lib/auth";
import { CapabilityRefusedError } from "@/lib/authz";
import { runOperation } from "@/lib/operations";

/**
 * The signed-in Member's own archived and flagged threads, for the console
 * shell (`lib/thread-preferences-read.ts` says why this is not a Server
 * Action). A read of the caller's own rows: the operation takes no Member id
 * and answers for the session.
 */

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" } as const;

export async function GET() {
  const session = await getSession();
  if (!session?.organization) return Response.json({ error: "unauthorized" }, { status: 401, headers: NO_STORE });
  try {
    const preferences = await runOperation(listThreadPreferencesOp, {});
    return Response.json({ preferences }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof CapabilityRefusedError || error instanceof OperationError) {
      return Response.json({ error: "forbidden" }, { status: 403, headers: NO_STORE });
    }
    throw error;
  }
}
