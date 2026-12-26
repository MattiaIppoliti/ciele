import { businessHoursAt } from "./business-hours";
import { flowActionSteps } from "./flow-actions";
import { MAX_FLOW_WAITS, waitSettingsIssue } from "./flow-wait";
import { flowTriggerKind } from "./http-flow";
import type {
  BranchOperator,
  BranchPath,
  BranchRule,
  BranchSettings,
  BusinessHours,
  Flow,
  FlowActionStep,
  FlowStepPath,
  FlowTrigger,
} from "./types";

/**
 * Branches in a Flow: which Path runs, and what a Flow with a Branch must look
 * like.
 *
 * The step list stays flat. A step inside a Path names it in `path`, and the
 * steps of a Branch follow it directly, grouped by Path. A step whose Branch
 * has not decided, or does not exist, never runs: a broken Flow does less, not
 * everything.
 */

/** The Path that runs when no rule matches. */
export const OTHERWISE_PATH_ID = "else";
export const OTHERWISE_LABEL = "Otherwise";
export const MAX_BRANCH_PATHS = 4;
export const MAX_PATH_RULES = 5;

export const BRANCH_OPERATORS = [
  "is",
  "is_not",
  "contains",
  "not_contains",
  "greater_than",
  "less_than",
  "has_value",
  "is_empty",
] as const satisfies readonly BranchOperator[];

/** Branch step id to the Path it took. */
export type TakenPaths = Record<string, string>;

type PathFlow = Pick<Flow, "actions" | "actionSettings" | "customMessage">;

export function branchOperatorNeedsValue(operator: BranchOperator): boolean {
  return operator !== "has_value" && operator !== "is_empty";
}

/** The Paths a step can belong to, with Otherwise last. A Visitor's choice has no Otherwise. */
export function branchPathOptions(settings: BranchSettings | undefined): Pick<BranchPath, "id" | "label">[] {
  const paths = (settings?.paths ?? []).map(({ id, label }) => ({ id, label }));
  if (settings?.mode === "choice") return paths;
  return [...paths, { id: OTHERWISE_PATH_ID, label: OTHERWISE_LABEL }];
}

export function samePath(a: FlowStepPath | undefined, b: FlowStepPath | undefined): boolean {
  return a?.branchId === b?.branchId && a?.pathId === b?.pathId;
}

/** Whether a step runs, given the Paths taken so far. */
export function stepRuns(step: Pick<FlowActionStep, "path"> | undefined, taken: TakenPaths): boolean {
  return !step?.path || taken[step.path.branchId] === step.path.pathId;
}

/** The first step after `index` that will run. */
export function nextRunningStep(steps: readonly FlowActionStep[], index: number, taken: TakenPaths): number | null {
  const next = steps.findIndex((step, at) => at > index && stepRuns(step, taken));
  return next === -1 ? null : next;
}

/** `{{user.name}}`, `user.name` and ` user.name ` name the same value. */
export function branchVariableName(variable: string): string {
  return variable.trim().replace(/^\{\{\s*/, "").replace(/\s*\}\}$/, "");
}

const text = (value: string | undefined): string => (value ?? "").trim().toLowerCase();

/** Two labels that differ only in case or spaces are one label. */
const labelKey = (label: string): string => text(label).replace(/\s+/g, " ");

function numeric(value: string | undefined): number | null {
  const trimmed = (value ?? "").trim();
  const parsed = trimmed ? Number(trimmed) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : null;
}

function ruleComplete(rule: BranchRule): boolean {
  if (rule.kind === "business_hours") return Boolean(rule.businessHoursId);
  return Boolean(branchVariableName(rule.variable)) && (!branchOperatorNeedsValue(rule.operator) || Boolean(rule.value?.trim()));
}

function ruleMatches(
  rule: BranchRule,
  values: Readonly<Record<string, string>>,
  calendars: readonly BusinessHours[],
  now: Date
): boolean {
  if (!ruleComplete(rule)) return false;
  if (rule.kind === "business_hours") {
    // A calendar that is gone is neither open nor closed.
    const calendar = calendars.find((candidate) => candidate.id === rule.businessHoursId);
    return calendar ? businessHoursAt(calendar, now).available === (rule.match === "open") : false;
  }
  const name = branchVariableName(rule.variable);
  const raw = Object.hasOwn(values, name) ? values[name] : undefined;
  const actual = text(raw);
  const expected = text(rule.value);
  switch (rule.operator) {
    case "is":
      return actual === expected;
    case "is_not":
      return actual !== expected;
    case "contains":
      return actual.includes(expected);
    case "not_contains":
      return !actual.includes(expected);
    case "has_value":
      return actual !== "";
    case "is_empty":
      return actual === "";
    case "greater_than":
    case "less_than": {
      const left = numeric(raw);
      const right = numeric(rule.value);
      if (left === null || right === null) return false;
      return rule.operator === "greater_than" ? left > right : left < right;
    }
  }
}

/** The first Path whose rules match, or Otherwise. */
export function chooseBranchPath(
  settings: BranchSettings,
  values: Readonly<Record<string, string>>,
  calendars: readonly BusinessHours[],
  now: Date
): Pick<BranchPath, "id" | "label"> {
  const matched = settings.paths.find((path) => {
    const rules = path.rules ?? [];
    if (rules.length === 0) return false;
    const matches = (rule: BranchRule) => ruleMatches(rule, values, calendars, now);
    return path.logic === "any" ? rules.some(matches) : rules.every(matches);
  });
  return matched ?? { id: OTHERWISE_PATH_ID, label: OTHERWISE_LABEL };
}

/** The Path whose button the Visitor clicked, or whose label they typed. */
export function chosenBranchPath(settings: BranchSettings | undefined, message: string): Pick<BranchPath, "id" | "label"> | null {
  return settings?.paths.find((path) => labelKey(path.label) === labelKey(message)) ?? null;
}

/** What stops one Branch from running, or null. */
export function branchSettingsIssue(settings: BranchSettings | undefined): string | null {
  const paths = settings?.paths ?? [];
  if (paths.length === 0) return "Add a path to the branch.";
  if (paths.length > MAX_BRANCH_PATHS) return `Use at most ${MAX_BRANCH_PATHS} paths.`;
  if (paths.some((path) => !path.label.trim())) return "Give each path a name.";
  if (new Set(paths.map((path) => labelKey(path.label))).size !== paths.length) return "Give each path a different name.";
  const choice = settings?.mode === "choice";
  if (choice && !settings?.question?.trim()) return "Write the question to ask.";
  if (choice && paths.length < 2) return "Add at least two paths to choose from.";
  if (new Set(paths.map((path) => path.id)).size !== paths.length || paths.some((path) => path.id === OTHERWISE_PATH_ID)) {
    return "Give each path a different id.";
  }
  for (const path of choice ? [] : paths) {
    const rules = path.rules ?? [];
    if (rules.length === 0) return `Add at least one rule to ${path.label.trim()}.`;
    if (rules.length > MAX_PATH_RULES) return `Use at most ${MAX_PATH_RULES} rules in ${path.label.trim()}.`;
    if (!rules.every(ruleComplete)) return `Complete every rule in ${path.label.trim()}.`;
  }
  return null;
}

/**
 * What is wrong with the Paths and the waits of a Flow, or null. Asked when a Flow is saved,
 * drafted by the Flows Agent and published, so all of them refuse the same one.
 */
export function flowPathIssue(flow: PathFlow, trigger: FlowTrigger): string | null {
  const steps = flowActionSteps(flow);
  const branches = new Map<string, FlowActionStep>();
  let open: FlowActionStep | null = null;
  let current: string | null = null;
  let closed = new Set<string>();
  const waits = steps.filter((step) => step.action === "wait");
  if (waits.length > 0) {
    if (flowTriggerKind(trigger) !== "message") return "This trigger cannot use Wait.";
    if (waits.length > MAX_FLOW_WAITS) return `Use at most ${MAX_FLOW_WAITS} waits in a flow.`;
    for (const wait of waits) {
      const issue = waitSettingsIssue(wait.settings.wait);
      if (issue) return issue;
    }
  }
  for (const step of steps) {
    if (step.action === "branch") {
      if (flowTriggerKind(trigger) === "proactive") return "This trigger cannot use Branch.";
      if (step.path) return "A path cannot contain another branch.";
      if (step.settings.branch?.mode === "choice" && flowTriggerKind(trigger) !== "message") {
        return "This trigger cannot use the Visitor's choice.";
      }
      const issue = branchSettingsIssue(step.settings.branch);
      if (issue) return issue;
      branches.set(step.id, step);
      open = step;
      current = null;
      closed = new Set();
      continue;
    }
    if (!step.path) {
      open = null;
      continue;
    }
    const branch = branches.get(step.path.branchId);
    const pathId = step.path.pathId;
    if (!branch || !branchPathOptions(branch.settings.branch).some((path) => path.id === pathId)) {
      return "A step belongs to a path that does not exist.";
    }
    if (open !== branch || closed.has(pathId)) {
      return "The steps of a branch must follow it, one path after the other.";
    }
    if (current !== null && current !== pathId) closed.add(current);
    current = pathId;
  }
  return null;
}

/**
 * Puts every step of a Path behind its Branch, Path after Path, and leaves the
 * order of the rest alone. A step whose Branch or Path is gone runs for every
 * path. What an editor calls after any change to the list.
 */
export function groupFlowSteps(steps: readonly FlowActionStep[]): FlowActionStep[] {
  const branches = new Map(steps.filter((step) => step.action === "branch").map((step) => [step.id, branchPathOptions(step.settings.branch)]));
  if (!steps.some((step) => step.path)) return [...steps];
  const inPath = (step: FlowActionStep) =>
    step.action !== "branch" && step.path && branches.get(step.path.branchId)?.some((path) => path.id === step.path?.pathId);
  return steps.flatMap((step) => {
    if (inPath(step)) return [];
    const { path: _path, ...shared } = step;
    const paths = branches.get(step.id) ?? [];
    return [
      shared,
      ...paths.flatMap((path) => steps.filter((other) => inPath(other) && samePath(other.path, { branchId: step.id, pathId: path.id }))),
    ];
  });
}

/** The calendars the Branch rules of a Flow read. */
export function branchCalendarIds(flow: PathFlow): string[] {
  return flowActionSteps(flow).flatMap((step) =>
    step.action !== "branch"
      ? []
      : (step.settings.branch?.paths ?? []).flatMap((path) =>
          (path.rules ?? []).flatMap((rule) => (rule.kind === "business_hours" ? [rule.businessHoursId] : []))
        )
  );
}
