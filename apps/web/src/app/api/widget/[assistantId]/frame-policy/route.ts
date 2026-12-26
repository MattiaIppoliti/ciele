import { getLatestPublicationCached } from "@/lib/widget-db";

/**
 * The allowed domains of the Assistant's latest Publication, for the
 * middleware (`lib/widget-frame-policy.ts`). It turns them into the Widget
 * page's `frame-ancestors` policy, and in the demo, where the store lives in
 * this process, this route is the only way it can read them.
 *
 * Public like the policy it becomes: the same list is on the response headers
 * of the Widget page. An Assistant that was never published lists nothing.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ assistantId: string }> }
) {
  const { assistantId } = await params;
  const publication = await getLatestPublicationCached(assistantId);
  return Response.json(
    { allowedDomains: publication?.config.assistant.allowedDomains ?? [] },
    { headers: { "Cache-Control": "no-store" } }
  );
}
