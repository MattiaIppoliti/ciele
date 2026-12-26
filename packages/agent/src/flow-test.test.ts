import { beforeEach, describe, expect, it, vi } from "vitest";

const classifier = vi.hoisted(() => ({ matches: null as string[] | null }));

vi.mock("./egress", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./egress")>()),
  egressFetch: vi.fn(),
}));
vi.mock("./email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./email")>()),
  emailTransportConfigured: () => true,
  sendEmail: vi.fn(async () => ({ delivered: true })),
}));
vi.mock("./models", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./models")>();
  const { MockLanguageModelV3, simulateReadableStream } = await import("ai/test").then(async (test) => ({ ...test, ...(await import("ai")) }));
  const model = () =>
    new MockLanguageModelV3({
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: [
            { type: "text-start", id: "1" },
            { type: "text-delta", id: "1", delta: JSON.stringify({ intent: "Asks for help.", matchingFlowIds: classifier.matches }) },
            { type: "text-end", id: "1" },
            { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } } },
          ],
        }),
      }),
    } as never);
  const resolved = () => (classifier.matches ? { model: model(), provider: "google", modelId: "m", credentialKind: "api_key", usedFallback: false } : null);
  return { ...actual, resolveAssistantChatModel: resolved, getClassifierModel: resolved };
});

import type { Flow, FlowAction, FlowActionSettings, FlowTestSample, FlowTrigger } from "@agent-hub/core";
import { DEMO_ORG, getMockDb } from "@agent-hub/db";
import { egressFetch } from "./egress";
import { sendEmail } from "./email";
import { registerRuntimeHost, resetRuntimeHost } from "./host";
import { runFlowTest, type FlowTestOptions } from "./flow-test";

const db = getMockDb();
const MESSAGE = "refund my order";

beforeEach(() => {
  classifier.matches = null;
  vi.mocked(sendEmail).mockClear();
  vi.mocked(egressFetch).mockReset();
  vi.mocked(egressFetch).mockResolvedValue({
    response: { status: 200, ok: true, headers: new Headers(), text: '{"id":"A-1"}' }, finalUrl: "",
  } as never);
});

async function setup(actions: FlowAction[], actionSettings: FlowActionSettings = {}, trigger: FlowTrigger = "message") {
  const assistant = await db.createAssistant(DEMO_ORG.id, { title: "Tested" });
  const draft = {
    id: null, name: "Refunds", description: "refund my order", trigger, actions, actionSettings, customMessage: "Order {{orderId}} noted.",
  };
  const run = async (over: Partial<Omit<FlowTestOptions, "sample">> & { sample?: FlowTestSample } = {}) =>
    runFlowTest({
      db, systemDb: db, assistant, flows: await db.listFlows(assistant.id), draft, sample: { message: MESSAGE },
      route: true, execute: new Set(), connections: [], ...over,
    });
  return { assistant, draft, run };
}

const EFFECTS: FlowActionSettings = {
  api_request: {
    method: "POST", url: "https://api.example.com/orders?key=hidden-query", bodyTemplate: '{"text":"{{workflow.message}}"}',
    auth: { type: "bearer", token: "hidden-token" }, headers: [{ id: "h", name: "X-Team", value: "hidden-header" }],
    jsonPaths: [{ id: "j", path: "$.id", variable: "orderId" }],
  },
  send_email: { to: "help@example.com" },
};

describe("a test with every switch off", () => {
  it("describes each effect, causes none, and hands later steps a sample value", async () => {
    const { run, assistant } = await setup(["api_request", "send_email", "improvement", "custom_message"], EFFECTS);
    const before = await db.listImprovements(DEMO_ORG.id);
    const result = await run();

    expect(result.routing).toEqual({ outcome: "matched" });
    expect(result.steps.map((step) => [step.path, step.state])).toEqual([["0", "would_run"], ["1", "would_run"], ["2", "would_run"], ["3", "done"]]);
    expect(result.steps[1].detail).toBe("Would send an email to help@example.com.");
    expect(JSON.stringify(result.reply)).toContain("Order «orderId» noted.");

    expect(egressFetch).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
    expect(await db.listImprovements(DEMO_ORG.id)).toHaveLength(before.length);
    expect((await db.getInboxPage(DEMO_ORG.id, { assistantId: assistant.id })).conversations).toEqual([]);
    expect(await db.table("httpFlowRuns").list({ assistantId: assistant.id })).toEqual([]);
  });

  it("shows the resolved request without a credential, header value or query value", async () => {
    const { run } = await setup(["api_request"], EFFECTS);
    const { steps } = await run();
    expect(steps[0].request).toEqual({
      line: "POST https://api.example.com/orders?key=••••",
      headers: ["X-Team: ••••", "Authorization: ••••"],
      body: `{"text":"${MESSAGE}"}`,
    });
    expect(JSON.stringify(steps)).not.toContain("hidden");
  });

  it("goes on through a gate as if it was approved, and ends at a handover", async () => {
    const other = await db.createAssistant(DEMO_ORG.id, { title: "Billing" });
    const { run } = await setup(["human_review", "http_webhook", "handover", "custom_message"], {
      human_review: { title: "Approve", assignees: ["a@example.com", "b@example.com"], channel: "email", senderConnectionId: "m", inputs: [{ id: "ok", label: "OK", type: "short_text" }] },
      http_webhook: { subscribe: { url: "https://api.example.com/hook", method: "POST", bodyTemplate: "{{webhook.callbackUrl}}" } },
      handover: { assistantId: other.id },
    });
    const { steps } = await run();
    expect(steps.map((step) => step.detail)).toEqual([
      "Would ask 2 people to review. The test goes on as if it was approved.",
      "Would subscribe and wait for a callback. The test goes on as if it was answered.",
      "Would hand over to Billing. The test ends here.",
    ]);
    expect(egressFetch).not.toHaveBeenCalled();
    expect(await db.table("reviewRequests").list({ organizationId: DEMO_ORG.id })).toEqual([]);
  });

  it("shows the question of a Visitor's choice and ends there", async () => {
    const { run } = await setup(["branch", "custom_message"], { steps: [
      { id: "b", action: "branch", settings: { branch: { mode: "choice", question: "Which one?", paths: [{ id: "a", label: "Refund" }, { id: "b", label: "Order" }] } } },
      { id: "m", action: "custom_message", settings: {}, customMessage: "Not reached." },
    ] });
    const result = await run();
    expect(result.steps.map(({ type, state }) => [type, state])).toEqual([["branch", "would_run"]]);
    expect(JSON.stringify(result.reply)).toContain("Which one?");
  });

  it("does not wait", async () => {
    const { run } = await setup(["wait", "custom_message"], { wait: { amount: 2, unit: "hours" } });
    const { steps } = await run();
    expect(steps.map(({ state, detail }) => [state, detail])).toEqual([["would_run", "Would wait 2 hours. The test goes on at once."], ["done", undefined]]);
  });

  it("says which steps need setup", async () => {
    const { run } = await setup(["api_request", "connector", "human_review", "custom_message"]);
    const { steps } = await run();
    expect(steps.map((step) => step.state)).toEqual(["skipped", "skipped", "skipped", "done"]);
    expect(steps[0].detail).toBe("Skipped, needs setup.");
  });
});

describe("a test with a switch on", () => {
  it("runs that step only, and uses what it answered", async () => {
    const { run } = await setup(["api_request", "send_email", "custom_message"], EFFECTS);
    const result = await run({ execute: new Set(["0"]) });
    expect(egressFetch).toHaveBeenCalledTimes(1);
    expect(sendEmail).not.toHaveBeenCalled();
    expect(result.steps.map((step) => step.state)).toEqual(["done", "would_run", "done"]);
    expect(JSON.stringify(result.reply)).toContain("Order A-1 noted.");
  });

  it("sends the email once, and reports one that could not be sent", async () => {
    const { run } = await setup(["send_email"], EFFECTS);
    expect((await run({ execute: new Set(["0"]) })).steps[0].state).toBe("done");
    expect(sendEmail).toHaveBeenCalledTimes(1);
    vi.mocked(sendEmail).mockResolvedValueOnce({ delivered: false, reason: "refused" } as never);
    expect((await run({ execute: new Set(["0"]) })).steps[0]).toMatchObject({ state: "failed", detail: "The email could not be sent." });
  });
});

describe("routing", () => {
  it("stops before any step when another Flow answers, and runs them when asked to", async () => {
    const { run, assistant } = await setup(["custom_message"]);
    const higher = await db.createFlow(assistant.id, { name: "Refund orders", description: "refund my order", actions: ["custom_message"] });
    expect(await run()).toMatchObject({ routing: { outcome: "outranked", by: "Refund orders" }, steps: [], reply: [], keywordRouting: true });
    expect(await run({ route: false })).toMatchObject({ routing: { outcome: "direct" }, steps: [{ state: "done" }] });

    // The classifier's own list, with a model.
    const flows: Flow[] = await db.listFlows(assistant.id);
    classifier.matches = [higher.id, "unsaved-flow"];
    expect(await run({ flows })).toMatchObject({ routing: { outcome: "outranked", by: "Refund orders" }, steps: [], keywordRouting: false });
    classifier.matches = [higher.id];
    expect((await run({ flows })).routing).toEqual({ outcome: "not_matched", by: "Refund orders" });
    classifier.matches = ["unsaved-flow"];
    expect((await run({ flows })).routing).toEqual({ outcome: "matched" });
  });

  it("gives the context conditions the classifier's verdict and checks the page URL itself", async () => {
    const { run, draft } = await setup(["custom_message"]);
    const conditions: Flow["conditions"] = [
      { id: "c", kind: "conversation_context", description: "refunds", examples: [] },
      { id: "u", kind: "url", operator: "contains", value: "/shop" },
    ];
    classifier.matches = ["unsaved-flow"];
    const tested = { ...draft, conditions, conditionLogic: "all" as const };
    expect((await run({ draft: tested, sample: { message: MESSAGE, url: "https://a.test/shop" } })).conditions).toEqual([
      { id: "c", kind: "conversation_context", verdict: "matched" },
      { id: "u", kind: "url", verdict: "matched" },
    ]);
    const elsewhere = await run({ draft: tested, sample: { message: MESSAGE, url: "https://a.test/blog" } });
    expect(elsewhere.routing.outcome).toBe("not_matched");
    expect(elsewhere.conditions.map((condition) => condition.verdict)).toEqual(["not_checked", "not_matched"]);
  });

  it("tests a Flow that is off as if it was on", async () => {
    const { run, assistant, draft } = await setup(["custom_message"]);
    const stored = await db.createFlow(assistant.id, { name: "Off", description: draft.description });
    await db.updateFlow(stored.id, { enabled: false });
    expect((await run({ draft: { ...draft, id: stored.id }, flows: await db.listFlows(assistant.id) })).routing.outcome).toBe("matched");
  });
});

describe("the other triggers", () => {
  it("answers as an HTTP Flow would, and records no run", async () => {
    const { run, assistant } = await setup(
      ["api_request", "respond"],
      { ...EFFECTS, respond: { status: 201, bodyTemplate: "{{request.body.name}} {{orderId}}" } },
      "http_request"
    );
    const request = { method: "POST", body: '{"name":"Ada"}', query: {}, headers: {} };
    const result = await run({ sample: { request } });
    expect(result).toMatchObject({ routing: { outcome: "matched" }, response: { status: 201, body: "Ada «orderId»" } });
    expect(await db.table("httpFlowRuns").list({ assistantId: assistant.id })).toEqual([]);
    expect((await run({ sample: { request: { ...request, method: "GET" } } })).routing.outcome).toBe("not_matched");
  });

  it("names the task of an HTTP Flow, and creates it only when turned on", async () => {
    const createFlowTask = vi.fn(async () => {});
    registerRuntimeHost({ createFlowTask });
    try {
      const { run } = await setup(["create_task"], { create_task: { projectId: "p1", title: "Order {{request.body.id}}" } }, "http_request");
      const sample = { request: { method: "POST", body: '{"id":"A-1"}', query: {}, headers: {} } };
      expect((await run({ sample })).steps).toMatchObject([{ state: "would_run", detail: "Would create the task “Order A-1”." }]);
      expect(createFlowTask).not.toHaveBeenCalled();
      expect((await run({ sample, execute: new Set(["0"]) })).steps).toMatchObject([{ state: "done" }]);
      expect(createFlowTask).toHaveBeenCalledTimes(1);
    } finally {
      resetRuntimeHost();
    }
  });

  it("runs an event Flow with an example event, and records no run", async () => {
    const { run, draft, assistant } = await setup(["send_email"], { send_email: { to: "team@example.test" } }, "internal_event");
    const tested = { ...draft, triggerSettings: { internalEvent: { type: "conversation.rated" as const, maxScore: 1 as const } } };
    const result = await run({ draft: tested, sample: {} });
    expect(result.steps).toMatchObject([{ type: "send_email", state: "would_run" }]);
    expect(await db.table("httpFlowRuns").list({ assistantId: assistant.id })).toEqual([]);
    await expect(run({ sample: {} })).rejects.toThrow(/Choose the event/);
  });

  it("waits for the dwell of a Time on page Flow", async () => {
    const { run, draft } = await setup(["notification"], { notification: { content: "Need help?" } }, "time_on_page");
    const tested = { ...draft, triggerSettings: { minutes: 0, seconds: 30 } as Flow["triggerSettings"] };
    expect((await run({ draft: tested, sample: { seconds: 5 } })).routing.outcome).toBe("not_matched");
    expect(await run({ draft: tested, sample: { seconds: 40 } })).toMatchObject({
      routing: { outcome: "matched" }, reply: [{ type: "notification", content: "Need help?" }],
    });
  });
});
