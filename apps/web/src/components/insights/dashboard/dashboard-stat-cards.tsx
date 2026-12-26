"use client";

import { LoadingReveal } from "@/components/motion/loading-reveal";
import { Badge, Skeleton } from "@agent-hub/ui";
import { ArcFrame } from "@/components/charts/arc/arc-frame";
import { AnimatedCounter } from "@/components/charts/arc/animated-counter/animated-counter";
import { AnalyticsCard } from "../analytics-card";
import { StatCell, StatStrip } from "../stat-strip";
import { MetricCard } from "@/components/charts/arc/metric-card/metric-card";
import { Sparkline } from "@/components/charts/arc/sparkline/sparkline";
import { formatCount } from "@/lib/format";
import type { StatKind, StatSpec } from "@/lib/insights/dashboard-stats";
import { formatCompact, formatDuration, formatEur } from "@/lib/insights/dashboard-view";

const FORMATS: Record<StatKind, (value: number) => string> = {
  eur: formatEur, count: (value) => formatCount(Math.round(value)), decimal: (value) => value.toFixed(1),
  compact: formatCompact, percent: (value) => `${value.toFixed(1)}%`, ms: formatDuration,
};

const CHANGE_TONE = { accent: "gray", success: "green", danger: "red" } as const;

/**
 * The dashboards' headline figures: one `StatStrip`, two per row. `bare` drops
 * the panel for a card that already frames them (the Assistant Overview).
 */
export function DashboardStatCards({ specs, loading = false, columns = 2, bare = false, deltaLabel = "vs prior period" }: {
  specs: StatSpec[]; loading?: boolean; columns?: 1 | 2; bare?: boolean; deltaLabel?: string;
}) {
  const cells = specs.map((spec, index) => {
    const missing = spec.caption === "No finished turns";
    const change = spec.previous === null || spec.previous === 0 ? undefined : (spec.value - spec.previous) / spec.previous * 100;
    const changeText = change === undefined ? undefined : `${change >= 0 ? "+" : ""}${change.toFixed(1)}%`;
    const decimals = spec.kind === "eur" ? (spec.value < 1 ? 4 : 2) : spec.kind === "decimal" || spec.kind === "percent" ? 1 : spec.kind === "ms" && spec.value >= 1000 ? 2 : 0;
    const displayValue = spec.kind === "ms" && spec.value >= 1000 ? spec.value / 1000 : spec.value;
    const prefix = spec.kind === "eur" ? "€" : undefined;
    const suffix = spec.kind === "percent" ? "%" : spec.kind === "ms" ? spec.value >= 1000 ? " s" : " ms" : undefined;
    const tone = change === undefined || change === 0 || spec.goodWhen === "neutral" ? "accent" : (change >= 0) === (spec.goodWhen === "up") ? "success" : "danger";
    const trend = spec.series.length >= 2 && <Sparkline data={spec.series} labels={spec.labels}
      label="Daily trend" value={bare ? FORMATS[spec.kind](spec.value) : undefined} formatValue={FORMATS[spec.kind]} tone={tone} width={600} height={44} />;
    if (bare) return <LoadingReveal key={spec.key} loading={loading} placeholder={<AnalyticsCard title={spec.label} description={spec.caption} bare><Skeleton className="h-28 w-full" /></AnalyticsCard>}>
      <div data-change-tone={tone} className="min-w-0">
        {missing ? <AnalyticsCard title={spec.label} description={spec.caption} bare><p className="text-3xl">—</p></AnalyticsCard>
          : <MetricCard label={spec.label} value={displayValue} decimals={decimals} prefix={prefix} suffix={suffix}
            context={changeText ? deltaLabel : spec.caption} change={changeText} bare>
            {trend && <div className="mt-5">{trend}</div>}
          </MetricCard>}
      </div>
    </LoadingReveal>;
    // An odd last figure takes the whole row, so the strip never shows a gap.
    const wide = columns === 2 && specs.length % 2 === 1 && index === specs.length - 1 ? "@xl:col-span-2" : undefined;
    return <StatCell key={spec.key} label={spec.label} hint={!missing && changeText ? deltaLabel : spec.caption} className={wide}
      action={!missing && changeText ? <Badge tone={CHANGE_TONE[tone]} className="tabular-nums">{changeText}</Badge> : undefined}>
      <LoadingReveal loading={loading} placeholder={<Skeleton className="h-28 w-full" />}>
        {missing ? <p className="text-3xl leading-none font-medium">—</p> : <div className="space-y-4">
          <AnimatedCounter value={displayValue} decimals={decimals} prefix={prefix} suffix={suffix} animateOnView />
          {trend}
        </div>}
      </LoadingReveal>
    </StatCell>;
  });
  if (bare) return <ArcFrame className={`grid gap-4 ${columns === 2 ? "@xl:grid-cols-2" : "grid-cols-1"}`}>{cells}</ArcFrame>;
  return <ArcFrame><StatStrip className={columns === 2 ? "@xl:grid-cols-2" : undefined}>{cells}</StatStrip></ArcFrame>;
}
