import { DEMO_ORG } from "@agent-hub/db";

import { demoDraft, demoSuggestions, demoSummary, type DemoSuggestionSource } from "@/lib/demo/answers";
import { getDemoDb } from "@/lib/demo/db";
import { DEMO_ID_HEADER, DEMO_SURFACE_HEADER, type DemoAnswerSurface } from "@/lib/demo/gate";
import { isPublicDemo } from "@/lib/demo/mode";

/** Long enough to see that something is being written. */
const THINKING_MS = 1_200;
const NOTHING_WRITTEN = "The demo has no sample for this one. Try another item.";

/**
 * What the public demo answers in place of a model outside a chat. The
 * middleware sends the real routes here (`lib/demo/gate.ts`); anywhere else it
 * is a 404. Reads the sample rows and writes nothing.
 */
export async function POST(request: Request) {
  if (!isPublicDemo()) return new Response(null, { status: 404 });
  const surface = request.headers.get(DEMO_SURFACE_HEADER) as DemoAnswerSurface | null;
  const id = request.headers.get(DEMO_ID_HEADER) ?? "";
  const db = getDemoDb();
  await new Promise((resolve) => setTimeout(resolve, THINKING_MS));

  if (surface === "draft") return Response.json(demoDraft(id));
  if (surface === "summary") {
    const conversation = await db.getConversation(id);
    const summary = conversation && demoSummary(conversation, await db.listMessages(id), new Date());
    return summary ? Response.json({ summary }) : Response.json({ error: NOTHING_WRITTEN }, { status: 404 });
  }
  const source = (await request.json().catch(() => null)) as DemoSuggestionSource | null;
  const scope = { organizationId: DEMO_ORG.id };
  const [tasks, projects] = await Promise.all([db.table("tasks").list(scope), db.table("projects").list(scope)]);
  const suggestions = source && demoSuggestions(source, { tasks, projects }, new Date());
  return suggestions ? Response.json({ suggestions }) : Response.json({ error: NOTHING_WRITTEN }, { status: 404 });
}
