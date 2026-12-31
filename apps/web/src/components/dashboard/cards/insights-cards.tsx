import { cache } from "react";
import type { DashboardCardSize } from "@agent-hub/core";
import { Badge } from "@agent-hub/ui";
import { CardFigures } from "@/components/dashboard/card-parts";
import { SpendTrend } from "@/components/dashboard/cards/spend-trend";
import { requirePageMember } from "@/lib/authz";
import { formatPercent, formatStat } from "@/lib/format";
import { dashboardFilterFromSearchParams, getUsageDashboardCached } from "@/lib/insights/dashboard";
import { costStats } from "@/lib/insights/dashboard-stats";
import { formatEur } from "@/lib/insights/dashboard-view";
import { getInsightsOverviewCached, insightsFilterFromSearchParams } from "@/lib/insights/report";
import { serverDates } from "@/lib/server-dates";

/**
 * The overview Insights opens on: the same parser over an empty URL, so both
 * pages share one five-minute cache entry and one set of numbers.
 */
const defaultOverview = cache(async () => {
  const { organizationId, reads } = await requirePageMember();
  return getInsightsOverviewCached(
    organizationId,
    insightsFilterFromSearchParams(new URLSearchParams()),
    reads.assistantShellSummaries()
  );
});

const NONE = "—";

export async function insightsCard(size: DashboardCardSize) {
  const { stats } = await defaultOverview();
  const figures = [
    { label: "Conversations", value: formatStat(stats.total) },
    { label: "AI resolution rate", value: stats.resolutionRate === null ? NONE : formatPercent(stats.resolutionRate) },
    { label: "Answer rating", value: stats.positive + stats.negative > 0 ? formatPercent(stats.answerRating) : NONE },
    { label: "Escalated to human", value: formatStat(stats.escalated) },
  ];
  return <CardFigures figures={size === "small" ? figures.slice(0, 2) : figures} />;
}

export async function satisfactionCard() {
  const { stats } = await defaultOverview();
  const percent = stats.csatPercent ?? null;
  const ratings = stats.csatRatings ?? 0;
  return (
    <CardFigures
      figures={[
        {
          label: `${formatStat(ratings)} ${ratings === 1 ? "rating" : "ratings"}, share of 4 and 5`,
          value: percent === null ? NONE : formatPercent(percent),
        },
      ]}
    />
  );
}

export async function spendCard() {
  const { organizationId, session, role, reads } = await requirePageMember();
  const [view, dates] = await Promise.all([
    getUsageDashboardCached(
      { organizationId, userId: session.userId, role },
      dashboardFilterFromSearchParams({}),
      reads.assistantShellSummaries()
    ),
    serverDates(),
  ]);
  if (view.unavailable) throw new Error("Usage figures are not available yet");
  const spend = costStats(view.dashboard, view.previous, dates)[0]!;
  const change = spend.previous ? ((spend.value - spend.previous) / spend.previous) * 100 : null;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className="text-2xl leading-none font-medium tabular-nums">{formatEur(spend.value)}</p>
        {change === null ? (
          <span className="text-muted-foreground text-xs">{spend.caption}</span>
        ) : (
          <>
            <Badge tone={change === 0 ? "gray" : change > 0 ? "red" : "green"} className="tabular-nums">
              {`${change >= 0 ? "+" : ""}${change.toFixed(1)}%`}
            </Badge>
            <span className="text-muted-foreground text-xs">vs prior period</span>
          </>
        )}
      </div>
      {spend.series.length >= 2 && <SpendTrend series={spend.series} labels={spend.labels} />}
    </div>
  );
}
