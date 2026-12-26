import {
  connectorAction,
  flowStepEffect,
  isHttpTrigger,
  isProactiveTrigger,
  type Flow,
  type FlowCondition,
  type FlowConditionVerdict,
  type FlowInput,
  type FlowTestResult,
  type FlowTestSample,
  type FlowTestStep,
} from "@agent-hub/core";
import type { ChatReplyPart } from "@agent-hub/agent/client";
import { draftActionSteps } from "@/lib/flow-action-editor";
import { FLOW_ACTIONS } from "@/lib/flow-actions";
import { actionConfigured, flowDraftStatus, flowSavePayload, type FlowDraft } from "@/lib/flow-editor";

/** What the Test dialog sends and how it words the answer. */

/** The sample as the fields hold it: every value is text. */
export interface TestSampleFields {
  message: string;
  url: string;
  /** Wall clock, `YYYY-MM-DDTHH:mm`, in the browser's zone. */
  now: string;
  seconds: string;
  method: string;
  query: string;
  headers: string;
  body: string;
}

const pad = (value: number) => String(value).padStart(2, "0");

export function localWallClock(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function initialSample(draft: FlowDraft, now: Date): TestSampleFields {
  const example = draft.conditions
    .flatMap((condition) => (condition.kind === "conversation_context" ? condition.examples : []))
    .find((candidate) => candidate.shouldTrigger && candidate.message.trim());
  return {
    message: example?.message ?? "",
    url: "",
    now: localWallClock(now),
    seconds: String(draft.dwell.minutes * 60 + draft.dwell.seconds),
    method: draft.httpMethods[0] ?? "POST",
    query: "",
    headers: "",
    body: "",
  };
}

/** `Name: value` lines; a line without a name or a colon is ignored. */
export function parseHeaderLines(text: string): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const colon = line.indexOf(":");
    const name = line.slice(0, Math.max(0, colon)).trim().toLowerCase();
    if (name) headers[name] = line.slice(colon + 1).trim();
  }
  return headers;
}

export function samplePayload(draft: FlowDraft, fields: TestSampleFields): FlowTestSample {
  const url = fields.url.trim();
  if (draft.trigger && isHttpTrigger(draft.trigger)) {
    return {
      request: {
        method: fields.method,
        body: fields.body,
        query: Object.fromEntries(new URLSearchParams(fields.query.trim().replace(/^\?/, ""))),
        headers: parseHeaderLines(fields.headers),
      },
    };
  }
  if (draft.trigger && isProactiveTrigger(draft.trigger)) {
    return { ...(url ? { url } : {}), ...(draft.trigger === "time_on_page" ? { seconds: Math.max(0, Number(fields.seconds) || 0) } : {}) };
  }
  // The runtime makes the event from the catalogue's example values.
  if (draft.trigger === "internal_event") return {};
  const now = new Date(fields.now);
  return {
    message: fields.message,
    ...(url ? { url } : {}),
    ...(Number.isNaN(now.getTime()) ? {} : { now: now.toISOString() }),
  };
}

/** The draft as an operation takes it. The schema needs a name. */
export function testFlowInput(draft: FlowDraft, flow: Pick<Flow, "description"> | null): FlowInput {
  return { name: draft.name.trim() || "Untitled flow", ...flowSavePayload(draft, flow) };
}

export interface EffectSwitch {
  path: string;
  label: string;
}

/** One switch per configured step with an effect, in the order they run. */
export function effectSwitches(draft: FlowDraft): EffectSwitch[] {
  return draftActionSteps(draft).flatMap((step, index) => {
    const { action, settings } = step;
    if (flowStepEffect(action, settings) !== "write" || !actionConfigured(action, settings, step.customMessage ?? "")) return [];
    const label = FLOW_ACTIONS[action].label;
    const what =
      action === "send_email" ? `${label} to ${settings.send_email?.to?.trim()}`
      : action === "api_request" ? `${label} to ${requestTarget(settings.api_request?.url)}`
      : action === "connector" ? `${label}, ${connectorAction(settings.connector?.action)?.title ?? "action"}`
      : label;
    return [{ path: String(index), label: `Really run: ${what}` }];
  });
}

function requestTarget(url: string | undefined): string {
  try {
    return new URL((url ?? "").replace(/\{\{[^}]+\}\}/g, "x")).host;
  } catch {
    return "the described operation";
  }
}

export function runButtonLabel(turnedOn: number, pending: boolean): string {
  if (pending) return "Testing…";
  if (turnedOn === 0) return "Run test";
  return `Run test and ${turnedOn} ${turnedOn === 1 ? "action" : "actions"}`;
}

/** Why this draft cannot be tested, or null. A step with missing settings can be. */
export function testBlockedHint(draft: FlowDraft, isDefaultFlow: boolean): string | null {
  const status = flowDraftStatus(draft, { isDefaultFlow, isEdit: true });
  if (!status.dwellOk) return "Set how long the user must stay on the page";
  if (status.eventIssue) return status.eventIssue;
  if (!status.triggerOk) return "Set a trigger first";
  if (!isDefaultFlow && draft.actions.length === 0) return "Add a response action first";
  if (!status.actionsMatchTrigger || draft.actions.length > 20) return status.disabledHint;
  if (!status.conditionsOk) return "Complete every condition you added";
  return null;
}

export function routingText(routing: FlowTestResult["routing"], trigger: FlowDraft["trigger"]): string {
  switch (routing.outcome) {
    case "matched":
      return "Matched";
    case "direct":
      return "Not checked. The steps ran anyway.";
    case "outranked":
      return `Matched, but ${routing.by} is higher in the list`;
    case "before_flows":
      return `Answered before flows by ${routing.by}`;
    case "not_matched":
      if (trigger === "http_request") return "Not matched. The flow does not accept this method.";
      if (trigger === "time_on_page") return "Not matched. The Visitor left the page too early.";
      return routing.by ? `Not matched. ${routing.by} answers this message.` : "Not matched";
  }
}

const VERDICT: Record<FlowConditionVerdict["verdict"], string> = {
  matched: "Matched",
  not_matched: "Not matched",
  not_checked: "Not checked",
};

export function conditionRows(
  verdicts: readonly FlowConditionVerdict[],
  conditions: readonly FlowCondition[]
): { id: string; label: string; text: string }[] {
  return verdicts.map(({ id, verdict, reason }) => {
    const condition = conditions.find((candidate) => candidate.id === id);
    const label =
      condition?.kind === "url" ? `URL ${condition.operator} ${condition.value}`
      : condition?.kind === "schedule" ? "Schedule"
      : (condition?.description ?? "Condition");
    return { id, label, text: verdict === "not_checked" && reason === "no_url" ? "Not checked, no page URL given" : VERDICT[verdict] };
  });
}

export const TEST_STEP_LABELS: Record<FlowTestStep["state"], string> = {
  done: "Done",
  would_run: "Would run",
  failed: "Failed",
  skipped: "Skipped",
};

/** The reply as lines: Visitor text as Markdown, every other part named. */
export function replyLines(reply: readonly unknown[]): { kind: "text" | "note"; text: string }[] {
  return (reply as ChatReplyPart[]).flatMap((part): { kind: "text" | "note"; text: string }[] => {
    switch (part.type) {
      case "text":
        return [{ kind: "text", text: part.text }];
      case "notification":
        return [{ kind: "text", text: part.title ? `**${part.title}**\n\n${part.content}` : part.content }];
      case "clarify":
        return [{ kind: "text", text: part.question }];
      case "button":
      case "help_desk":
        return [{ kind: "note", text: `Button: ${part.label}` }];
      case "follow_ups":
        return [{ kind: "note", text: `Follow-up questions: ${part.questions.join(" · ")}` }];
      case "iframe":
        return [{ kind: "note", text: `Iframe: ${part.url}` }];
      case "sources":
        return [{ kind: "note", text: `Sources: ${part.sources.map((source) => source.conceptTitle).join(", ")}` }];
      case "component":
        return [{ kind: "note", text: "An interactive block" }];
      default:
        return [];
    }
  });
}
