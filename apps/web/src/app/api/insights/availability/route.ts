import { NextRequest } from "next/server";
import { createDb, isSupabaseConfigured } from "@agent-hub/db";
import { requireInsightsRouteMember } from "@/lib/insights/access";
import { getDb } from "@/lib/data";
import {
  createSupabaseRlsClient,
  getSupabaseSessionRlsContext,
} from "@/lib/supabase/server";
import {
  dashboardFilterFromSearchParams,
  dashboardWindow,
} from "@/lib/insights/dashboard-filter";

/**
 * The availability card's read on Observability. It needs `insights:view`,
 * like every Insights number. The checks table is readable by every Member of
 * the Organization, so the answer is narrowed here to the Assistants the
 * Member can read on their own session: a Member limited to some Assistants
 * does not learn that another one exists, or when it was down.
 */
export async function GET(request: NextRequest) {
  const session = await requireInsightsRouteMember();
  if (session instanceof Response) return session;
  const context = isSupabaseConfigured()
    ? await getSupabaseSessionRlsContext()
    : null;
  if (isSupabaseConfigured() && !context)
    return Response.json({ error: "unauthorized" }, { status: 401 });
  const db = context
    ? createDb(createSupabaseRlsClient(context.accessToken))
    : await getDb();
  const filter = dashboardFilterFromSearchParams(request.nextUrl.searchParams),
    window = dashboardWindow(filter);
  try {
    const [assistants, facts, readable] = await Promise.all([
      db.listPublishedAvailabilityTargets(session.organization.id),
      db.getAssistantAvailability(
        session.organization.id,
        window.from,
        window.to,
      ),
      db.listAssistantShellSummaries(session.organization.id),
    ]);
    const visible = new Set(readable.map((assistant) => assistant.id));
    return Response.json(
      {
        assistants: assistants.filter((assistant) => visible.has(assistant.id)),
        facts: facts.filter((fact) => visible.has(fact.assistantId)),
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (!["PGRST202", "42P01", "42883", "PGRST205"].includes(code ?? ""))
      throw error;
    return Response.json(
      { error: "Availability monitoring is awaiting its database migration." },
      { status: 503 },
    );
  }
}
