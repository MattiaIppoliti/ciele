import { describe, expect, it } from "vitest";
import {
  branchCalendarIds,
  chooseBranchPath,
  chosenBranchPath,
  flowPathIssue,
  groupFlowSteps,
  nextRunningStep,
  stepRuns,
} from "./flow-paths";
import { withReviewBeforeConnectorWriteSteps } from "./review-gate";
import { defaultChannelAvailability } from "./defaults";
import type { BranchRule, BranchSettings, BusinessHours, FlowAction, FlowActionStep, WaitUnit } from "./types";
import { waitLabel, waitResumeAt, waitStopsOnMessage } from "./flow-wait";

const NOW = new Date("2027-01-06T10:00:00Z");
const rule = (over: Partial<Extract<BranchRule, { kind: "value" }>> = {}): BranchRule => ({
  id: "r", kind: "value", variable: "user.email", operator: "contains", value: "@example.com", ...over,
});
const branch = (...labels: string[]): BranchSettings => ({
  paths: labels.map((label) => ({ id: label.toLowerCase(), label, rules: [rule()] })),
});
const step = (id: string, action: FlowAction, pathId?: string, settings: FlowActionStep["settings"] = {}): FlowActionStep => ({
  id, action, settings, ...(pathId && { path: { branchId: "b", pathId } }),
});
const flow = (...steps: FlowActionStep[]) => ({
  actions: steps.map((item) => item.action), actionSettings: { steps }, customMessage: "",
});
const choose = (rules: BranchRule[], values: Record<string, string>, logic?: "all" | "any", calendars: BusinessHours[] = []) =>
  chooseBranchPath({ paths: [{ id: "p", label: "P", logic, rules }] }, values, calendars, NOW).id;

describe("the Visitor's choice", () => {
  const choice = (over: Partial<BranchSettings> = {}): BranchSettings => ({
    mode: "choice", question: "Which one?", paths: [{ id: "a", label: "Refund" }, { id: "b", label: "My order" }], ...over,
  });
  const check = (settings: BranchSettings, trigger: Parameters<typeof flowPathIssue>[1] = "message", ...rest: FlowActionStep[]) =>
    flowPathIssue(flow(step("b", "branch", undefined, { branch: settings }), ...rest), trigger);

  it("matches a label whatever its case and spaces", () => {
    expect(chosenBranchPath(choice(), " my   ORDER ")?.id).toBe("b");
    expect(chosenBranchPath(choice(), "my orders")).toBeNull();
  });

  it("needs a question, two labels that differ and a message to answer", () => {
    expect(check(choice())).toBeNull();
    expect(check(choice({ question: " " }))).toBe("Write the question to ask.");
    expect(check(choice({ paths: [{ id: "a", label: "Refund" }] }))).toBe("Add at least two paths to choose from.");
    expect(check(choice({ paths: [{ id: "a", label: "My order" }, { id: "b", label: "my  order" }] }))).toBe("Give each path a different name.");
    expect(check(choice(), "http_request")).toBe("This trigger cannot use the Visitor's choice.");
    expect(check(choice(), "message", step("x", "custom_message", "else"))).toBe("A step belongs to a path that does not exist.");
  });
});

describe("choosing a Path", () => {
  it.each([
    ["is", "Ada", "ada", true],
    ["is_not", "Ada", "ada", false],
    ["is_not", "", "ada", true],
    ["contains", "Ada Lovelace", "love", true],
    ["not_contains", "Ada Lovelace", "love", false],
    ["greater_than", "10", "9", true],
    ["greater_than", "ten", "9", false],
    ["less_than", "", "9", false],
    ["less_than", "-1.5", "0", true],
    ["has_value", " ", undefined, false],
    ["is_empty", " ", undefined, true],
  ] as const)("%s: %j against %j", (operator, actual, value, matches) => {
    expect(choose([rule({ variable: "{{ order.total }}", operator, value })], { "order.total": actual })).toBe(matches ? "p" : "else");
  });

  it("takes the first Path that matches, then Otherwise", () => {
    const settings: BranchSettings = { paths: [
      { id: "one", label: "One", rules: [rule({ value: "@other.com" })] },
      { id: "two", label: "Two", rules: [rule()] },
      { id: "three", label: "Three", rules: [rule()] },
    ] };
    expect(chooseBranchPath(settings, { "user.email": "a@example.com" }, [], NOW)).toMatchObject({ id: "two", label: "Two" });
    expect(chooseBranchPath(settings, {}, [], NOW)).toEqual({ id: "else", label: "Otherwise" });
  });

  it("combines rules with all or any, and never matches an unfinished rule", () => {
    const rules = [rule(), rule({ id: "s", variable: "plan", operator: "is", value: "pro" })];
    const values = { "user.email": "a@example.com", plan: "free" };
    expect(choose(rules, values)).toBe("else");
    expect(choose(rules, values, "any")).toBe("p");
    expect(choose([rule({ operator: "is_not", value: "" })], values)).toBe("else");
    expect(choose([], values)).toBe("else");
  });

  it("does not read what a plain object inherits", () => {
    expect(choose([rule({ variable: "constructor", operator: "has_value" })], {})).toBe("else");
  });

  it("asks the calendar as it is now, and a missing one matches neither", () => {
    const { hours: week } = defaultChannelAvailability("UTC");
    week.wednesday = { enabled: true, ranges: [{ id: "w", opensHour: 9, opensMinute: 0, closesHour: 17, closesMinute: 0 }] };
    const calendar = { id: "c", timezone: "UTC", hours: week, holidays: [], isDefault: true } as unknown as BusinessHours;
    const hours = (match: "open" | "closed"): BranchRule => ({ id: "h", kind: "business_hours", businessHoursId: "c", match });
    expect(choose([hours("open")], {}, "all", [calendar])).toBe("p");
    expect(choose([hours("closed")], {}, "all", [calendar])).toBe("else");
    expect([choose([hours("open")], {}), choose([hours("closed")], {})]).toEqual(["else", "else"]);
    expect(branchCalendarIds(flow(step("b", "branch", undefined, { branch: { paths: [{ id: "p", label: "P", rules: [hours("open")] }] } })))).toEqual(["c"]);
  });
});

describe("which steps run", () => {
  it("runs shared steps always and a Path's steps only once it is taken", () => {
    const steps = [step("b", "branch"), step("s", "custom_message", "staff"), step("o", "iframe", "else"), step("z", "show_button")];
    expect(steps.map((item) => stepRuns(item, {}))).toEqual([true, false, false, true]);
    expect(steps.map((item) => stepRuns(item, { b: "else" }))).toEqual([true, false, true, true]);
    expect(nextRunningStep(steps, 0, { b: "else" })).toBe(2);
    expect(nextRunningStep(steps, 2, { b: "else" })).toBe(3);
    expect(nextRunningStep(steps, 3, { b: "else" })).toBeNull();
  });
});

describe("what a Flow with a Branch must look like", () => {
  const b = (settings = branch("Staff", "Other")) => step("b", "branch", undefined, { branch: settings });
  it("accepts grouped Paths, empty Paths and shared steps around them", () => {
    expect(flowPathIssue(flow(step("a", "api_request"), b(), step("s", "custom_message", "staff"), step("e", "custom_message", "else"), step("z", "iframe")), "message")).toBeNull();
    expect(flowPathIssue(flow(b()), "http_request")).toBeNull();
    expect(flowPathIssue(flow(step("a", "custom_message")), "chat_open")).toBeNull();
  });

  it.each([
    ["Add at least one rule to Staff.", [b({ paths: [{ id: "staff", label: "Staff", rules: [] }] })]],
    ["Give each path a different name.", [b({ paths: [{ id: "x", label: "Staff", rules: [rule()] }, { id: "y", label: " staff", rules: [rule()] }] })]],
    ["Use at most 4 paths.", [b(branch("A", "B", "C", "D", "E"))]],
    ["A path cannot contain another branch.", [b(), { ...b(), id: "c", path: { branchId: "b", pathId: "staff" } }]],
    ["A step belongs to a path that does not exist.", [b(), step("s", "custom_message", "gone")]],
    ["A step belongs to a path that does not exist.", [step("s", "custom_message", "staff"), b()]],
    ["The steps of a branch must follow it, one path after the other.", [b(), step("z", "iframe"), step("s", "custom_message", "staff")]],
    ["The steps of a branch must follow it, one path after the other.", [b(), step("s", "custom_message", "staff"), step("o", "iframe", "other"), step("t", "show_button", "staff")]],
  ] as [string, FlowActionStep[]][])("refuses: %s", (issue, steps) => {
    expect(flowPathIssue(flow(...steps), "message")).toBe(issue);
  });

  it("refuses a Branch on a proactive trigger", () => {
    expect(flowPathIssue(flow(b()), "chat_open")).toBe("This trigger cannot use Branch.");
  });

  it("groups steps behind their Branch, and an orphan runs for every Path", () => {
    const steps = groupFlowSteps([step("e", "iframe", "else"), step("a", "api_request"), b(), step("z", "show_button"), step("s", "custom_message", "staff"), step("x", "improvement", "gone")]);
    expect(steps.map((item) => item.id)).toEqual(["a", "b", "s", "e", "z", "x"]);
    expect(steps.at(-1)).not.toHaveProperty("path");
    expect(flowPathIssue(flow(...steps), "message")).toBeNull();
  });
});

describe("the waits of a Flow", () => {
  const wait = (id: string, amount: number, unit: WaitUnit = "minutes") => step(id, "wait", undefined, { wait: { amount, unit } });

  it("allows one minute to seven days, three times, in any Path", () => {
    const b = step("b", "branch", undefined, { branch: branch("Staff") });
    expect(flowPathIssue(flow(wait("a", 1), b, { ...wait("c", 7, "days"), path: { branchId: "b", pathId: "staff" } }, wait("d", 168, "hours")), "message")).toBeNull();
  });

  it.each([[0], [-1], [1.5], [Number.NaN], [10081]])("refuses %s minutes", (amount) => {
    expect(flowPathIssue(flow(wait("a", amount)), "message")).toBe("A wait must be between 1 minute and 7 days.");
  });

  it("refuses a wait without settings, a fourth one and a trigger with nobody to answer", () => {
    expect(flowPathIssue(flow(step("a", "wait")), "message")).toBe("A wait must be between 1 minute and 7 days.");
    expect(flowPathIssue(flow(wait("a", 1), wait("b", 1), wait("c", 1), wait("d", 1)), "message")).toBe("Use at most 3 waits in a flow.");
    expect(flowPathIssue(flow(wait("a", 1)), "http_request")).toBe("This trigger cannot use Wait.");
    expect(flowPathIssue(flow(wait("a", 1)), "chat_open")).toBe("This trigger cannot use Wait.");
  });

  it("reads its settings", () => {
    expect(waitResumeAt({ amount: 2, unit: "hours" }, new Date("2026-01-01T00:00:00Z"))).toBe("2026-01-01T02:00:00.000Z");
    expect(waitResumeAt({ amount: 0, unit: "hours" }, new Date())).toBeNull();
    expect([waitLabel({ amount: 1, unit: "days" }), waitLabel({ amount: 3, unit: "hours" })]).toEqual(["1 day", "3 hours"]);
    expect([waitStopsOnMessage(undefined), waitStopsOnMessage({ amount: 1, unit: "days", stopIfVisitorWrites: false })]).toEqual([true, false]);
  });
});

describe("the review gate and Paths", () => {
  const write = (id: string, pathId?: string) => step(id, "connector", pathId, { connector: { action: "slack.message.post" } });
  const b = step("b", "branch", undefined, { branch: branch("Staff") });
  it("does not count a review in another Path", () => {
    const steps = [b, step("r", "human_review", "staff"), write("w", "staff"), write("x", "else")];
    const gated = withReviewBeforeConnectorWriteSteps(steps.map((item) => item.action), { steps });
    expect(gated.actions).toEqual(["branch", "human_review", "connector", "human_review", "connector"]);
    expect(gated.actionSettings?.steps?.[3]?.path).toEqual({ branchId: "b", pathId: "else" });
    expect(flowPathIssue({ actions: gated.actions, actionSettings: gated.actionSettings ?? {}, customMessage: "" }, "message")).toBeNull();
  });
  it("counts a review that every Path passes", () => {
    const steps = [step("r", "human_review"), b, write("w", "staff"), write("x", "else")];
    expect(withReviewBeforeConnectorWriteSteps(steps.map((item) => item.action), { steps }).actions).toEqual(steps.map((item) => item.action));
  });
});
