import type { FlowRun, FlowRunState, FlowRunStepState } from "@agent-hub/core";
import { FLOW_EVENT_LABELS, isFlowEventType } from "@agent-hub/core";
import { FLOW_ACTIONS, FLOW_TRIGGER_LABELS } from "@/lib/flow-actions";

/** What the Runs page reads from its URL and how it words a run. */

export const FLOW_RUNS_PAGE_SIZE = 50;

export type FlowRunsFilter = "all" | Extract<FlowRunState, "failed" | "waiting">;
export const FLOW_RUNS_FILTERS: { value: FlowRunsFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "failed", label: "Failed" },
  { value: "waiting", label: "Waiting" },
];

export interface FlowRunsView {
  filter: FlowRunsFilter;
  /** 1-based. */
  page: number;
}

export function parseFlowRunsView(params: Record<string, string | string[] | undefined>): FlowRunsView {
  const filter = FLOW_RUNS_FILTERS.find((option) => option.value === params.state)?.value ?? "all";
  const page = Number(params.page);
  return { filter, page: Number.isInteger(page) && page > 1 ? Math.min(page, 10_000) : 1 };
}

export function flowRunsQuery({ filter, page }: FlowRunsView): string {
  const params = new URLSearchParams();
  if (filter !== "all") params.set("state", filter);
  if (page > 1) params.set("page", String(page));
  const query = params.toString();
  return query ? `?${query}` : "";
}

export function flowStepLabel(type: string): string {
  // The row a pause left when it was closed before its own run was written.
  if (type === "gate_closed") return "Pause";
  return (FLOW_ACTIONS as Record<string, { label: string } | undefined>)[type]?.label ?? type;
}

export const FLOW_STEP_STATE_LABELS: Record<FlowRunStepState, string> = {
  succeeded: "Done",
  failed: "Failed",
  skipped: "Skipped",
  waiting: "Waiting",
  stopped: "Stopped",
};

/** What started a run. An event run names its event. */
export function flowRunTrigger(run: Pick<FlowRun, "trigger" | "eventType">): string {
  return isFlowEventType(run.eventType) ? FLOW_EVENT_LABELS[run.eventType] : (FLOW_TRIGGER_LABELS[run.trigger] ?? run.trigger);
}

export function flowRunResult(run: Pick<FlowRun, "state" | "steps" | "failedAction">): string {
  switch (run.state) {
    case "succeeded":
      return "Completed";
    case "stopped":
      return "Stopped";
    case "waiting": {
      const gate = run.steps.find((step) => step.state === "waiting")?.type;
      if (gate === "http_webhook") return "Waiting for callback";
      if (gate === "wait") return "Waiting";
      return gate === "branch" ? "Waiting for the Visitor" : "Waiting for review";
    }
    case "failed":
      return run.failedAction ? `Failed at ${flowStepLabel(run.failedAction)}` : "Failed";
  }
}

export function formatRunDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
}
