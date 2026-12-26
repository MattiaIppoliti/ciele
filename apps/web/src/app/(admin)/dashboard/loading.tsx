import { Skeleton } from "@agent-hub/ui";
import { CardSkeleton, DASHBOARD_GRID, DashboardCell } from "@/components/dashboard/card-layout";
import { DASHBOARD_CARDS } from "@/components/dashboard/dashboard-cards";

/** The default layout. Which cards a person has is not known yet, so none is named. */
export default function DashboardLoading() {
  return (
    <div className="px-4 py-5 sm:px-6" role="status" aria-busy="true">
      <span className="sr-only">Loading…</span>
      <div className={DASHBOARD_GRID}>
        {DASHBOARD_CARDS.map((card) => (
          <DashboardCell key={card.id} size={card.defaultSize}>
            <CardSkeleton title={<Skeleton className="h-4 w-28" />} />
          </DashboardCell>
        ))}
      </div>
    </div>
  );
}
