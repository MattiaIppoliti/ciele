"use client";

import dynamic from "next/dynamic";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Download, X } from "lucide-react";
import { ListFilter } from "lucide-react";
import { DialogBody, Button } from "@agent-hub/ui";
import { DateRangePicker } from "@/components/ui/date-picker";
import { InsightsStatCard as StatCard } from "./insights-stat-card";
import { StatStrip } from "./stat-strip";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@agent-hub/ui";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { InsightsRangeChip } from "@/components/insights/insights-range-chip";
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "@agent-hub/ui";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { FilterSelect } from "@/components/ui/filter-select";
import { AssistantFilterDropdown } from "@/components/insights/assistant-filter-dropdown";
import { DateRangeDropdown } from "@/components/insights/date-range-dropdown";
import { CHART_OUTCOMES, CHART_SERIES } from "@/components/charts/palette";
import { DeferredUsageCard } from "@/components/insights/deferred-usage-card";
import { formatDuration } from "@/lib/insights/dashboard-view";
import type {
  InsightsFilter,
  InsightsOverview,
} from "@/lib/insights/report";
import { INSIGHTS_RANGE_SLOT, SlotPortal, TOP_BAR_SLOT } from "@/components/shell/slot-portal";
import { RollInText } from "@/components/motion/roll-in-text";
import { downloadRows } from "@/lib/download";
import { formatCount, formatPercent, formatStat } from "@/lib/format";
import { DEFAULT_RANGE_DAYS, lastDaysRange } from "@/lib/insights/range";
import { toast } from "@/lib/toast";
import { replaceFilterParams } from "@/lib/url-state";

// Chart code stays off the first load, as it does for the usage chart below.
const ConversationDepthCard = dynamic(
  () => import("@/components/insights/conversation-depth-card").then((m) => m.ConversationDepthCard),
  { ssr: false, loading: () => <div className="bg-muted/40 h-[22rem] animate-pulse rounded-xl border" /> }
);

interface AssistantOption {
  id: string;
  title: string;
}

type Aggregate = "daily" | "weekly" | "monthly";

const AGGREGATE_LABELS: Record<Aggregate, string> = {
  daily: "Daily",
  weekly: "Weekly",
  monthly: "Monthly",
};

interface Filters extends InsightsFilter {
  helpDesk: string;
}

/**
 * The server's default window (`defaultInsightsFilter`), derived from the same
 * UTC helper, so a fresh visit leaves the address bar clean. Only ever called
 * from an effect or a click, never during render.
 */
function defaultFilters(): Filters {
  return {
    ...lastDaysRange(DEFAULT_RANGE_DAYS),
    aggregate: "daily",
    helpDesk: "",
    feedback: "",
    escalation: "",
    assistantId: "",
    channel: "",
    role: "",
  };
}

const FIELD_CLASS =
  "h-10 w-full rounded-lg border bg-background px-3 text-base outline-none focus-visible:ring-2 focus-visible:ring-ring/50 md:text-sm";

const SERIES_COLORS: Record<string, string> = {
  Conversations: CHART_SERIES[0],
  Escalation: CHART_SERIES[1],
  "AI answers": CHART_SERIES[2],
  "User messages": CHART_SERIES[3],
  "Unique users": CHART_SERIES[4],
  "Conversations / user": CHART_SERIES[0],
  "Answers / conversation": CHART_SERIES[1],
  "Messages / Conversation": CHART_SERIES[2],
  "Questions / conversation": CHART_SERIES[3],
  "Avg. conversation time": CHART_SERIES[4],
  "Resolution rate": CHART_SERIES[0],
  "Shortcut click": CHART_SERIES[1],
  "Answer rating": CHART_SERIES[2],
  "Positive vote": CHART_OUTCOMES.positive,
  "Negative vote": CHART_OUTCOMES.negative,
  CSAT: CHART_SERIES[3],
};


export function InsightsClient({
  initial,
  initialFilters,
  assistants,
}: {
  initial: InsightsOverview;
  initialFilters: InsightsFilter;
  assistants: AssistantOption[];
}) {
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersTitleId = useId();
  const dateCaptionId = useId();
  const [filters, setFilters] = useState<Filters>({ ...initialFilters, helpDesk: "" });
  // A reload or a copied link opens on the same range and filters. helpDesk
  // filters nothing server-side yet, so it is left out of the address bar.
  useEffect(() => {
    replaceFilterParams({ ...filters, helpDesk: "" }, defaultFilters());
  }, [filters]);
  const [overview, setOverview] = useState(initial);
  const [fetchedAt, setFetchedAt] = useState(() => Date.now());
  const [refreshing, setRefreshing] = useState(false);
  const [failed, setFailed] = useState(false);
  // Bumped by Retry: the same filters, asked again.
  const [attempt, setAttempt] = useState(0);
  const firstRequest = useRef(true);

  useEffect(() => {
    if (firstRequest.current) {
      firstRequest.current = false;
      return;
    }
    const controller = new AbortController();
    const timeout = window.setTimeout(async () => {
      setRefreshing(true);
      setFailed(false);
      const params = new URLSearchParams({
        from: filters.from,
        to: filters.to,
        aggregate: filters.aggregate,
        assistantId: filters.assistantId,
        channel: filters.channel,
        role: filters.role,
        feedback: filters.feedback,
        escalation: filters.escalation,
      });
      try {
        const response = await fetch(`/api/insights?${params}`, { signal: controller.signal });
        if (!response.ok) throw new Error("Insights unavailable");
        setOverview((await response.json()) as InsightsOverview);
        setFetchedAt(Date.now());
      } catch (error) {
        if ((error as DOMException).name === "AbortError") return;
        console.error(error);
        // The numbers on screen now describe the previous filters: say so
        // beside them instead of leaving them looking current.
        setFailed(true);
      } finally {
        if (!controller.signal.aborted) setRefreshing(false);
      }
    }, 250);
    return () => {
      controller.abort();
      window.clearTimeout(timeout);
    };
  }, [filters, attempt]);

  const status = refreshing ? "Updating…" : failed ? "Couldn't update." : "";

  const stats = overview.stats;
  // Both arrive with the SQL function the same deploy ships. For the minutes
  // the app can run ahead of its migration they are absent: the questions
  // fall back to the same ratio from counts the old function already has,
  // the time to "no data".
  const avgConversationSeconds = stats.avgConversationSeconds ?? null;
  // Missing while the read model is one migration behind the app.
  const csatPercent = stats.csatPercent ?? null;
  const csatRatings = stats.csatRatings ?? 0;
  const responseTargets = [
    { title: "First reply on time", percent: stats.firstReplyOnTime ?? null, met: stats.firstReplyTargetsMet ?? 0, counted: stats.firstReplyTargets ?? 0 },
    { title: "Solved on time", percent: stats.solvedOnTime ?? null, met: stats.solveTargetsMet ?? 0, counted: stats.solveTargets ?? 0 },
  ];
  const questionsPerConversation =
    stats.questionsPerConversation ?? (stats.total > 0 ? Math.round((stats.userMessages / stats.total) * 10) / 10 : 0);
  const options = overview.options;
  const chart = useMemo(
    () => ({ ...overview.chart, series: overview.chart.series.map((series) => ({ ...series, color: SERIES_COLORS[series.key] })) }),
    [overview.chart]
  );

  function exportRows(format: "csv" | "json") {
    try {
      const rows = chart.labels.map((date, i) => ({
        date,
        ...Object.fromEntries(chart.series.map((s) => [s.key, s.values[i]])),
      }));
      downloadRows(rows, format, `insights-${filters.from}-to-${filters.to}.${format}`, ["date"]);
    } catch (error) {
      console.error(error);
      toast.error(`Couldn't export ${format.toUpperCase()}. Try again, or use Exports for a server-built file.`);
    }
  }

  return (
    <div className="flex min-h-full flex-col">
      <SlotPortal id={TOP_BAR_SLOT}>
        {refreshing && <span aria-hidden className="text-muted-foreground hidden text-sm xl:inline">Updating…</span>}
        <div className="flex items-center gap-2">
          <DateRangeDropdown
            from={filters.from}
            to={filters.to}
            onChange={(from, to) => setFilters({ ...filters, from, to })}
          />
          <AssistantFilterDropdown
            assistants={assistants}
            value={filters.assistantId}
            onChange={(assistantId) =>
              setFilters({ ...filters, assistantId, channel: "" })
            }
          />
          <Popover open={filtersOpen} onOpenChange={setFiltersOpen}>
            {/* The Popover owns Escape, outside click, aria-expanded and
                focus: into the panel on open, back to this button on close. */}
            <PopoverTrigger
              render={
                <Button
                  size="sm"
                  variant="outline"
                  aria-label="Filters"
                />
              }
            >
              <ListFilter className="size-4" aria-hidden />{" "}
              <span className="hidden lg:inline">Filters</span>
            </PopoverTrigger>
            <PopoverContent
              align="end"
              aria-labelledby={filtersTitleId}
              className="max-h-[min(70vh,var(--available-height))] w-[calc(100vw-2rem)] overscroll-contain p-5 sm:w-96"
            >
              <div className="mb-4 flex items-center justify-between">
                <h2 id={filtersTitleId} className="text-base font-semibold">
                  Filters
                </h2>
                <PopoverClose
                  render={
                    <Button variant="ghost" size="sm" type="button" />
                  }
                >
                  <X className="size-4" aria-hidden /> Close
                </PopoverClose>
              </div>

              <div className="space-y-4">
                <div>
                  <span
                    id={dateCaptionId}
                    className="mb-1.5 block text-sm font-medium"
                  >
                    Date Range
                  </span>
                  <DateRangePicker label="Date range" from={filters.from} to={filters.to}
                    onChange={(from, to) => setFilters({ ...filters, from, to })} className="w-full" />
                </div>
                <label className="block">
                  <span className="mb-1.5 block text-sm font-medium">
                    Aggregated
                  </span>
                  <Select
                    value={filters.aggregate}
                    onValueChange={(value) =>
                      setFilters({
                        ...filters,
                        aggregate: value as Aggregate,
                      })
                    }
                  >
                    <SelectTrigger>
                      <SelectValue>
                        {(value: string) =>
                          AGGREGATE_LABELS[value as Aggregate]
                        }
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="daily">Daily</SelectItem>
                      <SelectItem value="weekly">Weekly</SelectItem>
                      <SelectItem value="monthly">Monthly</SelectItem>
                    </SelectContent>
                  </Select>
                </label>
                <FilterSelect
                  label="Help Desks"
                  value={filters.helpDesk}
                  placeholder="All help desks"
                  options={[]}
                  onChange={(helpDesk) => setFilters({ ...filters, helpDesk })}
                />
                <FilterSelect
                  label="Feedback"
                  value={filters.feedback}
                  placeholder="All feedback"
                  options={[
                    { value: "up", label: "Positive 🎉" },
                    { value: "down", label: "Negative 🤬" },
                  ]}
                  onChange={(feedback) =>
                    setFilters({
                      ...filters,
                      feedback: feedback as Filters["feedback"],
                    })
                  }
                />
                <FilterSelect
                  label="Escalation"
                  value={filters.escalation}
                  placeholder="All escalations"
                  options={[
                    { value: "escalated", label: "Escalated" },
                    { value: "not_escalated", label: "Not escalated" },
                  ]}
                  onChange={(escalation) =>
                    setFilters({
                      ...filters,
                      escalation: escalation as Filters["escalation"],
                    })
                  }
                />
                <FilterSelect
                  label="Channels"
                  value={filters.channel}
                  placeholder="All channels"
                  options={options.channels}
                  onChange={(channel) => setFilters({ ...filters, channel })}
                />
                <FilterSelect
                  label="Roles"
                  value={filters.role}
                  placeholder="All roles"
                  options={options.roles.map((v) => ({ value: v, label: v }))}
                  onChange={(role) => setFilters({ ...filters, role })}
                />
                <div className="flex justify-end pt-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setFilters(defaultFilters())}
                  >
                    Reset filters
                  </Button>
                </div>
              </div>
            </PopoverContent>
          </Popover>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  size="sm"
                  variant="outline"
                  aria-label="Export"
                />
              }
            >
              <Download className="size-4" />{" "}
              <span className="hidden lg:inline">Export</span>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => exportRows("csv")}>
                Export CSV
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => exportRows("json")}>
                Export JSON
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </SlotPortal>

      <span role="status" aria-live="polite" className="sr-only">{status}</span>
      <SlotPortal id={INSIGHTS_RANGE_SLOT}>
        <InsightsRangeChip
          from={filters.from}
          to={filters.to}
          hint="Metrics cover conversations started in this range."
        />
      </SlotPortal>
      {failed && !refreshing && (
        <div className="flex shrink-0 items-center gap-3 px-4 pt-3 text-sm sm:px-6">
          <span aria-hidden className="text-muted-foreground">{status}</span>
          <Button variant="secondary" size="sm" type="button" onClick={() => setAttempt((n) => n + 1)}>
            Retry
          </Button>
        </div>
      )}

      {/* Metric cards */}
      {/* After a failed refresh the numbers are the previous filters': dim
          them until a retry or the next change replaces them. */}
      <div
        aria-busy={refreshing}
        className={`space-y-4 px-4 pt-5 pb-6 transition-opacity sm:px-6 ${
          failed ? "opacity-60" : ""
        }`}
      >
        <StatStrip className="grid-cols-12">
        <StatCard
          title="AI resolution rate"
          value={
            stats.resolutionRate === null
              ? "—"
              : formatPercent(stats.resolutionRate)
          }
          numericValue={stats.resolutionRate ?? undefined}
          suffix="%"
          className="col-span-6 @5xl:col-span-3"
        />
        <StatCard
          title="Answer rating"
          subtitle={`${formatStat(stats.positive)} positive and ${formatStat(stats.negative)} negative`}
          value={
            stats.positive + stats.negative > 0
              ? formatPercent(stats.answerRating)
              : "—"
          }
          numericValue={
            stats.positive + stats.negative > 0 ? stats.answerRating : undefined
          }
          suffix="%"
          className="col-span-6 @5xl:col-span-3"
        />
        <StatCard
          title="Number of conversations"
          value={formatStat(stats.total)}
          numericValue={stats.total}
          className="col-span-6 @5xl:col-span-3"
        />
        <StatCard
          title="Escalated to human"
          value={formatStat(stats.escalated)}
          numericValue={stats.escalated}
          className="col-span-6 @5xl:col-span-3"
        />
        {responseTargets.map(({ title, percent, met, counted }) => (
          <StatCard
            key={title}
            title={title}
            value={percent === null ? "—" : formatPercent(percent)}
            numericValue={percent ?? undefined}
            suffix="%"
            subtitle={`${formatStat(met)} of ${formatStat(counted)} ${counted === 1 ? "request" : "requests"}`}
            className="col-span-6 @5xl:col-span-3"
          />
        ))}
        {/* The two cards the pre-flight makes possible (#956). Both render a
            dash rather than 0% when nothing in the window carried the signal:
            a card reading 0% on a week the shadow did not run would be read as
            a terrible week rather than as no data. */}
        <StatCard
          title="Escalation intent"
          value={
            stats.escalationIntentRate === null
              ? "—"
              : formatPercent(stats.escalationIntentRate)
          }
          numericValue={stats.escalationIntentRate ?? undefined}
          suffix="%"
          subtitle="Requested human support"
          className="col-span-6 @5xl:col-span-3"
        />
        <StatCard
          title="Implicit satisfaction"
          value={
            stats.implicitSatisfaction === null
              ? "—"
              : formatPercent(stats.implicitSatisfaction)
          }
          numericValue={stats.implicitSatisfaction ?? undefined}
          suffix="%"
          subtitle="Unrated conversations that ended well"
          className="col-span-6 @5xl:col-span-3"
        />
        <StatCard
          title="Customer satisfaction"
          value={csatPercent === null ? "—" : formatPercent(csatPercent)}
          numericValue={csatPercent ?? undefined}
          suffix="%"
          subtitle={`${formatStat(csatRatings)} ${csatRatings === 1 ? "rating" : "ratings"}, share of 4 and 5`}
          className="col-span-6 @5xl:col-span-3"
        />

        <StatCard
          title="Languages spoken"
          value={formatStat(stats.languages.length)}
          numericValue={stats.languages.length}
          className="col-span-12 @md:col-span-6 @5xl:col-span-3"
          action={
            <Dialog>
              <DialogTrigger
                render={
                  <button
                    type="button"
                    className="text-sm font-semibold underline underline-offset-4 hover:opacity-70"
                  />
                }
              >
                View breakdown
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Languages Spoken</DialogTitle>
                </DialogHeader>
                <DialogBody>
                  {stats.languages.length === 0 ? (
                    <p className="text-muted-foreground text-sm">
                      No language data in the selected range.
                    </p>
                  ) : (
                    <ul className="space-y-2">
                      {stats.languages.map(([language, count]) => (
                        <li
                          key={language}
                          className="flex items-center justify-between text-sm"
                        >
                          <span className="font-medium">{language}</span>
                          <span className="text-muted-foreground tabular-nums">
                            <RollInText text={formatCount(count)} />{" "}
                            conversation{count === 1 ? "" : "s"}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </DialogBody>
              </DialogContent>
            </Dialog>
          }
        />
        <StatCard
          title="Number of AI answers"
          subtitle={`${formatStat(stats.userMessages)} user messages`}
          value={formatStat(stats.aiAnswers)}
          numericValue={stats.aiAnswers}
          className="col-span-12 @md:col-span-6 @5xl:col-span-3"
        />
        {/* Proactive nudges are counted on their own, never as answers (#546):
            switching proactive flows on must not move the answer KPIs. */}
        <StatCard
          title="Notifications sent"
          subtitle="Proactive messages."
          value={formatStat(stats.notifications)}
          numericValue={stats.notifications}
          className="col-span-12 @md:col-span-6 @5xl:col-span-4"
        />
        <StatCard
          title="Unique users"

          value={formatStat(stats.uniqueUsers)}
          numericValue={stats.uniqueUsers}
          className="col-span-12 @md:col-span-6 @5xl:col-span-4"
        />

        <StatCard
          title="Conversations / user"

          value={formatStat(stats.conversationsPerUser)}
          numericValue={stats.conversationsPerUser}
          decimals={1}
          className="col-span-12 @md:col-span-6 @5xl:col-span-4"
        />
        <StatCard
          title="Answers / conversation"
          value={formatStat(stats.answersPerConversation)}
          numericValue={stats.answersPerConversation}
          decimals={1}
          className="col-span-12 @md:col-span-6 @5xl:col-span-4"
        />
        <StatCard
          title="Questions / conversation"
          subtitle="Messages the Visitor sent in each conversation"
          value={formatStat(questionsPerConversation)}
          numericValue={questionsPerConversation ?? undefined}
          decimals={1}
          className="col-span-12 @md:col-span-6 @5xl:col-span-4"
        />
        <StatCard
          title="Avg. conversation time"
          subtitle="From the start to the last message"
          value={formatDuration(
            avgConversationSeconds === null
              ? null
              : avgConversationSeconds * 1000,
          )}
          className="col-span-12 @md:col-span-6 @5xl:col-span-4"
        />
        </StatStrip>

        <div>
          <ConversationDepthCard
            labels={chart.labels}
            series={chart.series}
            avgConversationSeconds={avgConversationSeconds}
            questionsPerConversation={questionsPerConversation}
          />
        </div>

        {/* Usage, Metrics / Assistants / Channels breakdown */}
        <div>
          <DeferredUsageCard
            labels={chart.labels}
            metrics={chart.series}
            assistants={overview.assistantBreakdown.series}
            channels={overview.channelBreakdown.series}
            defaultVisibleMetrics={["Conversations", "Escalation"]}
            fetchedAt={fetchedAt}
          />
        </div>
      </div>
    </div>
  );
}
