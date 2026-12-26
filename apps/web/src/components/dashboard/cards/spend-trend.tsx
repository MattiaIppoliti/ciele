"use client";

import dynamic from "next/dynamic";
import { Skeleton } from "@agent-hub/ui";
import { ArcFrame } from "@/components/charts/arc/arc-frame";
import { formatEur } from "@/lib/insights/dashboard-view";

const Sparkline = dynamic(
  () => import("@/components/charts/arc/sparkline/sparkline").then((module) => module.Sparkline),
  { loading: () => <Skeleton className="h-16 w-full" /> }
);

/** The daily line, in its own chunk: the only card that needs a chart. */
export function SpendTrend({ series, labels }: { series: number[]; labels: string[] }) {
  return (
    <ArcFrame>
      <Sparkline data={series} labels={labels} label="Daily trend" formatValue={formatEur} width={600} height={44} />
    </ArcFrame>
  );
}
