import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./egress", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./egress")>()),
  egressFetch: vi.fn(),
}));

import type { Flow, FlowAction, FlowActionSettings, FlowActionStep, FlowRun, FlowTrigger } from "@agent-hub/core";
import { DEMO_MEMBER, DEMO_ORG, getMockDb, type Db } from "@agent-hub/db";
import { buildPublicationConfig } from "@agent-hub/core";
import { ACTION_HANDLERS } from "./actions";
import { drainTurnEffects } from "./effects";
import { egressFetch } from "./egress";
import type { KeyResolution } from "./models";
import { resumeReviewedConversation } from "./review-runtime";
import { streamConversationTurn } from "./turn";

/** What a real run of a published Flow leaves behind, read back from the Db. */

const db = getMockDb();
const URL_SECRET = "https://api.example.com/orders/visitor-secret-path";
const MESSAGE = "please refund order 12345 for mario";

const answers = (status: number) =>
  vi.mocked(egressFetch).mockResolvedValue({
    response: { status, ok: status < 300, headers: new Headers(), text: '{"private":"response body"}' },
    finalUrl: URL_SECRET,
  } as never);

beforeEach(() => {
  vi.mocked(egressFetch).mockReset();
  answers(500);
});

async function flowOf(actions: FlowAction[], actionSettings: FlowActionSettings = {}, trigger: FlowTrigger = "message") {
  const assistant = await db.createAssistant(DEMO_ORG.id, { title: "Runs" });
  const flow = await db.createFlow(assistant.id, { name: "Refunds", trigger, actions, customMessage: "Done.", actionSettings });
  return { assistant, flow: { ...flow, isDefault: trigger === "message" } as Flow };
}

async function turn(
  { assistant, flow }: Awaited<ReturnType<typeof flowOf>>,
  over: { flows?: Flow[]; trigger?: FlowTrigger; keyResolution?: KeyResolution; signal?: AbortSignal; turnDb?: Db; publicationId?: string } = { publicationId: "pub-1" }
) {
  const stream = await streamConversationTurn({
    db: over.turnDb ?? db, assistant, flows: over.flows ?? [flow], connections: [], organizationId: DEMO_ORG.id,
    subjectType: "visitor", subjectId: crypto.randomUUID(), conversationId: null, message: over.trigger ? "" : MESSAGE,
    trigger: over.trigger, publicationId: over.publicationId, keyResolution: over.keyResolution, signal: over.signal ?? new AbortController().signal,
  });
  return new Response(stream).text();
}

const runsOf = (flowId: string): Promise<FlowRun[]> => db.table("httpFlowRuns").list({ flowId });
const review = (extra: FlowAction[] = ["custom_message"]) =>
  flowOf(["custom_message", "human_review", ...extra], {
    human_review: { title: "Approve", assignees: [DEMO_MEMBER.email], channel: "email", senderConnectionId: "mail-1", inputs: [{ id: "ok", label: "OK", type: "short_text" }] },
  });

describe("what a turn records", () => {
  it("writes one row with its steps, trigger, Publication and Conversation", async () => {
    const made = await flowOf(["custom_message", "follow_up_questions"]);
    await turn(made);
    const [run, ...others] = await runsOf(made.flow.id);
    expect(others).toEqual([]);
    expect(run).toMatchObject({
      state: "succeeded", trigger: "message", publicationId: "pub-1", method: null, status: null,
      ran: ["custom_message", "follow_up_questions"], failedAction: null,
      steps: [{ path: "0", type: "custom_message", state: "succeeded" }, { path: "1", state: "succeeded" }],
    });
    expect(run.conversationId).toBeTruthy();
    expect(run.finishedAt).toBeTruthy();
  });

  it("calls a politely answered failure a failure, and keeps the request out of the row", async () => {
    const made = await flowOf(["api_request", "show_button", "custom_message"], { api_request: { method: "POST", url: URL_SECRET } });
    await turn(made);
    const [run] = await runsOf(made.flow.id);
    expect(run).toMatchObject({ state: "failed", failedAction: "api_request", failedMessage: "The server answered 500." });
    expect(run.steps.map((step) => step.state)).toEqual(["failed", "skipped", "succeeded"]);
    expect(JSON.stringify(run)).not.toMatch(/visitor-secret-path|response body|12345/);
  });

  it("records what a step threw without the message, an address or a link", async () => {
    const made = await flowOf(["suggest_help_desk"]);
    const spy = vi.spyOn(ACTION_HANDLERS, "suggest_help_desk").mockRejectedValue(
      new Error(`Refused "${MESSAGE}" at ${URL_SECRET} for mario@example.com with Bearer abc.def`)
    );
    await turn(made);
    spy.mockRestore();
    const [run] = await runsOf(made.flow.id);
    expect(run.state).toBe("failed");
    expect(run.failedMessage).toBe('Refused "[message]" at [link] for [address] with Bearer [redacted]');
  });

  it("records a failed email once its delivery is refused, and clears it when a retry works", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("EMAIL_FROM", "Ciele <no-reply@example.com>");
    const fetchMock = vi.fn(async () => new Response("no", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const made = await flowOf(["send_email"], { send_email: { to: "desk@example.com" } });
      await turn(made);
      const [failed] = await runsOf(made.flow.id);
      expect(failed).toMatchObject({ state: "failed", failedAction: "send_email", failedMessage: "The email could not be sent." });
      fetchMock.mockImplementation(async () => Response.json({ id: "ok" }));
      await drainTurnEffects(db, { now: new Date(Date.now() + 3_600_000) });
      expect((await runsOf(made.flow.id))[0]).toMatchObject({ state: "succeeded", failedAction: null });
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it("gives every Flow that one event starts its own row", async () => {
    const settings = { notification: { content: "Hi" } };
    const made = await flowOf(["notification"], settings, "chat_open");
    const second = await db.createFlow(made.assistant.id, { name: "Second", trigger: "chat_open", actions: ["notification"] });
    await turn(made, { flows: [made.flow, second], trigger: "chat_open" });
    expect((await runsOf(made.flow.id)).map((run) => [run.trigger, run.state])).toEqual([["chat_open", "succeeded"]]);
    expect((await runsOf(second.id))[0].steps).toMatchObject([{ state: "skipped" }]);
  });

  it("records nothing in the Preview", async () => {
    const made = await flowOf(["custom_message"]);
    await turn(made, { keyResolution: { surface: "preview" } });
    expect(await runsOf(made.flow.id)).toEqual([]);
  });

  it("calls a turn the Visitor closed stopped", async () => {
    const made = await flowOf(["suggest_help_desk", "custom_message"]);
    const controller = new AbortController();
    const spy = vi.spyOn(ACTION_HANDLERS, "suggest_help_desk").mockImplementation(async () => {
      controller.abort();
      throw new Error("aborted");
    });
    await turn(made, { signal: controller.signal }).catch(() => "");
    spy.mockRestore();
    expect((await runsOf(made.flow.id))[0]).toMatchObject({ state: "stopped", failedAction: null });
  });

  it("records the Flow that a handover reached under its own Assistant", async () => {
    const target = await flowOf(["custom_message"]);
    await db.updateFlow(target.flow.id, { name: "Target" });
    const publication = await db.createPublication(target.assistant.id, buildPublicationConfig(target.assistant, [target.flow], []));
    const made = await flowOf(["handover"], { handover: { assistantId: target.assistant.id } });
    await turn(made);
    expect(await runsOf(made.flow.id)).toHaveLength(1);
    expect((await runsOf(target.flow.id))[0]).toMatchObject({ assistantId: target.assistant.id, publicationId: publication.id });
  });

  it("answers the Visitor when the row cannot be written", async () => {
    const made = await flowOf(["custom_message"]);
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const turnDb = new Proxy(db, {
      get: (real, key) =>
        key === "table"
          ? (name: Parameters<Db["table"]>[0]) =>
              name === "httpFlowRuns" ? { insert: async () => { throw new Error("no table"); } } : real.table(name)
          : Reflect.get(real, key),
    });
    expect(await turn(made, { turnDb })).toContain('"type":"done"');
    quiet.mockRestore();
    expect(await runsOf(made.flow.id)).toEqual([]);
  });
});

describe("a run that pauses", () => {
  const NOW = new Date();
  async function paused(extra?: FlowAction[]) {
    const made = await review(extra);
    await turn(made, {});
    const [request] = await db.table("reviewRequests").list({ flowId: made.flow.id });
    const [run] = await runsOf(made.flow.id);
    return { made, request, run };
  }
  const decide = async (id: string, status: "approved" | "rejected" | "expired") => {
    await db.decideReviewRequest(id, { status, decision: {}, decidedBy: null, decidedByName: null, decidedAt: NOW.toISOString() });
    await resumeReviewedConversation({ db }, id);
  };

  it("waits as one row and goes on as the same row once approved", async () => {
    const { made, request, run } = await paused();
    expect(run).toMatchObject({ state: "waiting", finishedAt: null });
    expect(run.steps.map((step) => step.state)).toEqual(["succeeded", "waiting"]);
    await decide(request.id, "approved");
    const rows = await runsOf(made.flow.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: run.id, state: "succeeded", ran: ["custom_message", "human_review", "custom_message"] });
    expect(rows[0].steps.map((step) => step.path)).toEqual(["0", "1", "2"]);
    expect(rows[0].finishedAt).toBeTruthy();
  });

  it.each([["rejected", "The review was rejected."], ["expired", "The review expired."]] as const)(
    "is stopped when the review is %s", async (status, detail) => {
      const { made, request } = await paused();
      await decide(request.id, status);
      const rows = await runsOf(made.flow.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ state: "stopped", steps: [{ state: "succeeded" }, { state: "stopped", detail }] });
    });

  it("is stopped when the Flow was switched off during the wait", async () => {
    const { made, request } = await paused();
    await db.updateFlow(made.flow.id, { enabled: false });
    await decide(request.id, "approved");
    expect((await runsOf(made.flow.id))[0].state).toBe("stopped");
  });

  it("keeps every step when the approval is recorded before the pause", async () => {
    const { saveFlowRun, resumeFlowRun } = await import("./flow-run");
    const { made } = await paused();
    const meta = { organizationId: DEMO_ORG.id, trigger: "message" as const, conversationId: null };
    const step = (path: string, state: "succeeded" | "waiting") => ({ path, type: "custom_message", state, durationMs: 1 });
    const draft = { id: "race-run", flowId: made.flow.id, assistantId: made.assistant.id };
    await resumeFlowRun(db, { ...draft, steps: [step("2", "succeeded")] }, meta);
    await saveFlowRun(db, { ...draft, steps: [step("0", "succeeded"), step("1", "waiting")] }, meta);
    const row = await db.table("httpFlowRuns").get("race-run");
    expect(row?.state).toBe("succeeded");
    expect(row?.steps.map((s) => [s.path, s.state])).toEqual([["0", "succeeded"], ["1", "succeeded"], ["2", "succeeded"]]);
  });
});

describe("a Flow with a Branch", () => {
  const branch: FlowActionStep = { id: "b", action: "branch", settings: { branch: { paths: [
    { id: "found", label: "Order found", rules: [{ id: "r", kind: "value", variable: "order", operator: "has_value" }] },
  ] } } };
  const say = (id: string, customMessage: string, pathId?: string): FlowActionStep => ({
    id, action: "custom_message", settings: {}, customMessage, ...(pathId && { path: { branchId: "b", pathId } }),
  });
  const lookup: FlowActionStep = { id: "api", action: "api_request", settings: { api_request: {
    method: "GET", url: "https://api.example.com/orders", jsonPaths: [{ id: "j", path: "id", variable: "order" }],
  } } };
  const branched = (...steps: FlowActionStep[]) => flowOf(steps.map((step) => step.action), { steps });
  const steps = [lookup, branch, say("yes", "We found {{order}}.", "found"), say("no", "No such order.", "else"), say("end", "Bye.")];
  const found = () => vi.mocked(egressFetch).mockResolvedValue({
    response: { status: 200, ok: true, headers: new Headers(), text: '{"id":"A-1"}' }, finalUrl: "",
  } as never);

  it("runs the Path an earlier request decided, then the shared steps, and records it", async () => {
    found();
    const made = await branched(...steps);
    const body = await turn(made);
    expect(body).toContain("We found A-1.");
    expect(body).toContain("Bye.");
    expect(body).not.toContain("No such order.");
    expect(body).not.toContain("Path taken");
    const [run] = await runsOf(made.flow.id);
    expect(run.steps.map(({ path, type, detail }) => [path, type, detail])).toEqual([
      ["0", "api_request", undefined],
      ["1", "branch", "Path taken: Order found"],
      ["2", "custom_message", undefined],
      ["4", "custom_message", undefined],
    ]);
  });

  it("takes Otherwise when the request failed, and names the Path in the Preview", async () => {
    const made = await branched(...steps);
    const body = await turn(made, { keyResolution: { surface: "preview" } });
    expect(body).toContain("No such order.");
    expect(body).toContain("Path taken: Otherwise");
  });

  it("still answers when nothing runs in the Path", async () => {
    const made = await branched(branch, say("yes", "Found.", "found"));
    expect(await turn(made)).toContain("Is there anything else I can help you with?");
    expect((await runsOf(made.flow.id))[0].state).toBe("succeeded");
  });

  it("goes on in the same Path after a Human review inside it", async () => {
    found();
    const gate: FlowActionStep = { id: "gate", action: "human_review", path: { branchId: "b", pathId: "found" }, settings: { human_review: {
      title: "Approve", assignees: [DEMO_MEMBER.email], channel: "email", senderConnectionId: "mail-1", inputs: [{ id: "ok", label: "OK", type: "short_text" }],
    } } };
    const made = await branched(lookup, branch, gate, say("yes", "Approved {{order}}.", "found"), say("no", "No such order.", "else"), say("end", "Bye."));
    await turn(made, {});
    const [request] = await db.table("reviewRequests").list({ flowId: made.flow.id });
    await db.decideReviewRequest(request.id, { status: "approved", decision: {}, decidedBy: null, decidedByName: null, decidedAt: new Date().toISOString() });
    await resumeReviewedConversation({ db }, request.id);
    const [run] = await runsOf(made.flow.id);
    expect(run.state).toBe("succeeded");
    expect(run.steps.map((step) => step.path)).toEqual(["0", "1", "2", "3", "5"]);
    const messages = JSON.stringify(await db.listMessages(run.conversationId!));
    expect(messages).toContain("Approved A-1.");
    expect(messages).not.toContain("No such order.");
  });
});
