import { setSourceLinksOp } from "@ciele/ops";
import { runApiOperation } from "@/lib/api-v1/run";

/** Replace a Source's linked-assistant set (PRD #726). */

type Params = { params: Promise<{ id: string }> };

export async function PUT(request: Request, { params }: Params) {
  const { id } = await params;
  // A body of `null` is valid JSON: read through it, so it is refused as
  // invalid input like any other body without the field.
  const body = (await request.json().catch(() => null)) as { assistantIds?: unknown } | null;
  const outcome = await runApiOperation(request, setSourceLinksOp, {
    sourceId: id,
    assistantIds: body?.assistantIds,
  });
  if (outcome instanceof Response) return outcome;
  return Response.json({ links: outcome.result });
}
