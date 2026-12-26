import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./egress", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./egress")>()),
  egressFetch: vi.fn(),
}));

import { buildPublicationConfig, type Flow, type FlowActionSettings, type FlowInput, type FlowTriggerSettings } from "@agent-hub/core";
import { DEMO_ORG, getMockDb } from "@agent-hub/db";
import { egressFetch } from "./egress";
import { EVENT_FLOW_RUNS_PER_HOUR } from "./event-flow-run";
import { alertKeys } from "./health";
import { registerRuntimeHost, resetRuntimeHost } from "./host";
import { runDueJobs } from "./jobs";

/** Flows an internal event starts, from the event in the store to the run it leaves. */

const db = getMockDb();
const fetchMock = vi.mocked(egressFetch);
const respond = (status: number) => fetchMock.mockResolvedValueOnce({
  response: { status, ok: status < 300, headers: new Headers(), text: "{}" }, finalUrl: "https://api.example.com/",
} as never);

const API: FlowActionSettings = { api_request: { url: "https://api.example.com/hook", method: "POST", bodyTemplate: '{"text":"{{workflow.message}}","score":"{{event.score}}"}' } };
const LOW: FlowTriggerSettings = { internalEvent: { type: "conversation.rated" } };

async function published(input: Partial<FlowInput> = {}) {
  const assistant = await db.createAssistant(DEMO_ORG.id, { title: "Support" });
  const flow = await db.createFlow(assistant.id, {
    name: "On an event", trigger: "internal_event", triggerSettings: LOW, actions: ["api_request", "improvement"], actionSettings: API, ...input,
  });
  await publish(assistant.id);
  return { assistant, flow };
}
async function publish(assistantId: string) {
  const assistant = (await db.getAssistant(assistantId))!;
  await db.createPublication(assistantId, buildPublicationConfig(assistant, await db.listFlows(assistantId), [], []), null);
}
async function rate(assistantId: string, csatScore: number) {
  const conversation = await db.createConversation({ assistantId, subjectType: "visitor", subjectId: crypto.randomUUID(), title: "" });
  await db.updateConversationMetadata(conversation.id, { csatScore });
  return conversation.id;
}
const drain = (now = new Date(Date.now() + 180_000)) => runDueJobs({ db }, { kinds: ["run_event_flow"], now, limit: 50 });
const runsOf = (flow: Pick<Flow, "id">) => db.table("httpFlowRuns").list({ flowId: flow.id });
const alertOf = async (key: string) => (await db.listAlerts(DEMO_ORG.id)).find((alert) => alert.sourceKey === key && alert.status === "active");

beforeEach(async () => {
  fetchMock.mockReset();
  await drain();
});
afterEach(() => vi.restoreAllMocks());

describe("a Flow that an event starts", () => {
  it("runs the published steps with the event's values and records the run", async () => {
    const { assistant, flow } = await published();
    respond(200);
    const conversationId = await rate(assistant.id, 2);
    expect((await drain()).succeeded).toBe(1);

    const body = JSON.parse(String((fetchMock.mock.calls[0] as unknown[]).map((arg) => JSON.stringify(arg)).join("")).match(/\{\\"text.*?\\"\}/)![0].replaceAll('\\"', '"'));
    expect(body).toEqual({ text: `Low rating, 2 of 5, in Support. https://ciele.app/inbox?conversation=${conversationId}`, score: "2" });
    const [run] = await runsOf(flow);
    expect(run).toMatchObject({
      trigger: "internal_event", eventType: "conversation.rated", conversationId, state: "succeeded", ran: ["api_request", "improvement"],
    });
    expect(run!.publicationId).not.toBeNull();
    expect(run!.finishedAt).not.toBeNull();
    const improvements = await db.listImprovements(DEMO_ORG.id);
    expect(improvements.some((item) => item.title === "Review: Low rating, 2 of 5, in Support.")).toBe(true);
  });

  it("reads the score that stands, and its own limit", async () => {
    const { assistant, flow } = await published({ actions: ["improvement"] });
    await rate(assistant.id, 3);
    const changed = await rate(assistant.id, 1);
    await db.updateConversationMetadata(changed, { csatScore: 5 });
    await drain();
    expect(await runsOf(flow)).toEqual([]);

    const wide = await published({ actions: ["improvement"], triggerSettings: { internalEvent: { type: "conversation.rated", maxScore: 4 } } });
    await rate(wide.assistant.id, 4);
    await drain();
    expect(await runsOf(wide.flow)).toHaveLength(1);
  });

  it("waits two minutes before it reads a rating", async () => {
    const { assistant, flow } = await published({ actions: ["improvement"] });
    await rate(assistant.id, 1);
    expect((await drain(new Date(Date.now() + 60_000))).claimed).toBe(0);
    expect(await runsOf(flow)).toEqual([]);
  });

  it.each<[string, (made: Awaited<ReturnType<typeof published>>) => Promise<unknown>]>([
    ["turned off", ({ flow }) => db.updateFlow(flow.id, { enabled: false })],
    ["deleted", ({ flow }) => db.deleteFlow(flow.id)],
    ["given another trigger", ({ flow }) => db.updateFlow(flow.id, { trigger: "message" })],
    ["unpublished", ({ assistant }) => db.deletePublications(assistant.id)],
  ])("does not run once it is %s, even for an event already queued", async (_name, stop) => {
    const made = await published({ actions: ["improvement"] });
    await rate(made.assistant.id, 1);
    await stop(made);
    expect(await drain()).toMatchObject({ retried: 0, failed: 0 });
    expect(await runsOf(made.flow)).toEqual([]);
  });

  it("runs what is published, not what was edited since", async () => {
    const { assistant, flow } = await published({ actions: ["improvement"] });
    await db.updateFlow(flow.id, { triggerSettings: { internalEvent: { type: "feedback.negative" } }, actions: ["api_request"] });
    await rate(assistant.id, 1);
    await drain();
    expect((await runsOf(flow)).map((run) => run.ran)).toEqual([["improvement"]]);

    const off = await published({ actions: ["improvement"] });
    await db.updateFlow(off.flow.id, { enabled: false });
    await publish(off.assistant.id);
    await db.updateFlow(off.flow.id, { enabled: true });
    await rate(off.assistant.id, 1);
    await drain();
    expect(await runsOf(off.flow)).toEqual([]);
  });

  it("records a failed step, goes on, raises an Alert, and clears it with the next good run", async () => {
    const { assistant, flow } = await published();
    respond(503);
    await rate(assistant.id, 1);
    await drain();
    const [run] = await runsOf(flow);
    expect(run).toMatchObject({ state: "failed", failedAction: "api_request", ran: ["api_request", "improvement"] });
    expect(await alertOf(alertKeys.eventFlow(flow.id))).toMatchObject({ title: "Flow failed: On an event", type: "system" });

    respond(200);
    await rate(assistant.id, 1);
    await drain();
    expect(await alertOf(alertKeys.eventFlow(flow.id))).toBeUndefined();
  });

  it("goes on after a step that throws", async () => {
    const { assistant, flow } = await published();
    fetchMock.mockImplementationOnce(() => { throw new Error("socket"); });
    await rate(assistant.id, 1);
    await drain();
    expect((await runsOf(flow))[0]).toMatchObject({ state: "failed", ran: ["api_request", "improvement"] });
  });

  it("skips the run above the hourly limit and says so", async () => {
    const { assistant, flow } = await published({ actions: ["improvement"] });
    const add = (createdAt: string) => db.table("httpFlowRuns").insert({
      organizationId: DEMO_ORG.id, assistantId: assistant.id, flowId: flow.id, publicationId: null, createdAt,
      ran: [], failedAction: null, failedMessage: null, durationMs: 0,
    });
    for (let index = 0; index < EVENT_FLOW_RUNS_PER_HOUR; index += 1) await add(new Date(Date.now() - 1000).toISOString());
    await rate(assistant.id, 1);
    await drain();
    expect((await runsOf(flow)).filter((run) => run.trigger === "internal_event")).toEqual([]);
    expect(await alertOf(alertKeys.eventFlowLimit(flow.id))).toMatchObject({ title: "Flow skipped events: On an event" });

    // An hour later the same runs no longer count.
    const later = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 2 * 3_600_000);
    await rate(assistant.id, 1);
    await runDueJobs({ db }, { kinds: ["run_event_flow"], now: new Date(Date.now() + 180_000), limit: 50 });
    later.mockRestore();
    expect((await runsOf(flow)).filter((run) => run.trigger === "internal_event")).toHaveLength(1);
    expect(await alertOf(alertKeys.eventFlowLimit(flow.id))).toBeUndefined();
  });

  it("repeats nothing when a started run is claimed again", async () => {
    const { assistant, flow } = await published();
    const conversationId = await rate(assistant.id, 1);
    const id = `event-flow:rated:${conversationId}:${flow.id}`;
    await db.table("httpFlowRuns").insert({
      id, organizationId: DEMO_ORG.id, assistantId: assistant.id, flowId: flow.id, publicationId: null, trigger: "internal_event",
      eventType: "conversation.rated", state: "stopped", ran: [], failedAction: null, failedMessage: null, durationMs: 0,
    });
    expect((await drain()).succeeded).toBe(1);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await db.table("httpFlowRuns").get(id)).toMatchObject({ state: "failed", failedMessage: "The run was interrupted and was not repeated." });
    expect(await alertOf(alertKeys.eventFlow(flow.id))).toBeDefined();
  });

  it("retries a failure that comes before the first step", async () => {
    const { assistant, flow } = await published({ actions: ["improvement"] });
    await rate(assistant.id, 1);
    vi.spyOn(db, "getLatestPublication").mockRejectedValueOnce(new Error("database is away"));
    expect(await drain()).toMatchObject({ retried: 1 });
    expect(await runsOf(flow)).toEqual([]);
    expect(await drain(new Date(Date.now() + 900_000))).toMatchObject({ succeeded: 1 });
    expect(await runsOf(flow)).toHaveLength(1);
  });
});

describe("Create task", () => {
  const TASK: Partial<FlowInput> = {
    actions: ["create_task"],
    actionSettings: { create_task: { projectId: "p1", title: "Call back\n{{event.assistantName}}", priority: "high" } },
  };
  afterEach(resetRuntimeHost);

  it("hands the host a task that says what happened", async () => {
    const createFlowTask = vi.fn(async () => {});
    registerRuntimeHost({ createFlowTask });
    const { assistant, flow } = await published(TASK);
    const conversationId = await rate(assistant.id, 1);
    await drain();
    expect(createFlowTask).toHaveBeenCalledExactlyOnceWith({
      organizationId: DEMO_ORG.id, projectId: "p1", title: "Call back Support", priority: "high",
      description: `Low rating, 1 of 5, in Support. https://ciele.app/inbox?conversation=${conversationId}`,
      conversationId,
    });
    expect((await runsOf(flow))[0]).toMatchObject({ state: "succeeded", ran: ["create_task"] });
  });

  it("titles the task with the event when no title was written", async () => {
    const createFlowTask = vi.fn(async (_task: { title: string }) => {});
    registerRuntimeHost({ createFlowTask });
    const { assistant } = await published({ ...TASK, actionSettings: { create_task: { projectId: "p1" } } });
    await rate(assistant.id, 1);
    await drain();
    expect(createFlowTask.mock.calls[0]![0].title).toMatch(/^Low rating, 1 of 5, in Support\. https:/);
  });

  it("records a refused task, and a host without tasks", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    registerRuntimeHost({ createFlowTask: async () => { throw new Error("archived"); } });
    const { assistant, flow } = await published(TASK);
    await rate(assistant.id, 1);
    await drain();
    expect((await runsOf(flow))[0]).toMatchObject({ state: "failed", failedMessage: expect.stringMatching(/could not be created/) });
    expect(await alertOf(alertKeys.eventFlow(flow.id))).toBeDefined();
    resetRuntimeHost();
    await rate(assistant.id, 1);
    await drain();
    expect((await runsOf(flow))[0]).toMatchObject({ state: "failed", failedMessage: "Tasks are not available here." });
  });
});
