import { CostDashboard } from "@/components/insights/dashboard/cost-dashboard";
import { loadDashboardPage } from "@/lib/insights/dashboard";

export const dynamic = "force-dynamic";

export default async function InsightsCostsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const props = await loadDashboardPage(searchParams);
  // Without `insights:view` the console gate shows the permission page.
  if (!props) return null;
  return <CostDashboard {...props} />;
}
