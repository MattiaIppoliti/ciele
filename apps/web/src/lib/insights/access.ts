import { getSession } from "@/lib/auth";
import { requirePageMember, type OrgSession, type PageMemberContext } from "@/lib/authz";
import { can } from "@/lib/rbac";

/**
 * The Capability every Insights read and export needs (ADR-0028). The nav
 * entry names the same one, so the sidebar, the permission page and the
 * server agree on who reads the numbers.
 */
export const INSIGHTS_CAPABILITY = "insights:view" as const;

/**
 * The signed-in Member for an Insights route, or the refusal to return. A
 * session alone is not the authorization: a Role without `insights:view` could
 * call the routes the pages fetch from and read the numbers the console hides.
 */
export async function requireInsightsRouteMember(): Promise<OrgSession | Response> {
  const session = await getSession();
  if (!session?.organization) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  if (!can(session, INSIGHTS_CAPABILITY)) {
    return Response.json({ error: "forbidden" }, { status: 403 });
  }
  return session as OrgSession;
}

/**
 * The same check for a page loader: null when the Member's Role does not
 * include Insights. The page then renders nothing and reads nothing; the
 * console gate above it shows the permission page. Without this the loader
 * ran anyway and the numbers travelled in the page payload.
 */
export async function requireInsightsPageMember(): Promise<PageMemberContext | null> {
  const member = await requirePageMember();
  return can(member, INSIGHTS_CAPABILITY) ? member : null;
}
