"use client";

import Link from "next/link";
import { Fragment, useState } from "react";
import { ChevronDown, ChevronLeft } from "lucide-react";
import type { FlowRun, FlowRunState, FlowRunStepState } from "@agent-hub/core";
import { Button } from "@agent-hub/ui";
import { useDates } from "@/components/date-format-provider";
import { RollInText } from "@/components/motion/roll-in-text";
import {
  Table,
  TableBody,
  TableCard,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  FLOW_RUNS_FILTERS,
  FLOW_STEP_STATE_LABELS,
  flowRunResult,
  flowRunTrigger,
  flowRunsQuery,
  flowStepLabel,
  formatRunDuration,
  type FlowRunsView,
} from "@/lib/flow-runs-view";
import { cn } from "@/lib/utils";

const TONE: Record<FlowRunState | FlowRunStepState, string> = {
  succeeded: "text-foreground",
  failed: "text-destructive",
  waiting: "text-amber-600",
  stopped: "text-muted-foreground",
  skipped: "text-muted-foreground",
};

/** The recorded runs of one Flow. The filter and the page live in the URL. */
export function FlowRunsTable({
  runs,
  hasMore,
  view,
  flowHref,
  canOpenConversation,
}: {
  runs: FlowRun[];
  hasMore: boolean;
  view: FlowRunsView;
  flowHref: string;
  /** Reading runs needs `flows:view`; the Conversation behind one needs `inbox:view`. */
  canOpenConversation: boolean;
}) {
  const dates = useDates();
  const [open, setOpen] = useState<string | null>(null);
  const href = (next: Partial<FlowRunsView>) => `${flowHref}/runs${flowRunsQuery({ ...view, ...next })}`;
  const filtered = view.filter !== "all" || view.page > 1;

  return (
    <div className="mt-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Filter runs" className="border-input flex items-center rounded-lg border p-0.5">
          {FLOW_RUNS_FILTERS.map((filter) => (
            <Link
              key={filter.value}
              href={href({ filter: filter.value, page: 1 })}
              replace
              scroll={false}
              aria-current={view.filter === filter.value ? "true" : undefined}
              className={cn(
                "press-control rounded-md px-3 py-1 text-sm font-medium transition-colors",
                view.filter === filter.value
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              {filter.label}
            </Link>
          ))}
        </nav>
        <Link
          href={flowHref}
          className="text-muted-foreground press-text flex items-center gap-1 text-sm font-medium hover:opacity-70"
        >
          <ChevronLeft className="size-4" aria-hidden /> Back to the flow
        </Link>
      </div>

      <TableCard>
        <Table empty={runs.length === 0}>
          <TableHeader>
            <TableRow>
              <TableHead>When</TableHead>
              <TableHead>Trigger</TableHead>
              <TableHead>Result</TableHead>
              <TableHead>Duration</TableHead>
              <TableHead>Conversation</TableHead>
              <TableHead className="w-12">
                <span className="sr-only">Steps</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {runs.length === 0 && (
              <TableRow>
                <TableCell colSpan={6} className="text-muted-foreground py-10 text-center whitespace-normal">
                  {filtered
                    ? "No runs match this filter."
                    : "No runs yet. Runs appear here when Visitors or other systems use the published flow."}
                </TableCell>
              </TableRow>
            )}
            {runs.map((run) => {
              const expanded = open === run.id;
              const when = dates.dateTime(run.createdAt);
              return (
                <Fragment key={run.id}>
                  <TableRow>
                    <TableCell className="whitespace-nowrap tabular-nums">
                      <RollInText text={when} />
                    </TableCell>
                    <TableCell>{flowRunTrigger(run)}</TableCell>
                    <TableCell className={cn("font-medium", TONE[run.state])}>
                      {flowRunResult(run)}
                      {run.status !== null && (
                        <span className="text-muted-foreground ml-2 font-mono text-xs font-normal">
                          {run.method} {run.status}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="tabular-nums">{formatRunDuration(run.durationMs)}</TableCell>
                    <TableCell>
                      {!run.conversationId ? (
                        <span className="text-muted-foreground">None</span>
                      ) : canOpenConversation ? (
                        <Link
                          href={`/inbox?conversation=${encodeURIComponent(run.conversationId)}`}
                          className="press-text underline underline-offset-4"
                        >
                          Open
                        </Link>
                      ) : (
                        <span className="text-muted-foreground">No access</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-expanded={expanded}
                        aria-label={`Steps of the run from ${when}`}
                        onClick={() => setOpen(expanded ? null : run.id)}
                      >
                        <ChevronDown className={cn("size-4 transition-transform", expanded && "rotate-180")} />
                      </Button>
                    </TableCell>
                  </TableRow>
                  {expanded && (
                    <TableRow>
                      <TableCell colSpan={6} className="bg-muted/30 whitespace-normal">
                        <RunSteps run={run} />
                      </TableCell>
                    </TableRow>
                  )}
                </Fragment>
              );
            })}
          </TableBody>
        </Table>
      </TableCard>

      {(view.page > 1 || hasMore) && (
        <div className="flex items-center justify-end gap-2">
          {view.page > 1 && (
            <Button variant="outline" size="sm" nativeButton={false} render={<Link href={href({ page: view.page - 1 })} />}>
              Newer
            </Button>
          )}
          {hasMore && (
            <Button variant="outline" size="sm" nativeButton={false} render={<Link href={href({ page: view.page + 1 })} />}>
              Older
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function RunSteps({ run }: { run: FlowRun }) {
  // An HTTP run recorded before steps were kept has only the action names.
  if (run.steps.length === 0) {
    return (
      <p className="text-muted-foreground py-1 text-sm">
        {run.ran.length > 0 ? run.ran.map(flowStepLabel).join(", ") : "No steps ran."}
        {run.failedMessage && ` ${run.failedMessage}`}
      </p>
    );
  }
  return (
    <ol className="divide-y text-sm">
      {run.steps.map((step, index) => (
        <li key={`${step.path}:${index}`} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-2">
          <span className="font-medium">{flowStepLabel(step.type)}</span>
          <span className={cn("text-xs font-medium", TONE[step.state])}>{FLOW_STEP_STATE_LABELS[step.state]}</span>
          <span className="text-muted-foreground ml-auto text-xs tabular-nums">{formatRunDuration(step.durationMs)}</span>
          {step.detail && <span className="text-muted-foreground w-full break-words">{step.detail}</span>}
        </li>
      ))}
    </ol>
  );
}
