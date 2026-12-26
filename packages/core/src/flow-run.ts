import { connectorAction } from "./connector-catalog";
import { evaluateFlowCondition, flowConditionDefect, isObjectiveFlowCondition, type FlowRoutingContext } from "./flow-conditions";
import type { HttpFlowRequest } from "./http-flow";
import type { Flow, FlowAction, FlowActionSettings, FlowCondition, FlowRunState, FlowRunStep } from "./types";

/**
 * What the steps of a Flow Run say about the whole. A pause wins, because the
 * run is not over; then a failure, even when the Visitor still got a reply.
 */
export function flowRunState(steps: readonly FlowRunStep[], stopped = false): FlowRunState {
  if (steps.some((step) => step.state === "waiting")) return "waiting";
  if (steps.some((step) => step.state === "failed")) return "failed";
  return stopped || steps.some((step) => step.state === "stopped") ? "stopped" : "succeeded";
}

/** The first step that failed, as the row's two summary fields. */
export function flowRunFailure(steps: readonly FlowRunStep[]): { failedAction: string | null; failedMessage: string | null } {
  const failed = steps.find((step) => step.state === "failed");
  return { failedAction: failed?.type ?? null, failedMessage: failed?.detail ?? null };
}

/** What running a step does outside the Conversation. A gate hands the run to someone else. */
export type FlowStepEffect = "none" | "read" | "write" | "gate";

export function flowStepEffect(action: FlowAction, settings: FlowActionSettings = {}): FlowStepEffect {
  switch (action) {
    case "custom_message":
    case "basic_reply":
    case "search_knowledge":
    case "suggest_help_desk":
    case "follow_up_questions":
    case "show_button":
    case "iframe":
    case "notification":
    case "respond":
      return "none";
    // Rules decide here and now. A Visitor's choice hands the run to the Visitor.
    case "branch":
      return settings.branch?.mode === "choice" ? "gate" : "none";
    // Any method: a GET can still have an effect on the other side.
    case "api_request":
    case "send_email":
    case "improvement":
    case "create_task":
      return "write";
    case "connector":
      return connectorAction(settings.connector?.action)?.effect ?? "none";
    case "handover":
    case "human_review":
    case "http_webhook":
    case "wait":
      return "gate";
  }
}

/** One condition's verdict. `conversation_context` has none here: the classifier judges it. */
export interface FlowConditionVerdict {
  id: string;
  kind: FlowCondition["kind"];
  verdict: "matched" | "not_matched" | "not_checked";
  /** Why it was not checked. */
  reason?: "no_url" | "incomplete" | "classifier";
}

export function explainFlowConditions(
  flow: Pick<Flow, "conditions">,
  context: FlowRoutingContext
): FlowConditionVerdict[] {
  return (flow.conditions ?? []).map((condition) => {
    const { id, kind } = condition;
    if (!isObjectiveFlowCondition(condition)) return { id, kind, verdict: "not_checked", reason: "classifier" };
    const verdict = evaluateFlowCondition(condition, context);
    if (verdict !== null) return { id, kind, verdict: verdict ? "matched" : "not_matched" };
    const noUrl = kind === "url" && !context.url && flowConditionDefect(condition) === null;
    return { id, kind, verdict: "not_checked", reason: noUrl ? "no_url" : "incomplete" };
  });
}

/** What a Member types in to test a Flow; each trigger reads its own part. */
export interface FlowTestSample {
  /** User sends a message. */
  message?: string;
  url?: string;
  /** ISO instant the Schedule conditions are read at; now when absent. */
  now?: string;
  /** Time on page. */
  seconds?: number;
  /** On HTTP request. */
  request?: HttpFlowRequest;
}

export interface FlowTestStep {
  /** The step's index, as `FlowRunStep.path`. */
  path: string;
  type: string;
  /** `would_run` is a step with an effect that the test described instead. */
  state: "done" | "would_run" | "failed" | "skipped";
  detail?: string;
  durationMs: number;
  /** The resolved call; header values, credentials and query values are masked. */
  request?: { line: string; headers?: string[]; body?: string; fields?: { name: string; value: string }[] };
}

export interface FlowTestResult {
  routing: {
    /** `direct` is a test that skipped routing. */
    outcome: "matched" | "not_matched" | "outranked" | "before_flows" | "direct";
    /** What answers instead: a Flow's name, FAQ, Escalation or Study Mode. */
    by?: string;
  };
  conditions: FlowConditionVerdict[];
  steps: FlowTestStep[];
  /** What the Visitor would read: reply parts, as a stored message's `content`. */
  reply: unknown[];
  /** What the caller of an HTTP Flow would receive. */
  response: { status: number; headers: Record<string, string>; body: string } | null;
  /** No AI provider: routing used keyword matching. */
  keywordRouting: boolean;
}
