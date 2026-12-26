import {
  DEFAULT_WAIT,
  flowActionSteps,
  groupFlowSteps,
  samePath,
  type BranchSettings,
  type FlowAction,
  type FlowActionStep,
  type FlowActionStepSettings,
  type FlowStepPath,
} from "@agent-hub/core";
import type { FlowDraft } from "./flow-editor";

/** Legacy flows acquire occurrence IDs only when an edit needs independent copies. */
export function draftActionSteps(draft: Pick<FlowDraft, "actions" | "settings" | "customMessage">): FlowActionStep[] {
  return flowActionSteps({ actions: draft.actions, actionSettings: draft.settings, customMessage: draft.customMessage });
}

function hasSettings(action: FlowAction): action is keyof FlowActionStepSettings {
  return action !== "custom_message" && action !== "improvement" && action !== "suggest_help_desk";
}

/** Keep the legacy fields useful to callers that read the first action of a type. */
function withSteps(draft: FlowDraft, ungrouped: FlowActionStep[]): FlowDraft {
  const steps = groupFlowSteps(ungrouped);
  let settings = { ...draft.settings, steps };
  const seen = new Set<FlowAction>();
  for (const step of steps) {
    if (seen.has(step.action)) continue;
    seen.add(step.action);
    if (hasSettings(step.action)) settings = { ...settings, [step.action]: step.settings[step.action] };
  }
  return {
    ...draft,
    actions: steps.map((step) => step.action),
    settings,
    customMessage: steps.find((step) => step.action === "custom_message")?.customMessage ?? draft.customMessage,
  };
}

/** Deep copy the complete configuration, including nested headers, buttons and inputs. */
export function duplicateActionStep(draft: FlowDraft, id: string, copyId: string): FlowDraft {
  if (draft.actions.length >= 20) return draft;
  const steps = draftActionSteps(draft);
  const index = steps.findIndex((step) => step.id === id);
  const source = steps[index];
  if (!source || steps.some((step) => step.id === copyId)) return draft;
  const copyOf = (step: FlowActionStep, stepId: string) => ({
    ...structuredClone(step),
    id: stepId,
    copiedFromId: step.copiedFromId ?? step.id,
  });
  const inside = steps
    .filter((step) => step.path?.branchId === id)
    .map((step, at) => ({ ...copyOf(step, `${copyId}:${at + 1}`), path: { ...step.path!, branchId: copyId } }));
  if (steps.length + 1 + inside.length > 20) return draft;
  return withSteps(draft, [...steps.slice(0, index + 1), copyOf(source, copyId), ...inside, ...steps.slice(index + 1)]);
}

/** The steps that share a Path, or the ones every Path runs. */
export function siblingSteps(steps: readonly FlowActionStep[], path?: FlowStepPath): FlowActionStep[] {
  return steps.filter((step) => samePath(step.path, path));
}

/** Move one occurrence among the steps of its own Path, leaving its equally typed neighbours intact. */
export function moveActionStep(draft: FlowDraft, id: string, to: number): FlowDraft {
  const steps = draftActionSteps(draft);
  const step = steps.find((candidate) => candidate.id === id);
  if (!step) return draft;
  const siblings = siblingSteps(steps, step.path).filter((candidate) => candidate.id !== id);
  siblings.splice(Math.max(0, Math.min(to, siblings.length)), 0, step);
  const ordered = steps.map((candidate) => (samePath(candidate.path, step.path) ? siblings.shift()! : candidate));
  return draft.settings.steps ? withSteps(draft, ordered) : { ...draft, actions: ordered.map((item) => item.action) };
}

/** Removing a Branch removes the steps in its Paths too. */
export function removeActionStep(draft: FlowDraft, id: string): FlowDraft {
  const remaining = draftActionSteps(draft).filter((step) => step.id !== id && step.path?.branchId !== id);
  return draft.settings.steps ? withSteps(draft, remaining) : { ...draft, actions: remaining.map((step) => step.action) };
}

/** Catalogue and agent edits preserve existing occurrences in their new order. */
export function replaceDraftActions(draft: FlowDraft, actions: FlowAction[]): FlowDraft {
  if (!draft.settings.steps) return { ...draft, actions };
  const remaining = [...draftActionSteps(draft)];
  const used = new Set(remaining.map((step) => step.id));
  const steps = actions.map((action, index) => {
    const existing = remaining.findIndex((step) => step.action === action);
    if (existing !== -1) return remaining.splice(existing, 1)[0]!;
    let id = `action:${action}`;
    for (let suffix = index; used.has(id); suffix += 1) id = `action:${action}:${suffix}`;
    used.add(id);
    return { id, action, settings: hasSettings(action) ? { [action]: draft.settings[action] } : {}, customMessage: draft.customMessage };
  });
  return withSteps(draft, steps);
}

/** The id the next step of this action gets, so a caller can select it. */
export function nextStepId(draft: FlowDraft, action: FlowAction): string {
  const used = new Set(draftActionSteps(draft).map((step) => step.id));
  let id = `action:${action}`;
  for (let suffix = 1; used.has(id); suffix += 1) id = `action:${action}:${suffix}`;
  return id;
}

/** One empty rule, so the first thing to do is visible. */
export function newBranchSettings(): BranchSettings {
  return { paths: [newBranchPath([])] };
}

export function newBranchPath(existing: readonly { id: string; label: string }[]): BranchSettings["paths"][number] {
  let number = existing.length + 1;
  while (existing.some((path) => path.id === `path-${number}` || path.label === `Path ${number}`)) number += 1;
  return {
    id: `path-${number}`,
    label: `Path ${number}`,
    logic: "all",
    rules: [{ id: "rule-1", kind: "value", variable: "", operator: "is", value: "" }],
  };
}

/** `index` counts the steps of the same Path. An action joins a Path once; a copy is explicit. */
export function insertDraftAction(draft: FlowDraft, action: FlowAction, index = draft.actions.length, path?: FlowStepPath): FlowDraft {
  const steps = draftActionSteps(draft);
  const siblings = siblingSteps(steps, path);
  if (siblings.some((step) => step.action === action) || (path && action === "branch")) return draft;
  const at = Math.max(0, Math.min(index, siblings.length));
  if (!draft.settings.steps && action !== "branch" && action !== "wait") {
    return { ...draft, actions: [...draft.actions.slice(0, at), action, ...draft.actions.slice(at)] };
  }
  // The first step of its kind takes up settings a removed one left behind.
  const first = !draft.actions.includes(action);
  const settings: FlowActionStepSettings =
    action === "branch"
      ? { branch: newBranchSettings() }
      : action === "wait"
        ? { wait: { ...((first && draft.settings.wait) || DEFAULT_WAIT) } }
        : first && hasSettings(action)
          ? { [action]: draft.settings[action] }
          : {};
  const step: FlowActionStep = {
    id: nextStepId(draft, action),
    action,
    settings,
    customMessage: first ? draft.customMessage : "",
    ...(path && { path }),
  };
  const before = siblings[at];
  const flat = before ? steps.indexOf(before) : steps.length;
  return withSteps(draft, [...steps.slice(0, flat), step, ...steps.slice(flat)]);
}

/** Put a step at the end of a Path, or behind its Branch so every Path runs it. */
export function setStepPath(draft: FlowDraft, id: string, path?: FlowStepPath): FlowDraft {
  const steps = draftActionSteps(draft);
  const step = steps.find((candidate) => candidate.id === id);
  if (!step || step.action === "branch" || samePath(step.path, path)) return draft;
  const { path: from, ...shared } = step;
  const rest = steps.filter((candidate) => candidate.id !== id);
  if (path) return withSteps(draft, [...rest, { ...shared, path }]);
  const behind = rest.findIndex((candidate) => candidate.id === from?.branchId) + 1;
  return withSteps(draft, [...rest.slice(0, behind), shared, ...rest.slice(behind)]);
}

/** Remove one Path of a Branch and the steps in it. */
export function removeBranchPath(draft: FlowDraft, branchId: string, pathId: string): FlowDraft {
  return withSteps(
    draft,
    draftActionSteps(draft)
      .filter((step) => !samePath(step.path, { branchId, pathId }))
      .map((step) =>
        step.id === branchId && step.settings.branch
          ? {
              ...step,
              settings: {
                ...step.settings,
                branch: { ...step.settings.branch, paths: step.settings.branch.paths.filter((path) => path.id !== pathId) },
              },
            }
          : step
      )
  );
}

export function patchDraftActionSettings<K extends keyof FlowActionStepSettings>(
  draft: FlowDraft, key: K, patch: NonNullable<FlowActionStepSettings[K]>, id?: string
): FlowDraft {
  if (!draft.settings.steps) return { ...draft, settings: { ...draft.settings, [key]: { ...draft.settings[key], ...patch } } };
  const target = id ?? draftActionSteps(draft).find((step) => step.action === key)?.id;
  return withSteps(draft, draftActionSteps(draft).map((step) => step.id === target
    ? { ...step, settings: { ...step.settings, [key]: { ...step.settings[key], ...patch } } }
    : step));
}

export function patchDraftCustomMessage(draft: FlowDraft, message: string, id?: string): FlowDraft {
  if (!draft.settings.steps) return { ...draft, customMessage: message };
  const target = id ?? draftActionSteps(draft).find((step) => step.action === "custom_message")?.id;
  return withSteps(draft, draftActionSteps(draft).map((step) => step.id === target ? { ...step, customMessage: message } : step));
}
