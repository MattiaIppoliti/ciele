import { describe, expect, it } from "vitest";
import { draftFromFlow, type FlowDraft } from "./flow-editor";
import {
  conditionRows,
  effectSwitches,
  initialSample,
  parseHeaderLines,
  replyLines,
  routingText,
  runButtonLabel,
  samplePayload,
  testBlockedHint,
  testFlowInput,
} from "./flow-test-view";

const draft = (over: Partial<FlowDraft> = {}): FlowDraft => ({ ...draftFromFlow(null), trigger: "message", actions: ["custom_message"], ...over });
const now = new Date(2026, 11, 26, 9, 5);

describe("the sample", () => {
  it("starts from the first matching example and now", () => {
    const fields = initialSample(
      draft({
        conditions: [{ id: "c", kind: "conversation_context", description: "", examples: [
          { message: "no", note: "", shouldTrigger: false }, { message: "refund me", note: "", shouldTrigger: true },
        ] }],
      }),
      now
    );
    expect(fields).toMatchObject({ message: "refund me", now: "2026-12-26T09:05" });
  });

  it("sends only what the trigger reads", () => {
    const fields = { ...initialSample(draft(), now), message: "hi", url: " https://a.test ", query: "?a=1&b=2", headers: "X-A: b:c\nnonsense\n: x", body: "{}", seconds: "12" };
    expect(samplePayload(draft(), fields)).toEqual({ message: "hi", url: "https://a.test", now: now.toISOString() });
    expect(samplePayload(draft(), { ...fields, now: "" })).toEqual({ message: "hi", url: "https://a.test" });
    expect(samplePayload(draft({ trigger: "time_on_page" }), fields)).toEqual({ url: "https://a.test", seconds: 12 });
    expect(samplePayload(draft({ trigger: "http_request" }), fields)).toEqual({
      request: { method: "POST", body: "{}", query: { a: "1", b: "2" }, headers: { "x-a": "b:c" } },
    });
    expect(samplePayload(draft({ trigger: "internal_event" }), fields)).toEqual({});
    expect(parseHeaderLines("")).toEqual({});
  });

  it("names a Flow that has no name yet", () => {
    expect(testFlowInput(draft({ name: "  " }), null).name).toBe("Untitled flow");
  });
});

describe("the switches and the button", () => {
  it("offers one switch per configured step with an effect", () => {
    const tested = draft({
      actions: ["custom_message", "send_email", "api_request", "improvement", "handover"],
      settings: { send_email: { to: "help@example.com" }, api_request: { method: "GET", url: "https://api.example.com/{{user.id}}" } },
    });
    expect(effectSwitches(tested)).toEqual([
      { path: "1", label: "Really run: Send email to help@example.com" },
      { path: "2", label: "Really run: API request to api.example.com" },
      { path: "3", label: "Really run: Improvement" },
    ]);
    expect(effectSwitches(draft({ actions: ["send_email"] }))).toEqual([]);
  });

  it("counts what will really run", () => {
    expect([runButtonLabel(0, false), runButtonLabel(1, false), runButtonLabel(2, false), runButtonLabel(1, true)]).toEqual([
      "Run test", "Run test and 1 action", "Run test and 2 actions", "Testing…",
    ]);
  });

  it("lets incomplete steps through and stops an incomplete condition", () => {
    expect(testBlockedHint(draft({ actions: ["api_request"] }), false)).toBeNull();
    expect(testBlockedHint(draft({ trigger: null }), false)).toBe("Set a trigger first");
    expect(testBlockedHint(draft({ actions: [] }), false)).toBe("Add a response action first");
    expect(testBlockedHint(draft({ conditions: [{ id: "u", kind: "url", operator: "contains", value: "" }] }), false)).toBe("Complete every condition you added");
  });
});

describe("the result", () => {
  it("words routing and conditions", () => {
    expect(routingText({ outcome: "outranked", by: "Orders" }, "message")).toBe("Matched, but Orders is higher in the list");
    expect(routingText({ outcome: "before_flows", by: "FAQ" }, "message")).toBe("Answered before flows by FAQ");
    expect(routingText({ outcome: "not_matched" }, "message")).toBe("Not matched");
    expect(
      conditionRows(
        [{ id: "u", kind: "url", verdict: "not_checked", reason: "no_url" }, { id: "c", kind: "conversation_context", verdict: "matched" }],
        [{ id: "u", kind: "url", operator: "contains", value: "/shop" }, { id: "c", kind: "conversation_context", description: "refunds", examples: [] }]
      ).map((row) => [row.label, row.text])
    ).toEqual([["URL contains /shop", "Not checked, no page URL given"], ["refunds", "Matched"]]);
  });

  it("names every part that is not text", () => {
    expect(
      replyLines([
        { type: "text", action: "custom_message", text: "Hi" },
        { type: "follow_ups", action: "follow_up_questions", questions: ["A?", "B?"] },
        { type: "tool_calls", calls: [] },
      ])
    ).toEqual([{ kind: "text", text: "Hi" }, { kind: "note", text: "Follow-up questions: A? · B?" }]);
  });
});
