import { unstable_cache } from "next/cache";
import type { DashboardFacts, UsageDashboardFilter } from "@agent-hub/core";
import { computeUsageDashboard } from "@agent-hub/core";
import type { Role } from "@agent-hub/core";
import { createDb, isSupabaseConfigured, type Db } from "@agent-hub/db";

import { getDb } from "@/lib/data";
import { requireInsightsPageMember } from "@/lib/insights/access";
import {
  insightsAssistantViewKey,
  limitDashboardFacts,
  readInsightsAssistantView,
  type InsightsAssistantView,
} from "@/lib/insights/assistant-view";
import { insightsOrganizationTag } from "@/lib/insights/cache";
import {
  dashboardFilterFromSearchParams,
  dashboardWindow,
  previousPeriodFilter,
  type DashboardView,
} from "@/lib/insights/dashboard-filter";
import {
  createSupabaseRlsClient,
  getSupabaseSessionRlsContext,
} from "@/lib/supabase/server";

export { dashboardFilterFromSearchParams };

const EMPTY_FACTS: DashboardFacts = { usage: [], turns: [], verdicts: [], conversations: [] };

/**
 * PostgREST's "no such function" (PGRST202) and Postgres's own (42883). The
 * app deploys minutes before the CI applier runs its migration, so for that
 * window the four `org_dashboard_*` functions do not exist yet. The page then
 * renders empty with a notice rather than failing the whole Insights section.
 */
function isMissingFunction(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "PGRST202" || code === "42883";
}

/**
 * One read covers this period and the one before it, so the stat cards'
 * deltas cost no second round trip. Both are pivoted from the same facts,
 * which is what makes "vs previous period" compare like with like.
 *
 * The facts are narrowed to the Member's Assistants before either pivot: the
 * ledgers behind them are readable by every Member, so a Member limited to
 * some Assistants would otherwise read the whole Organization's spend, tokens
 * and latency (`assistant-view.ts`). The moderation counts join `assistants`
 * and are already the Member's own.
 */
async function read(
  db: Db,
  organizationId: string,
  filter: UsageDashboardFilter,
  assistantView: InsightsAssistantView,
): Promise<DashboardView> {
  const before = previousPeriodFilter(filter);
  const window = { from: dashboardWindow(before).from, to: dashboardWindow(filter).to };
  try {
    const [facts, moderation] = await Promise.all([
      db.getOrgDashboardFacts(organizationId, window.from, window.to),
      db.getModerationCounts(organizationId, dashboardWindow(filter).from, dashboardWindow(filter).to, filter.assistantId),
    ]);
    const all = limitDashboardFacts(facts, assistantView);
    const previous = computeUsageDashboard(all, before).totals;
    const active = previous.calls > 0 || previous.turns > 0 || previous.conversations > 0;
    return {
      dashboard: computeUsageDashboard(all, filter),
      previous: active ? previous : null,
      unavailable: false,
      moderation,
      limited: assistantView.limited,
    };
  } catch (error) {
    if (!isMissingFunction(error)) throw error;
    return {
      dashboard: computeUsageDashboard(EMPTY_FACTS, filter),
      previous: null,
      unavailable: true,
      limited: assistantView.limited,
    };
  }
}

/**
 * Cached per (Organization, filter, Assistant view) for five minutes under the
 * Insights tag, the same freshness rule and the same expiry as the overview
 * on the Insights tab (see `report.ts` for why the key names what the Member
 * can see and not the Member). The view is in the key whole, the Assistants
 * and whether the Member is limited to them, because both decide the numbers.
 * The pivot runs inside the cache, so a hit returns the small computed shape
 * rather than re-summing the facts.
 */
function getCachedRlsDashboard(
  accessToken: string,
  organizationId: string,
  filterJson: string,
  assistantView: InsightsAssistantView,
) {
  return unstable_cache(
    async () => {
      const filter = JSON.parse(filterJson) as UsageDashboardFilter;
      const db = createDb(createSupabaseRlsClient(accessToken));
      return read(db, organizationId, filter, assistantView);
    },
    ["usage-dashboard-rls-v4", organizationId, filterJson, insightsAssistantViewKey(assistantView)],
    { revalidate: 300, tags: [insightsOrganizationTag(organizationId)] }
  )();
}

/**
 * The Dashboard tab's read. The caller authorizes the Member first (the page
 * through requireInsightsPageMember, the API route through
 * requireInsightsRouteMember); the cached read proves the Organization again
 * at the database with the Member's token, and the numbers are narrowed to the
 * Assistants that Member can read. Demo mode bypasses the cache, like the
 * overview does.
 */
export async function getUsageDashboardCached(
  member: { organizationId: string; userId: string; role: Role | null },
  filter: UsageDashboardFilter,
  /** The Assistants the Member can read, when the caller already has them. */
  visibleAssistants?: PromiseLike<readonly { id: string }[]>,
): Promise<DashboardView> {
  const assistantView = await readInsightsAssistantView(member, visibleAssistants);
  if (!isSupabaseConfigured()) {
    const db = await getDb();
    return read(db, member.organizationId, filter, assistantView);
  }
  const rlsContext = await getSupabaseSessionRlsContext();
  if (!rlsContext) throw new Error("Authenticated session required");
  return getCachedRlsDashboard(
    rlsContext.accessToken,
    member.organizationId,
    JSON.stringify(filter),
    assistantView,
  );
}

/**
 * Everything the Costs and Observability pages hand their client component:
 * the same parser the /api/insights/dashboard route uses, so a shared link
 * opens on its range and filters and anything invalid falls back.
 */
export async function loadDashboardPage(
  searchParams: Promise<Record<string, string | string[] | undefined>>
) {
  // Null without `insights:view`: the page renders nothing and reads nothing.
  const member = await requireInsightsPageMember();
  if (!member) return null;
  const { organizationId, session, role, reads } = member;
  const filter = dashboardFilterFromSearchParams(await searchParams);
  const [view, assistants] = await Promise.all([
    getUsageDashboardCached({ organizationId, userId: session.userId, role }, filter, reads.assistants()),
    reads.assistants(),
  ]);
  return {
    initial: view,
    initialFilter: filter,
    assistants: assistants.map((a) => ({ id: a.id, title: a.title })),
  };
}
