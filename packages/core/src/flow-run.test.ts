import { describe, expect, it } from "vitest";
import { explainFlowConditions, flowRunFailure, flowRunState, flowStepEffect } from "./flow-run";
import type { FlowAction, FlowCondition, FlowRunStep, FlowRunStepState } from "./types";

const steps = (...states: FlowRunStepState[]): FlowRunStep[] =>
  states.map((state, index) => ({ path: String(index), type: `step_${index}`, state, durationMs: 1, detail: `d${index}` }));

describe("a Flow Run's state", () => {
  it.each([
    [[], "succeeded"],
    [["succeeded", "skipped"], "succeeded"],
    [["succeeded", "failed", "succeeded"], "failed"],
    [["succeeded", "stopped"], "stopped"],
    [["failed", "waiting"], "waiting"],
  ] as [FlowRunStepState[], string][])("reads %j as %s", (states, expected) => {
    expect(flowRunState(steps(...states))).toBe(expected);
  });

  it("is stopped when the run was, unless a step failed", () => {
    expect(flowRunState(steps("succeeded"), true)).toBe("stopped");
    expect(flowRunState(steps("failed"), true)).toBe("failed");
  });

  it("names the first failure", () => {
    expect(flowRunFailure(steps("succeeded", "failed", "failed"))).toEqual({ failedAction: "step_1", failedMessage: "d1" });
    expect(flowRunFailure(steps("succeeded"))).toEqual({ failedAction: null, failedMessage: null });
  });
});

describe("what a step does outside the Conversation", () => {
  const effects: Record<Exclude<FlowAction, "connector">, string> = {
    custom_message: "none", basic_reply: "none", search_knowledge: "none", suggest_help_desk: "none",
    follow_up_questions: "none", show_button: "none", iframe: "none", notification: "none", respond: "none", branch: "none",
    api_request: "write", send_email: "write", improvement: "write", create_task: "write",
    handover: "gate", human_review: "gate", http_webhook: "gate", wait: "gate",
  };
  it.each(Object.entries(effects))("%s is %s", (action, effect) => {
    expect(flowStepEffect(action as FlowAction)).toBe(effect);
  });

  it("asks the catalogue about a Connector", () => {
    expect(flowStepEffect("connector", { connector: { action: "salesforce.case.get" } as never })).toBe("read");
    expect(flowStepEffect("connector", { connector: { action: "slack.message.post" } as never })).toBe("write");
    expect(flowStepEffect("connector")).toBe("none");
  });
});

describe("a verdict per condition", () => {
  const url: FlowCondition = { id: "u", kind: "url", operator: "contains", value: "/courses" };
  const schedule: FlowCondition = { id: "s", kind: "schedule", startAt: "2026-01-01T00:00", endAt: "2026-01-02T00:00", timezone: "UTC" } as FlowCondition;
  const context: FlowCondition = { id: "c", kind: "conversation_context", description: "refunds", examples: [] };

  it("reads URL and Schedule one by one and leaves the rest to the classifier", () => {
    const flow = { conditions: [url, schedule, context] };
    expect(explainFlowConditions(flow, { url: "https://a.test/courses/1", now: new Date("2026-03-01T00:00:00Z") })).toEqual([
      { id: "u", kind: "url", verdict: "matched" },
      { id: "s", kind: "schedule", verdict: "not_matched" },
      { id: "c", kind: "conversation_context", verdict: "not_checked", reason: "classifier" },
    ]);
  });

  it("says why a condition was not checked", () => {
    expect(explainFlowConditions({ conditions: [url, { ...url, value: "" }] }, {})).toEqual([
      { id: "u", kind: "url", verdict: "not_checked", reason: "no_url" },
      { id: "u", kind: "url", verdict: "not_checked", reason: "incomplete" },
    ]);
  });
});
