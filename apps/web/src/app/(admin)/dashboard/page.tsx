import { Suspense } from "react";
import { CardSkeleton, DASHBOARD_GRID, DashboardCell } from "@/components/dashboard/card-layout";
import { DashboardCard } from "@/components/dashboard/dashboard-card";
import { parseDashboard, resolveDashboard } from "@/components/dashboard/dashboard-cards";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { requirePageMember } from "@/lib/authz";

export const dynamic = "force-dynamic";

/** The page waits for nobody's numbers: each card streams into its own place. */
export default async function DashboardPage() {
  const { session, role, capabilities } = await requirePageMember();
  const access = { role, capabilities };
  const saved = parseDashboard(session.profile?.dashboardPreferences);
  return (
    <div className="touch-scroll-clearance flex h-full flex-col overflow-y-auto px-4 py-5 sm:px-6">
      <h1 className="sr-only">Dashboard</h1>
      <DashboardShell saved={saved} access={access}>
        <div className={DASHBOARD_GRID}>
          {resolveDashboard(saved, access).map(({ card, size }) => (
            <DashboardCell key={card.id} size={size}>
              <Suspense fallback={<CardSkeleton title={card.title} />}>
                <DashboardCard card={card} size={size} />
              </Suspense>
            </DashboardCell>
          ))}
        </div>
      </DashboardShell>
    </div>
  );
}
