import { NextRequest } from "next/server";
import { requireInsightsRouteMember } from "@/lib/insights/access";
import {
  getInsightsOverviewCached,
  insightsFilterFromSearchParams,
} from "@/lib/insights/report";
import { expireOrganizationInsights } from "@/lib/insights/cache";
import { isSameOriginRequest } from "@/lib/same-origin";

/**
 * Browser adapter for the authenticated Insights read module. The check above
 * the read is the authorization: a signed-in Member whose Role includes
 * `insights:view`. The read itself is the shared five-minute
 * per-(Organization, filter) cache, so refiltering the dashboard does not
 * re-run the 30-day aggregate on every keystroke.
 */
export async function GET(request: NextRequest) {
  const session = await requireInsightsRouteMember();
  if (session instanceof Response) return session;

  const overview = await getInsightsOverviewCached(
    session.organization.id,
    insightsFilterFromSearchParams(request.nextUrl.searchParams)
  );
  return Response.json(overview, {
    headers: { "Cache-Control": "private, no-store" },
  });
}

/**
 * Expire the Organization's cached overview so the next read recomputes it.
 * Same gate as GET, a Member whose Role includes `insights:view`: the cache is
 * shared by everyone who reads Insights, and such a Member can already force a
 * miss by changing a filter, so a narrower Role here would guard nothing. Used
 * by the latency probe (`scripts/check-admin-latency.mjs`) to measure a true
 * cold Insights load, and available to anyone who needs a number sooner than
 * the five-minute window. Documented on the Insights page of docs.ciele.app.
 */
export async function DELETE(request: NextRequest) {
  if (!isSameOriginRequest(request.headers)) return new Response("Forbidden", { status: 403 });
  const session = await requireInsightsRouteMember();
  if (session instanceof Response) return session;
  expireOrganizationInsights(session.organization.id);
  return new Response(null, { status: 204 });
}
