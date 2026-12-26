import type { ReactNode } from "react";
import type { DashboardCardSize } from "@agent-hub/core";
import { Skeleton } from "@agent-hub/ui";
import { AnalyticsCard } from "@/components/insights/analytics-card";
import { cn } from "@/lib/utils";

/** A container query on the console's `main`, never `lg:`: the right rail narrows the page. */
export const DASHBOARD_GRID = "grid grid-cols-1 gap-4 @2xl:grid-cols-2 @5xl:grid-cols-3";

const SPAN: Record<DashboardCardSize, string> = {
  small: "",
  medium: "@2xl:col-span-2",
  large: "col-span-full",
};

/** The card's place in the grid, around its Suspense boundary so nothing moves when it fills. */
export function DashboardCell({ size, children }: { size: DashboardCardSize; children: ReactNode }) {
  return <div className={cn("min-w-0", SPAN[size])}>{children}</div>;
}

export function CardSkeleton({ title }: { title: ReactNode }) {
  return (
    <AnalyticsCard title={title}>
      <Skeleton className="h-8 w-20" />
      <Skeleton className="mt-4 h-4 w-full" />
      <Skeleton className="mt-3 h-4 w-3/4" />
    </AnalyticsCard>
  );
}
