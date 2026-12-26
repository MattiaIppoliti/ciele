import {
  actionAllowedForTrigger,
  branchSettingsIssue,
  chooseBranchPath,
  explainFlowConditions,
  flowActionSteps,
  flowKeywordMatches,
  flowStepEffect,
  waitLabel,
  type BusinessHours,
  type Flow,
  type FlowActionStep,
  type FlowInput,
  type FlowTestResult,
  type FlowTestSample,
  type FlowTestStep,
} from "@agent-hub/core";
import type { ChatReplyPart } from "@agent-hub/agent/client";

import { SAMPLE_NOTE } from "./answers";
import { scriptedAnswer, type DemoAnswer } from "./scripts";

/**
 * The builder's Test button in the public demo. The real test asks a model and
 * can call out, so here the draft on screen is only read: URL, Schedule and
 * Branch rules are really checked, the answer comes from the chat's scripts,
 * and a step with an effect is always described, its switch on or off.
 */
export function demoFlowTest(input: {
  flow: FlowInput;
  sample: FlowTestSample;
  /** The Default behavior takes any message. */
  isDefault?: boolean;
  route: boolean;
  businessHours: BusinessHours[];
}): FlowTestResult {
  const { sample, route, businessHours } = input;
  const flow = {
    name: input.flow.name,
    description: input.flow.description ?? "",
    actions: input.flow.actions ?? [],
    actionSettings: input.flow.actionSettings ?? {},
    customMessage: input.flow.customMessage ?? "",
    conditions: input.flow.conditions ?? [],
  };
  const trigger = input.flow.trigger ?? "message";
  const now = sample.now ? new Date(sample.now) : new Date();
  const message = sample.message?.trim() ?? "";
  const example = flow.conditions
    .flatMap((row) => (row.kind === "conversation_context" ? row.examples : []))
    .find((row) => row.message.trim().toLowerCase() === message.toLowerCase());
  // No classifier here: the Flow's own examples decide, then the words the message shares with it.
  const meant = trigger !== "message" || input.isDefault || (example ? example.shouldTrigger : flowKeywordMatches(message, flow as Flow));
  const conditions = explainFlowConditions(flow, { url: sample.url?.trim() || undefined, now, businessHours }).map((row) =>
    row.reason === "classifier" ? { id: row.id, kind: row.kind, verdict: meant ? ("matched" as const) : ("not_matched" as const) } : row
  );
  const failed = conditions.filter((row) => row.verdict === "not_matched").length;
  const refused = !meant || (input.flow.conditionLogic === "all" ? failed > 0 : failed > 0 && failed === conditions.length);
  const result: FlowTestResult = {
    routing: { outcome: route ? "matched" : "direct" }, conditions, steps: [], reply: [], response: null, keywordRouting: false,
  };
  if (route && refused) return { ...result, routing: { outcome: "not_matched" } };

  const taken: Record<string, string> = {};
  for (const [index, step] of flowActionSteps(flow).entries()) {
    if (!actionAllowedForTrigger(step.action, trigger) || (step.path && taken[step.path.branchId] !== step.path.pathId)) continue;
    const branch = step.action === "branch" && !branchSettingsIssue(step.settings.branch) ? step.settings.branch! : null;
    const path = branch && branch.mode !== "choice" ? chooseBranchPath(branch, { "workflow.message": message }, businessHours, now) : null;
    if (path) taken[step.id] = path.id;
    result.steps.push({ path: String(index), type: step.action, ...outcome(step, path?.label) });
    result.reply.push(...reply(step, message));
    if (step.action === "respond") {
      const { status = 200, bodyTemplate = "" } = step.settings.respond ?? {};
      result.response = { status, headers: { "content-type": "application/json" }, body: bodyTemplate };
    }
    // The Visitor has to choose, or another assistant goes on.
    if (step.action === "handover" || (branch && !path)) break;
  }
  return result;
}

function outcome(step: FlowActionStep, pathLabel: string | undefined): Pick<FlowTestStep, "state" | "detail" | "durationMs"> {
  const { action, settings } = step;
  if (pathLabel) return { state: "done", detail: `Path taken: ${pathLabel}`, durationMs: 1 };
  if (action === "wait" && settings.wait) return { state: "would_run", detail: `Would wait ${waitLabel(settings.wait)}. The test goes on at once.`, durationMs: 1 };
  if (action === "send_email" && settings.send_email?.to) return { state: "would_run", detail: `Would send an email to ${settings.send_email.to}. The demo sends nothing.`, durationMs: 1 };
  if (flowStepEffect(action, settings) !== "none") return { state: "would_run", detail: "The demo contacts no other system.", durationMs: 1 };
  return action === "search_knowledge" || action === "basic_reply"
    ? { state: "done", detail: SAMPLE_NOTE, durationMs: 1840 }
    : { state: "done", durationMs: 2 };
}

/** What the Visitor would read. */
function reply({ action, settings, customMessage }: FlowActionStep, message: string): ChatReplyPart[] {
  switch (action) {
    case "search_knowledge": {
      const answer: Pick<DemoAnswer, "text" | "sources"> = scriptedAnswer("assistant", message) ?? { text: `The answer from your library appears here.\n\n*${SAMPLE_NOTE}*` };
      return [
        { type: "text", action, text: answer.text },
        ...(answer.sources?.length ? [{ type: "sources" as const, action, sources: answer.sources }] : []),
      ];
    }
    case "basic_reply":
      return [{ type: "text", action, text: settings.basic_reply?.message?.trim() || "Hi! How can I help you today?" }];
    case "custom_message":
      return customMessage ? [{ type: "text", action, text: customMessage }] : [];
    case "notification":
      return settings.notification?.content ? [{ type: "notification", action, title: settings.notification.title, content: settings.notification.content }] : [];
    case "suggest_help_desk":
      return [{ type: "help_desk", action, label: "Contact support" }];
    case "show_button":
      return settings.show_button?.label ? [{ type: "help_desk", action: "suggest_help_desk", label: settings.show_button.label }] : [];
    case "follow_up_questions": {
      const questions = settings.follow_up_questions?.questions?.filter(Boolean) ?? [];
      return [{ type: "follow_ups", action, questions: questions.length ? questions : ["How do I change plan?", "Talk to a person"] }];
    }
    case "branch":
      return settings.branch?.mode === "choice" && settings.branch.question
        ? [{ type: "text", action: "custom_message", text: `${settings.branch.question}\n\n${settings.branch.paths.map((path) => `- ${path.label}`).join("\n")}` }]
        : [];
    default:
      return [];
  }
}
