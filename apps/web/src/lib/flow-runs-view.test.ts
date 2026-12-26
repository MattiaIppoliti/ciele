import { describe, expect, it } from "vitest";
import type { FlowRunStep } from "@agent-hub/core";
import { flowRunResult, flowRunTrigger, flowRunsQuery, flowStepLabel, formatRunDuration, parseFlowRunsView } from "./flow-runs-view";

const step = (type: string, state: FlowRunStep["state"]): FlowRunStep => ({ path: "0", type, state, durationMs: 1 });

describe("the Runs page's URL", () => {
  it("round-trips a filter and a page, and reads anything else as the first page of all runs", () => {
    expect(parseFlowRunsView({ state: "failed", page: "3" })).toEqual({ filter: "failed", page: 3 });
    expect(flowRunsQuery({ filter: "failed", page: 3 })).toBe("?state=failed&page=3");
    expect(flowRunsQuery({ filter: "all", page: 1 })).toBe("");
    for (const params of [{}, { state: "nope", page: "-2" }, { page: "x" }, { page: ["2", "3"] }]) {
      expect(parseFlowRunsView(params)).toEqual({ filter: "all", page: 1 });
    }
  });
});

describe("how a run reads", () => {
  it("names the failed step and what a paused run waits for", () => {
    expect(flowRunResult({ state: "failed", steps: [], failedAction: "api_request" })).toBe("Failed at API request");
    expect(flowRunResult({ state: "failed", steps: [], failedAction: null })).toBe("Failed");
    expect(flowRunResult({ state: "waiting", steps: [step("http_webhook", "waiting")], failedAction: null })).toBe("Waiting for callback");
    expect(flowRunResult({ state: "waiting", steps: [step("wait", "waiting")], failedAction: null })).toBe("Waiting");
    expect(flowRunResult({ state: "waiting", steps: [step("human_review", "waiting")], failedAction: null })).toBe("Waiting for review");
  });

  it("names the event of an event run, and the trigger of any other", () => {
    expect(flowRunTrigger({ trigger: "internal_event", eventType: "feedback.negative" })).toBe("An answer gets a thumbs down");
    expect(flowRunTrigger({ trigger: "internal_event", eventType: "later.event" })).toBe("When an event happens");
    expect(flowRunTrigger({ trigger: "message", eventType: null })).toBe("User sends a message");
  });

  it("keeps a step type it does not know, and formats durations", () => {
    expect(flowStepLabel("later_step")).toBe("later_step");
    expect([40, 1500, 125_000].map(formatRunDuration)).toEqual(["40 ms", "1.5 s", "2 min 5 s"]);
  });
});
