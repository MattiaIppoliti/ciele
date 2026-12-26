import type { ReactNode } from "react";
import type { DashboardCardSize } from "@agent-hub/core";
import { AnalyticsCard } from "@/components/insights/analytics-card";
import { IntentLink } from "@/components/ui/intent-link";
import { alertsCard } from "./cards/alerts-card";
import { lateCard, openCard, waitingCard } from "./cards/inbox-cards";
import { insightsCard, satisfactionCard, spendCard } from "./cards/insights-cards";
import { activityCard, improvementsCard, myTasksCard } from "./cards/work-cards";
import { cardRead } from "./card-read";
import type { DashboardCardId, DashboardCardSpec } from "./dashboard-cards";
import { RetryCard } from "./retry-card";

const CARD_BODY: Record<DashboardCardId, (size: DashboardCardSize) => Promise<ReactNode>> = {
  waiting: waitingCard,
  open: openCard,
  late: lateCard,
  "my-tasks": myTasksCard,
  alerts: alertsCard,
  improvements: improvementsCard,
  insights: insightsCard,
  satisfaction: satisfactionCard,
  spend: spendCard,
  activity: activityCard,
};

/** Figures from Insights, which can be five minutes old, name their period. */
const PERIOD: Partial<Record<DashboardCardId, string>> = {
  insights: "Last 30 days",
  satisfaction: "Last 30 days",
  spend: "Last 30 days. EUR estimates at list prices; not invoices.",
};

export async function DashboardCard({ card, size }: { card: DashboardCardSpec; size: DashboardCardSize }) {
  const body = await cardRead(card.id, () => CARD_BODY[card.id](size));
  return (
    <AnalyticsCard
      title={card.title}
      description={PERIOD[card.id]}
      action={
        <IntentLink href={card.href} className="press-text text-muted-foreground hover:text-foreground text-xs font-medium">
          {card.linkLabel}
        </IntentLink>
      }
    >
      {"failed" in body ? <RetryCard /> : body.value}
    </AnalyticsCard>
  );
}
