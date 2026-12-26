import { listHttpFlowRunsOp } from "@ciele/ops";
import { runApiOperation } from "@/lib/api-v1/run";

/**
 * The latest runs of a Flow: what started each one, how it ended and which
 * step failed. Not the Inbox: an HTTP run has no Conversation, and a run
 * carries no Visitor text, so watching one needs only the right to read Flows.
 */

type Params = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Params) {
  const { id } = await params;
  const query = new URL(request.url).searchParams;
  const limit = Number.parseInt(query.get("limit") ?? "", 10);
  const offset = Number.parseInt(query.get("offset") ?? "", 10);
  const state = query.get("state");
  const outcome = await runApiOperation(request, listHttpFlowRunsOp, {
    flowId: id,
    ...(Number.isFinite(limit) ? { limit } : {}),
    ...(Number.isFinite(offset) ? { offset } : {}),
    ...(state ? { state: state as never } : {}),
  });
  return outcome instanceof Response
    ? outcome
    : Response.json({ data: outcome.result });
}
