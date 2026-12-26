import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Assistant, Flow, FlowActionStep, FlowRun, WaitSettings } from "@agent-hub/core";
import { DEMO_ORG, getMockDb } from "@agent-hub/db";
import { runDueJobs } from "./jobs";
import { streamConversationTurn } from "./turn";

/** Pauses that end inside the Conversation, driven through real turns. */

const db = getMockDb();
const visitor = () => ({ subjectId: crypto.randomUUID(), conversationId: null as string | null });
type Visitor = ReturnType<typeof visitor>;

const say = (id: string, customMessage: string, pathId?: string): FlowActionStep => ({
  id, action: "custom_message", settings: {}, customMessage, ...(pathId && { path: { branchId: "b", pathId } }),
});
const choice: FlowActionStep = { id: "b", action: "branch", settings: { branch: {
  mode: "choice", question: "What do you need?",
  paths: [{ id: "refund", label: "A refund" }, { id: "order", label: "My  order" }],
} } };

async function flowOf(...steps: FlowActionStep[]) {
  const assistant = await db.createAssistant(DEMO_ORG.id, { title: "Waits" });
  const saved = await db.createFlow(assistant.id, { name: "Support", actions: steps.map((step) => step.action), actionSettings: { steps } });
  return { assistant, flow: { ...saved, isDefault: true } as Flow };
}
type Made = { assistant: Assistant; flow: Flow };

async function send({ assistant, flow }: Made, who: Visitor, message: string, turnId: string = crypto.randomUUID(), extra: { publicationId?: string; keyResolution?: { surface: "preview" } } = {}) {
  const stream = await streamConversationTurn({
    db, assistant, flows: [flow], connections: [], organizationId: DEMO_ORG.id, subjectType: "visitor", subjectId: who.subjectId,
    conversationId: who.conversationId, message, turnId, signal: new AbortController().signal, ...extra,
  });
  const body = await new Response(stream).text();
  who.conversationId ??= JSON.parse(body.split("\n")[0]).conversationId;
  return body;
}
const run = async (flowId: string): Promise<FlowRun[]> => db.table("httpFlowRuns").list({ flowId }, { orderBy: "createdAt", ascending: true });
const pending = async (who: Visitor) => (await db.getConversation(who.conversationId!))?.metadata.pendingWait ?? null;

describe("the Visitor's choice", () => {
  const made = () => flowOf(say("hi", "Hello."), choice, say("r", "Refund started.", "refund"), say("o", "Order found.", "order"), say("end", "Bye."));

  it("asks with one button per Path and stops", async () => {
    const flow = await made();
    const who = visitor();
    const body = await send(flow, who, "help");
    expect(body).toContain('"text":"What do you need?"');
    expect(body.match(/"buttonType":"send_text"/g)).toHaveLength(2);
    expect(body).not.toContain("Bye.");
    expect(await pending(who)).toMatchObject({ until: "choice" });
    expect((await run(flow.flow.id))[0].state).toBe("waiting");
  });

  it.each(["A refund", "  a REFUND "])("goes on in the chosen Path for %j, in the Visitor's own turn", async (label) => {
    const flow = await made();
    const who = visitor();
    await send(flow, who, "help");
    const body = await send(flow, who, label);
    expect(body).toContain("Refund started.");
    expect(body).toContain("Bye.");
    expect(body).not.toContain("Order found.");
    expect(body).not.toContain("Hello.");
    expect(await pending(who)).toBeNull();
    const messages = await db.listMessages(who.conversationId!);
    expect(messages.map((message) => message.role)).toEqual(["user", "assistant", "user", "assistant"]);
    const [only, ...rest] = await run(flow.flow.id);
    expect(rest).toEqual([]);
    expect(only).toMatchObject({ state: "succeeded" });
    expect(only.steps[1]).toMatchObject({ type: "branch", state: "succeeded", detail: "Path taken: A refund" });
  });

  it("runs the Flow as it was when the Visitor was asked", async () => {
    const flow = await made();
    const who = visitor();
    await send(flow, who, "help");
    await db.updateFlow(flow.flow.id, { actions: ["custom_message"], actionSettings: { steps: [say("x", "Edited.")] } });
    expect(await send(flow, who, "my order")).toContain("Order found.");
  });

  it("does not take the request that asked, sent again, for an answer", async () => {
    const flow = await made();
    const who = visitor();
    await send(flow, who, "help", "first");
    await send(flow, who, "help", "first");
    expect(await send(flow, who, "A refund")).toContain("Refund started.");
  });

  it("closes the choice on any other text and answers it as usual", async () => {
    const flow = await made();
    const who = visitor();
    await send(flow, who, "help");
    expect(await send(flow, who, "something else")).toContain("Hello.");
    const runs = await run(flow.flow.id);
    expect(runs.map((item) => item.state).sort()).toEqual(["stopped", "waiting"]);
  });

  it("treats the button of a closed choice as ordinary text", async () => {
    const flow = await made();
    const who = visitor();
    await send(flow, who, "help");
    await send(flow, who, "A refund");
    expect(await send(flow, who, "My order")).toContain("Hello.");
  });

  it("answers a repeated request once", async () => {
    const flow = await made();
    const who = visitor();
    await send(flow, who, "help");
    await send(flow, who, "A refund", "click-1");
    expect(await send(flow, who, "A refund", "click-1")).toContain("Refund started.");
    expect(await db.listMessages(who.conversationId!)).toHaveLength(4);
  });

  it("continues for one of two messages that arrive together", async () => {
    const flow = await made();
    const who = visitor();
    await send(flow, who, "help");
    const bodies = await Promise.all([send(flow, who, "A refund"), send(flow, who, "My order")]);
    const continued = bodies.filter((body) => /Refund started|Order found/.test(body));
    expect(continued).toHaveLength(1);
  });

  it("does not continue a Flow that was disabled in between", async () => {
    const flow = await made();
    const who = visitor();
    await send(flow, who, "help");
    await db.updateFlow(flow.flow.id, { enabled: false });
    const body = await send(flow, who, "A refund");
    expect(body).not.toContain("Refund started.");
    expect((await run(flow.flow.id))[0]).toMatchObject({ state: "stopped" });
  });

  it("offers more help when nothing runs in the chosen Path", async () => {
    const flow = await flowOf(choice, say("o", "Order found.", "order"));
    const who = visitor();
    await send(flow, who, "help");
    expect(await send(flow, who, "A refund")).toContain("Is there anything else I can help you with?");
  });
});

describe("a timed Wait", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"] }));
  afterEach(() => void vi.useRealTimers());

  const wait = (over: Partial<WaitSettings> = {}, id = "w"): FlowActionStep => ({ id, action: "wait", settings: { wait: { amount: 2, unit: "hours", ...over } } });
  const made = (over: Partial<WaitSettings> = {}) => flowOf(say("hi", "One moment."), wait(over), say("end", "Here is the rest."));
  const later = (minutes: number) => void vi.setSystemTime(Date.now() + minutes * 60_000);
  const drain = () => runDueJobs({ db }, { kinds: ["resume_flow_wait"], now: new Date() });
  const said = async (who: Visitor) => JSON.stringify((await db.listMessages(who.conversationId!)).filter((message) => message.role === "assistant").map((message) => message.content));
  async function paused(over: Partial<WaitSettings> = {}) {
    const flow = await made(over);
    const who = visitor();
    const body = await send(flow, who, "help");
    return { flow, who, body };
  }
  /** Lets the time pass and drains: the Flow must end without a word. */
  async function endsSilently({ flow, who }: { flow: Made; who: Visitor }) {
    later(121);
    await drain();
    expect(await said(who)).not.toContain("Here is the rest.");
    expect(await pending(who)).toBeNull();
    expect((await run(flow.flow.id))[0]).toMatchObject({ state: "stopped" });
  }

  it("pauses, never goes on early, and goes on once", async () => {
    const { flow, who, body } = await paused();
    expect(body).toContain('"type":"wait"');
    expect(body).not.toContain("Here is the rest.");
    expect(await pending(who)).toMatchObject({ until: "time", resumeAt: expect.any(String) });
    expect((await run(flow.flow.id))[0].state).toBe("waiting");
    later(119);
    expect((await drain()).claimed).toBe(0);
    later(2);
    await Promise.all([drain(), drain()]);
    await drain();
    const messages = await db.listMessages(who.conversationId!);
    expect(messages.map((message) => message.role)).toEqual(["user", "assistant", "assistant"]);
    expect(messages[2]!.requestId).toMatch(/^wait-/);
    expect(JSON.stringify(messages[2]!.content)).toContain("Here is the rest.");
    expect(await pending(who)).toBeNull();
    const runs = await run(flow.flow.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ state: "succeeded" });
    expect(runs[0].steps.map(({ type, state }) => [type, state])).toEqual([["custom_message", "succeeded"], ["wait", "succeeded"], ["custom_message", "succeeded"]]);
  });

  it("waits again at the next Wait", async () => {
    const flow = await flowOf(wait(), say("m", "Halfway."), wait({ amount: 1 }, "w2"), say("end", "Here is the rest."));
    const who = visitor();
    await send(flow, who, "help");
    later(121);
    await drain();
    expect(await said(who)).toContain("Halfway.");
    expect(await said(who)).not.toContain("Here is the rest.");
    expect(await pending(who)).toMatchObject({ until: "time" });
    later(61);
    await drain();
    expect(await said(who)).toContain("Here is the rest.");
  });

  it("does not report an approval when nothing follows", async () => {
    const flow = await flowOf(say("hi", "Hello."), wait());
    const who = visitor();
    await send(flow, who, "help");
    later(121);
    await drain();
    expect(await said(who)).not.toContain("approved");
  });

  it("ends at once when the Visitor writes again, and answers them", async () => {
    const state = await paused();
    later(1);
    expect(await send(state.flow, state.who, "never mind")).toContain("One moment.");
    const runs = await run(state.flow.flow.id);
    expect(runs.map((item) => item.state).sort()).toEqual(["stopped", "waiting"]);
    later(119);
    await drain();
    expect((await said(state.who)).match(/Here is the rest/g)).toBeNull();
    later(2);
    await drain();
    expect((await said(state.who)).match(/Here is the rest/g)).toHaveLength(1);
  });

  it("is not ended by the request that started it, sent again", async () => {
    const flow = await made();
    const who = visitor();
    await send(flow, who, "help", "first");
    await send(flow, who, "help", "first");
    later(121);
    await drain();
    expect(await said(who)).toContain("Here is the rest.");
  });

  it("goes on after a message when its step says so", async () => {
    const { flow, who } = await paused({ stopIfVisitorWrites: false });
    later(1);
    await send(await flowOf(say("x", "Other.")).then((other) => ({ ...other, assistant: flow.assistant })), who, "a question");
    later(121);
    await drain();
    expect(await said(who)).toContain("Here is the rest.");
  });

  it("ends silently when a person holds the Conversation", async () => {
    const state = await paused();
    await db.takeOverConversation({ conversationId: state.who.conversationId!, memberId: "u-dana", memberName: "Dana", now: new Date().toISOString() });
    await endsSilently(state);
  });

  it("ends silently when a message was saved for a person who then left", async () => {
    const state = await paused();
    later(1);
    await db.appendMessage({ conversationId: state.who.conversationId!, requestId: "held", role: "user", content: [{ type: "text", text: "hello?" }] });
    await endsSilently(state);
  });

  it("ends silently, and at once, when the Flow is switched off", async () => {
    const state = await paused();
    await db.updateFlow(state.flow.flow.id, { enabled: false });
    expect((await drain()).claimed).toBe(1);
    await endsSilently(state);
  });

  it("ends silently when the Assistant is unpublished", async () => {
    const flow = await made();
    const { assistant } = flow;
    const publication = await db.createPublication(assistant.id, { assistant, flows: [flow.flow], skills: [], collections: [] } as never);
    const who = visitor();
    await send(flow, who, "help", undefined, { publicationId: publication.id });
    await db.deletePublications(assistant.id);
    await endsSilently({ flow, who });
  });

  it("does not wait in the Preview", async () => {
    const flow = await made();
    const who = visitor();
    const body = await send(flow, who, "help", undefined, { keyResolution: { surface: "preview" } });
    expect(body).toContain('"waitId":null');
    expect(body).toContain("Here is the rest.");
    expect(await pending(who)).toBeNull();
  });

  it("stops where a Wait cannot be saved", async () => {
    const flow = await made();
    const spy = vi.spyOn(db, "openFlowGate").mockRejectedValueOnce(new Error("down"));
    const body = await send(flow, visitor(), "help");
    spy.mockRestore();
    expect(body).toContain("Sorry, I can't continue with this request right now.");
    expect(body).not.toContain("Here is the rest.");
    expect((await run(flow.flow.id))[0].state).toBe("failed");
  });
});
