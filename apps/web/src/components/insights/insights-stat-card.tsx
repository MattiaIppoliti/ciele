"use client";

import type { ReactNode } from "react";
import { ArcFrame } from "@/components/charts/arc/arc-frame";
import { AnimatedCounter } from "@/components/charts/arc/animated-counter/animated-counter";
import { RollInText } from "@/components/motion/roll-in-text";
import { StatCell } from "./stat-strip";

/** A figure of the Insights overview. It belongs inside a `StatStrip`. */
export function InsightsStatCard({
  title,
  subtitle,
  value,
  numericValue,
  suffix,
  decimals = 0,
  action,
  className,
}: {
  title: string;
  subtitle?: string;
  value: string;
  numericValue?: number;
  suffix?: string;
  decimals?: number;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <StatCell label={title} hint={subtitle} action={action} className={className}>
      {numericValue !== undefined ? (
        <ArcFrame>
          <AnimatedCounter value={numericValue} suffix={suffix} decimals={decimals} animateOnView />
        </ArcFrame>
      ) : (
        <p className="min-w-0 text-2xl leading-none font-medium tabular-nums">
          <RollInText text={value} />
        </p>
      )}
    </StatCell>
  );
}
