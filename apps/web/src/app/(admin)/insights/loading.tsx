import { StatCell, StatStrip } from "@/components/insights/stat-strip";
import { Skeleton } from "@agent-hub/ui";

const STAT_SPANS = [
  ...Array<string>(6).fill("col-span-6 @5xl:col-span-3"),
  ...Array<string>(2).fill("col-span-12 @md:col-span-6 @5xl:col-span-3"),
  ...Array<string>(6).fill("col-span-12 @md:col-span-6 @5xl:col-span-4"),
];

/**
 * Section-level streaming boundary for Insights. Placed inside
 * insights/layout.tsx, so the pill rail above it stays painted and only the
 * content column streams. Mirrors insights-client.tsx: the strip of
 * figures, then the two full-width charts, on the page's own `px-4 sm:px-6`
 * gutters. The filters live in the top bar and the date range in the rail's
 * row, so neither is drawn here.
 *
 * Keep this in sync with insights-client.tsx: if the strip changes, update the skeleton to match (see
 * docs/ui-loading-states.md).
 */
export default function InsightsLoading() {
  return (
    <div className="flex min-h-full flex-col" role="status" aria-busy="true">
      {/* A skeleton is silent to a screen reader; this is what it hears. */}
      <span className="sr-only">Loading insights…</span>
      {/* The figures strip, the same col-spans insights-client uses */}
      <div className="space-y-4 px-4 pt-5 pb-6 sm:px-6">
        <StatStrip className="grid-cols-12">
          {STAT_SPANS.map((span, i) => (
            <StatCell key={i} className={span} label={<Skeleton className="h-4 w-24" />}>
              <Skeleton className="h-8 w-20" />
              <Skeleton className="h-3 w-28" />
            </StatCell>
          ))}
        </StatStrip>
        {/* Conversation depth */}
        <Skeleton className="h-[22rem] rounded-xl" />
        {/* Usage chart */}
        <Skeleton className="h-80 rounded-xl" />
      </div>
    </div>
  );
}
