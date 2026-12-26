import { connectorAction } from "./connector-catalog";
import { flowActionSteps } from "./flow-actions";
import { samePath } from "./flow-paths";
import type { FlowAction, FlowActionSettings, FlowActionStep } from "./types";

/**
 * Human review before a Connector write (#841).
 *
 * The Flows Agent drafts Flows, and a Flow that writes into another system
 * through a Connector is one a person should approve before it runs. The
 * ticket asks for that as a default the agent applies. A sentence in the
 * agent's persona is not a default: a model can be talked out of prose. This
 * is the rule as a function, applied to every draft and proposal the agent
 * hands back, so the gate is there whatever the model was asked.
 *
 * A read action needs no gate. A Connector whose action is not yet chosen is
 * treated as a write, because the catalogue says write actions default to
 * review and an unchosen one may become either.
 */
export function withReviewBeforeConnectorWrites(
  actions: readonly FlowAction[],
  settings: FlowActionSettings | undefined
): FlowAction[] {
  return withReviewBeforeConnectorWriteSteps(actions, settings).actions;
}

/**
 * Keeps independently configured instances aligned when an agent adds the gate.
 *
 * A review covers the writes after it in its own Path, and one outside every
 * Path covers all that follow. One in a sibling Path covers nothing here.
 */
export function withReviewBeforeConnectorWriteSteps(
  actions: readonly FlowAction[],
  settings: FlowActionSettings | undefined
): { actions: FlowAction[]; actionSettings: FlowActionSettings | undefined } {
  const steps = flowActionSteps({ actions: [...actions], actionSettings: settings ?? {}, customMessage: "" });
  const isWrite = (step: FlowActionStep) =>
    step.action === "connector" && connectorAction(step.settings.connector?.action)?.effect !== "read";
  let changed = false;
  for (;;) {
    const index = steps.findIndex((write, at) => isWrite(write) && !steps.slice(0, at).some((step) =>
      step.action === "human_review" && (!step.path || samePath(step.path, write.path))));
    if (index < 0) break;
    changed = true;
    const path = steps[index]!.path;
    // Move one existing gate, preserving its configuration and any other copied gates.
    const existing = steps.findIndex((step) => step.action === "human_review" && samePath(step.path, path));
    if (existing >= 0) {
      steps.splice(index, 0, ...steps.splice(existing, 1));
      continue;
    }
    let id = "action:human_review";
    for (let suffix = 1; steps.some((step) => step.id === id); suffix += 1) id = `action:human_review:${suffix}`;
    steps.splice(index, 0, {
      id,
      action: "human_review",
      settings: settings?.human_review ? { human_review: settings.human_review } : {},
      ...(path ? { path } : {}),
    });
  }
  if (!changed) return { actions: [...actions], actionSettings: settings };
  return {
    actions: steps.map((step) => step.action),
    actionSettings: settings?.steps ? { ...settings, steps } : settings,
  };
}
