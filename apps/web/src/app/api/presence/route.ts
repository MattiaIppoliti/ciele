import { OperationError, touchPresenceOp } from "@ciele/ops";
import { getSession } from "@/lib/auth";
import { CapabilityRefusedError } from "@/lib/authz";
import { runOperation } from "@/lib/operations";
import { isSameOriginRequest } from "@/lib/same-origin";

/**
 * One presence beat of an open console tab. A route and not a Server Action:
 * the browser runs one page's actions one at a time, so a slow beat would hold
 * back Send and Take over. No request diagnostics of its own, because it runs
 * every few seconds and the operation already logs itself.
 */
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" } as const;
const refuse = (status: number, error: string) => Response.json({ error }, { status, headers: NO_STORE });

export async function POST(request: Request) {
  // A write on the session cookie alone: only our own pages may ask for it.
  if (!isSameOriginRequest(request.headers)) return refuse(403, "forbidden");
  const session = await getSession();
  if (!session?.organization) return refuse(401, "unauthorized");

  const input = touchPresenceOp.input.safeParse(await request.json().catch(() => null));
  if (!input.success) return refuse(400, "invalid_input");
  try {
    return Response.json({ others: await runOperation(touchPresenceOp, input.data) }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof CapabilityRefusedError) return refuse(403, "forbidden");
    if (error instanceof OperationError) return refuse(error.code === "not_found" ? 404 : 400, error.code);
    throw error;
  }
}
