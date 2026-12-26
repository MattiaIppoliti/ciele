import { NextRequest } from "next/server";
import { requireInsightsRouteMember } from "@/lib/insights/access";
import {
  dashboardFilterFromSearchParams,
  getUsageDashboardCached,
} from "@/lib/insights/dashboard";

/**
 * Browser adapter for the Costs and Observability read. The check above the
 * read is the authorization, a Member whose Role includes `insights:view`; the
 * read is the shared five-minute cache, narrowed to the Assistants the Member
 * can read and expired by the same `DELETE /api/insights` as the overview.
 */
export async function GET(request: NextRequest) {
  const session = await requireInsightsRouteMember();
  if (session instanceof Response) return session;
  const view = await getUsageDashboardCached(
    { organizationId: session.organization.id, userId: session.userId, role: session.role },
    dashboardFilterFromSearchParams(request.nextUrl.searchParams)
  );
  return Response.json(view, { headers: { "Cache-Control": "private, no-store" } });
}
