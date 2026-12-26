import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as engine from "./engine";
import { ACTION_HANDLERS } from "./actions";
import type { Assistant, Flow, RuntimeEventInput, TurnTimings } from "@agent-hub/core";
import { defaultChannelAvailability, buildPublicationConfig, openedConversationId } from "@agent-hub/core";
import type { Db } from "@agent-hub/db";
import { DEMO_ORG, getMockDb } from "@agent-hub/db";

import type { ChatReplyPart } from "./types";
import {
  RECENT_HISTORY_LIMIT,
  readFlowTrustTier,
  replayableTrailingParts,
  streamConversationTurn,
  turnConnectionKind,
} from "./turn";
import {
  registerEnterpriseCapabilities,
  resetEnterpriseCapabilities,
} from "./ee";
import { needsWatchEscalation } from "./trust";
import type { RuntimeEvent } from "./types";

/**
 * The Conversation Turn module (see context.md), tested through its public
 * interface with the in-memory Db. With no Provider Connections the engine
 * takes the deterministic no-model path (ADR-0003), so these tests run
 * offline and cover what the module owns: conversation get-or-create with
 * the subject+assistant ownership guard, message persistence with flow
 * markers, and the ndjson stream framing.
 */

const db = getMockDb();

async function fixture() {
  const assistant = await db.createAssistant(DEMO_ORG.id, {
    title: "Turn Test Assistant",
  });
  const flows = await db.listFlows(assistant.id);
  return { assistant, flows };
}

async function runTurn(input: {
  assistant: Assistant;
  flows: Flow[];
  subjectType?: "visitor" | "sso";
  subjectId?: string;
  verifiedIdentity?: { subjectId: string; claim?: { name: string; value: string } };
  conversationId?: string | null;
  message?: string;
  faqQuestion?: boolean;
  turnId?: string;
  signal?: AbortSignal;
  standingContext?: readonly string[];
}): Promise<RuntimeEvent[]> {
  const stream = await streamConversationTurn({
    db,
    assistant: input.assistant,
    flows: input.flows,
    connections: [],
    organizationId: DEMO_ORG.id,
    subjectType: input.subjectType ?? "visitor",
    subjectId: input.subjectId ?? "visitor-1",
    verifiedIdentity: input.verifiedIdentity,
    conversationId: input.conversationId ?? null,
    message: input.message ?? "hello there",
    turnId: input.turnId,
    faqQuestion: input.faqQuestion,
    signal: input.signal ?? new AbortController().signal,
    standingContext: input.standingContext,
  });
  const text = await new Response(stream).text();
  return text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as RuntimeEvent);
}

function doneEvent(events: RuntimeEvent[]) {
  const done = events.at(-1);
  if (done?.type !== "done") throw new Error(`last event was ${done?.type}`);
  return done;
}

describe("a Conversation a person is answering (#1082, #1083)", () => {
  it("saves the Visitor's message and starts no turn while held, then answers again after release", async () => {
    const spy = vi.spyOn(engine, "runAssistantChat");
    try {
      const { assistant, flows } = await fixture();
      const first = await runTurn({ assistant, flows, message: "first question" });
      const conversationId = doneEvent(first).conversationId;
      const callsBefore = spy.mock.calls.length;

      await db.takeOverConversation({
        conversationId,
        memberId: "u-dana",
        memberName: "Dana",
        now: new Date().toISOString(),
      });
      const held = await runTurn({ assistant, flows, conversationId, message: "are you a person?" });
      expect(held.map((event) => event.type)).toEqual(["turn", "operator", "done"]);
      expect(held[1]).toMatchObject({ type: "operator", state: "held", operatorName: "Dana" });
      expect(spy.mock.calls.length).toBe(callsBefore);
      const transcript = await db.listMessages(conversationId);
      expect(transcript.at(-1)).toMatchObject({
        role: "user",
        content: [{ type: "text", text: "are you a person?" }],
      });

      await db.releaseConversation({ conversationId, memberId: "u-dana" });
      const after = await runTurn({ assistant, flows, conversationId, message: "thanks" });
      expect(after.some((event) => event.type === "operator")).toBe(false);
      expect(doneEvent(after).messageId).not.toBeNull();
    } finally {
      spy.mockRestore();
    }
  });

  it("holds the AI back while the Visitor waits, and lets it answer once the wait runs out", async () => {
    const { assistant, flows } = await fixture();
    const first = await runTurn({ assistant, flows, message: "hello" });
    const conversationId = doneEvent(first).conversationId;
    await db.startConversationWait({
      conversationId,
      helpDeskId: "desk",
      channelId: "live",
      timeoutMinutes: 5,
      now: new Date().toISOString(),
    });
    const waiting = await runTurn({ assistant, flows, conversationId, message: "anyone there?" });
    expect(waiting[1]).toMatchObject({ type: "operator", state: "waiting", operatorName: null });

    await db.startConversationWait({
      conversationId,
      helpDeskId: "desk",
      channelId: "live",
      timeoutMinutes: 5,
      now: new Date(Date.now() - 6 * 60_000).toISOString(),
    });
    const expired = await runTurn({ assistant, flows, conversationId, message: "still there?" });
    expect(expired.some((event) => event.type === "operator")).toBe(false);
    expect(doneEvent(expired).messageId).not.toBeNull();
  });
});

describe("streamConversationTurn", () => {
  it("records why the turn ended on the done event and on its telemetry", async () => {
    const { assistant, flows } = await fixture();
    const captured: RuntimeEventInput[] = [];
    const spyDb: Db = {
      ...db,
      async recordRuntimeEvent(event) {
        captured.push(event);
        return db.recordRuntimeEvent(event);
      },
    };
    const stream = await streamConversationTurn({
      db: spyDb,
      assistant,
      flows,
      connections: [],
      organizationId: DEMO_ORG.id,
      subjectType: "visitor",
      subjectId: "visitor-outcome",
      conversationId: null,
      message: "hello there",
      signal: new AbortController().signal,
    });
    const events = (await new Response(stream).text())
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as RuntimeEvent);
    expect(doneEvent(events).outcome).toBe("answered");
    expect(captured.find((e) => e.kind === "chat_turn")).toMatchObject({
      status: "succeeded",
      outcome: "answered",
    });
  });


  it("passes host context to Assistant turns without storing it as a user message", async () => {
    const spy = vi.spyOn(engine, "runAssistantChat");
    try {
      const { assistant, flows } = await fixture();
      const context = "Untrusted Slack context: the deadline is Friday.";
      const events = await runTurn({ assistant, flows, standingContext: [context] });
      expect(spy.mock.calls[0][0].memoryDocuments).toEqual([context]);
      const messages = await db.listMessages(doneEvent(events).conversationId);
      expect(JSON.stringify(messages)).not.toContain(context);
    } finally { spy.mockRestore(); }
  });
  it("records action_failed when an action threw and the turn answered with the fallback", async () => {
    const { assistant } = await fixture();
    await db.createFlow(assistant.id, {
      name: "Broken improvement",
      description: "my parcel never arrived",
      actions: ["improvement"],
    });
    const flows = await db.listFlows(assistant.id);
    const broken = vi
      .spyOn(ACTION_HANDLERS, "improvement")
      .mockRejectedValue(new Error("provider down"));
    try {
      const events = await runTurn({ assistant, flows, message: "my parcel never arrived" });
      expect(doneEvent(events).outcome).toBe("action_failed");
    } finally {
      broken.mockRestore();
    }
  });

  it("replays a completed turn without duplicating messages or effects", async () => {
    const { assistant } = await fixture();
    await db.createFlow(assistant.id, {
      name: "Idempotent improvement",
      description: "I have a refund request",
      actions: ["improvement"],
    });
    const flows = await db.listFlows(assistant.id);
    const turnId = "00000000-0000-4000-8000-000000000301";
    const before = await db.listImprovements(DEMO_ORG.id);
    const first = await runTurn({
      assistant,
      flows,
      message: "I have a refund request",
      turnId,
    });
    const replay = await runTurn({
      assistant,
      flows,
      message: "I have a refund request",
      turnId,
    });

    expect(first.find((event) => event.type === "flow")).toMatchObject({
      flowName: "Idempotent improvement",
    });
    expect(doneEvent(replay).messageId).toBe(doneEvent(first).messageId);
    expect(doneEvent(first).outcome).toBe("answered");
    // The Widget derives this id before the answer names it, and stores it.
    expect(doneEvent(first).conversationId).toBe(openedConversationId(assistant.id, turnId));
    // The stored reply is re-emitted; why the original ended is not re-derived.
    expect(doneEvent(replay).outcome).toBe("replayed");
    expect(await db.listMessages(doneEvent(first).conversationId)).toHaveLength(2);
    expect(await db.listImprovements(DEMO_ORG.id)).toHaveLength(
      before.length + 1
    );
  });

  it("answers a turn the Visitor left mid-answer when it is sent again under its stored id", async () => {
    const { assistant, flows } = await fixture();
    const leaving = new AbortController();
    const spy = vi.spyOn(engine, "runAssistantChat").mockImplementationOnce(async () => {
      // The page changed while the answer was being written.
      leaving.abort();
      throw new DOMException("aborted", "AbortError");
    });
    try {
      const turnId = "00000000-0000-4000-8000-000000000302";
      const cut = await runTurn({ assistant, flows, message: "where is the library?", turnId, signal: leaving.signal });
      const started = cut.find((event) => event.type === "turn");
      const conversationId = started?.type === "turn" ? started.conversationId : "";
      const [question, ...rest] = await db.listMessages(conversationId);
      expect(question).toMatchObject({ role: "user", requestId: turnId });
      expect(rest).toEqual([]);

      // What the Widget sends from the reopened transcript.
      const again = await runTurn({ assistant, flows, conversationId, message: "where is the library?", turnId: question.requestId! });
      expect(doneEvent(again).conversationId).toBe(conversationId);
      expect((await db.listMessages(conversationId)).map((message) => message.role)).toEqual(["user", "assistant"]);
    } finally {
      spy.mockRestore();
    }
  });

  it("streams three ordinary turns without repeating earlier answers or saved history", async () => {
    const spy = vi.spyOn(engine, "runAssistantChat").mockImplementation(async (options) => {
      const part: ChatReplyPart = { type: "text", action: "custom_message", text: `Answer to ${options.message}` };
      options.emit?.({ type: "part", part });
      return { parts: [part], effects: [], flowId: null, flowName: "Default behavior", usage: [] };
    });
    try {
      const { assistant, flows } = await fixture();
      let conversationId: string | null = null;
      for (const message of ["first", "second", "third"]) {
        const events = await runTurn({ assistant, flows, conversationId, message });
        conversationId = doneEvent(events).conversationId;
        expect(events.filter((event) => event.type === "part").map((event) => event.part)).toEqual([
          { type: "text", action: "custom_message", text: `Answer to ${message}` },
        ]);
      }
      const saved = await db.listMessages(conversationId!);
      expect(saved).toHaveLength(6);
      expect(saved.filter((message) => message.role === "assistant").map((message) => message.content)).toEqual(
        ["first", "second", "third"].map((message) => [{ type: "text", action: "custom_message", text: `Answer to ${message}` }])
      );
    } finally { spy.mockRestore(); }
  });

  it("replays a background gate outcome once, without copying it into the next saved answer", async () => {
    const { assistant } = await fixture();
    const flow = await db.createFlow(assistant.id, {
      name: "Live answer", description: "check the outcome", actions: ["custom_message"],
      customMessage: "Current live answer",
    });
    const flows = [flow];
    const first = await runTurn({ assistant, flows, message: "check the outcome" });
    const conversationId = doneEvent(first).conversationId;
    const outcome: ChatReplyPart = { type: "text", action: "custom_message", text: "Background review approved" };
    await db.appendMessage({ conversationId, requestId: "review-test-background", role: "assistant", content: [outcome] });
    const next = await runTurn({ assistant, flows, conversationId, message: "check the outcome" });
    expect(next.filter((event) => event.type === "part").map((event) => event.part)).toEqual([
      outcome, ...first.filter((event) => event.type === "part").map((event) => event.part),
    ]);
    const following = await runTurn({ assistant, flows, conversationId, message: "check the outcome" });
    expect(JSON.stringify(following)).not.toContain(outcome.text);
    const reloaded = await db.listMessages(conversationId);
    expect(reloaded.filter((message) => JSON.stringify(message.content).includes(outcome.text))).toHaveLength(1);
  });

  it("does not persist an assistant reply for an aborted turn", async () => {
    const { assistant, flows } = await fixture();
    const controller = new AbortController();
    controller.abort();

    const events = await runTurn({
      assistant,
      flows,
      message: "replace this turn",
      signal: controller.signal,
    });
    const started = events.find((event) => event.type === "turn");
    if (started?.type !== "turn") throw new Error("turn did not start");

    expect(events.some((event) => event.type === "done")).toBe(false);
    const messages = await db.listMessages(started.conversationId);
    expect(messages.map((message) => message.role)).toEqual(["user"]);
  });

  describe("spend a turn already made when it does not finish", () => {
    const spent = {
      stage: "generate" as const,
      provider: "anthropic" as const,
      modelId: "claude-sonnet-5",
      credentialKind: "platform" as const,
      inputTokens: 1200,
      outputTokens: 340,
    };

    let recorded: Parameters<Db["recordAiUsage"]>[0] = [];
    let recordSpy: { mockRestore(): void } | null = null;
    beforeEach(() => {
      recorded = [];
      const original = db.recordAiUsage.bind(db);
      recordSpy = vi.spyOn(db, "recordAiUsage").mockImplementation(async (rows) => {
        recorded.push(...rows);
        return original(rows);
      });
    });
    afterEach(() => recordSpy?.mockRestore());

    async function usageFor(conversationId: string) {
      return recorded.filter((row) => row.conversationId === conversationId);
    }

    it("settles the usage of a run that throws after a model call", async () => {
      const spy = vi
        .spyOn(engine, "runAssistantChat")
        .mockImplementation(async (options) => {
          options.usageSink?.push(spent);
          throw new Error("provider stream broke");
        });
      try {
        const { assistant, flows } = await fixture();
        const events = await runTurn({ assistant, flows, message: "a long question" });
        const started = events.find((event) => event.type === "turn");
        if (started?.type !== "turn") throw new Error("turn did not start");
        expect(events.some((event) => event.type === "error")).toBe(true);
        const rows = await usageFor(started.conversationId);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ inputTokens: 1200, outputTokens: 340, messageId: null });
      } finally {
        spy.mockRestore();
      }
    });

    it("settles the usage of a run whose Visitor disconnected", async () => {
      const controller = new AbortController();
      const spy = vi
        .spyOn(engine, "runAssistantChat")
        .mockImplementation(async (options) => {
          options.usageSink?.push(spent);
          controller.abort();
          return {
            parts: [{ type: "text", action: "fallback", text: "half an answer" }],
            effects: [],
            flowId: null,
            flowName: "Default behavior",
            usage: options.usageSink ?? [],
          } as Awaited<ReturnType<typeof engine.runAssistantChat>>;
        });
      try {
        const { assistant, flows } = await fixture();
        const events = await runTurn({
          assistant,
          flows,
          message: "a long question",
          signal: controller.signal,
        });
        const started = events.find((event) => event.type === "turn");
        if (started?.type !== "turn") throw new Error("turn did not start");
        expect(events.some((event) => event.type === "done")).toBe(false);
        expect(await usageFor(started.conversationId)).toHaveLength(1);
      } finally {
        spy.mockRestore();
      }
    });
  });

  it("answers an FAQ quick reply verbatim with a citation and no flow run (#313)", async () => {
    const { assistant, flows } = await fixture();
    const collection = await db.createCollection(assistant.id, {
      name: "FAQ Collection",
    });
    // A FAQ is a Source (PRD #726): the quick-reply lookup reaches it through
    // the assistant↔source link.
    const faqSource = await db.createSource({
      collectionId: collection.id,
      name: "What are the opening hours?",
      kind: "faq",
    });
    await db.setSourceAssistantLinks(faqSource.id, [assistant.id]);
    await db.createConcept({
      collectionId: collection.id,
      sourceId: faqSource.id,
      path: "faq/hours.md",
      frontmatter: { type: "FAQ", title: "What are the opening hours?" },
      body: "We are open 9–17, Monday to Friday.",
    });

    const events = await runTurn({
      assistant,
      flows,
      message: "What are the opening hours?",
      faqQuestion: true,
    });
    const flowEvent = events.find((e) => e.type === "flow");
    expect(flowEvent).toMatchObject({ flowName: "FAQ" });
    const parts = events
      .filter((e) => e.type === "part")
      .map((e) => (e as { part: ChatReplyPart }).part);
    expect(parts[0]).toMatchObject({
      type: "text",
      text: "We are open 9–17, Monday to Friday.",
    });
    expect(parts[1]).toMatchObject({
      type: "sources",
      sources: [
        expect.objectContaining({
          conceptTitle: "What are the opening hours?",
          collectionName: "FAQ Collection",
        }),
      ],
    });
    // Persisted like any turn.
    const done = doneEvent(events);
    expect(done.outcome).toBe("faq");
    const messages = await db.listMessages(done.conversationId);
    expect(messages.at(-1)?.flowName).toBe("FAQ");
  });

  it("falls through to the normal flow when the FAQ no longer exists (#313)", async () => {
    const { assistant, flows } = await fixture();
    const events = await runTurn({
      assistant,
      flows,
      message: "a question with no matching FAQ",
      faqQuestion: true,
    });
    const flowEvent = events.find((e) => e.type === "flow");
    expect(flowEvent).toBeDefined();
    expect(flowEvent).not.toMatchObject({ flowName: "FAQ" });
    expect(events.at(-1)?.type).toBe("done");
  });

  it("continues a handover inside the target Assistant's Publication (#314)", async () => {
    const { assistant, flows: targetFlows } = await fixture();
    const target = await db.createAssistant(DEMO_ORG.id, {
      title: "Specialist Assistant",
    });
    await db.createPublication(
      target.id,
      buildPublicationConfig(target, await db.listFlows(target.id), [])
    );
    const handoverFlow = await db.createFlow(assistant.id, {
      name: "Route to specialist",
      description: "specialist topics",
      trigger: "message",
      actions: ["handover"],
      actionSettings: { handover: { assistantId: target.id } },
    });

    const events = await runTurn({
      assistant,
      flows: [handoverFlow, ...targetFlows],
      message: "I need the specialist",
    });
    const flowEvents = events.filter((e) => e.type === "flow");
    // Two flow events: the source routing + the continuation's routing.
    expect(flowEvents.length).toBeGreaterThanOrEqual(2);
    const done = doneEvent(events);
    const messages = await db.listMessages(done.conversationId);
    const reply = messages.at(-1);
    // The persisted reply carries the ack AND the target's parts, with a
    // flow marker naming both sides of the hop.
    expect((reply?.content.length ?? 0)).toBeGreaterThan(1);
    expect(reply?.flowName).toContain("Specialist Assistant");
    expect(done.outcome).toBe("handed_over");
  });

  it("keeps only the acknowledgement when the handover target is unpublished (#314)", async () => {
    const { assistant } = await fixture();
    const target = await db.createAssistant(DEMO_ORG.id, {
      title: "Unpublished Assistant",
    });
    const handoverFlow = await db.createFlow(assistant.id, {
      name: "Route to specialist",
      description: "specialist topics",
      trigger: "message",
      actions: ["handover"],
      actionSettings: { handover: { assistantId: target.id } },
    });

    const events = await runTurn({
      assistant,
      flows: [handoverFlow],
      message: "I need the specialist",
    });
    const done = doneEvent(events);
    const messages = await db.listMessages(done.conversationId);
    const reply = messages.at(-1);
    expect(reply?.flowName).toBe("Route to specialist");
    expect(reply?.content).toHaveLength(1);
  });

  it("creates a conversation and persists both sides of the turn", async () => {
    const { assistant, flows } = await fixture();
    const events = await runTurn({ assistant, flows, message: "hi!" });

    const done = doneEvent(events);
    expect(done.messageId).not.toBeNull();
    expect(events.some((e) => e.type === "flow")).toBe(true);

    const conversation = await db.getConversation(done.conversationId);
    expect(conversation).toMatchObject({
      assistantId: assistant.id,
      subjectType: "visitor",
      subjectId: "visitor-1",
      title: "hi!",
    });

    const messages = await db.listMessages(done.conversationId);
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(messages[1].flowName).toBeTruthy();
  });

  it("executes non-generative action effects without a provider connection", async () => {
    const { assistant } = await fixture();
    await db.createFlow(assistant.id, {
      name: "Refund request",
      description: "refund request",
      actions: ["improvement"],
    });
    const flows = await db.listFlows(assistant.id);
    const before = await db.listImprovements(DEMO_ORG.id);

    await runTurn({ assistant, flows, message: "I have a refund request" });

    const after = await db.listImprovements(DEMO_ORG.id);
    expect(after).toHaveLength(before.length + 1);
    expect(after[0]).toMatchObject({ title: "Review: I have a refund request" });
  });

  it("reuses the conversation when subject and assistant match", async () => {
    const { assistant, flows } = await fixture();
    const first = doneEvent(await runTurn({ assistant, flows }));
    const second = doneEvent(
      await runTurn({ assistant, flows, conversationId: first.conversationId })
    );
    expect(second.conversationId).toBe(first.conversationId);
    const messages = await db.listMessages(first.conversationId);
    expect(messages).toHaveLength(4);
  });

  it("loads only the recent bounded history for the model turn", async () => {
    const { assistant, flows } = await fixture();
    const first = doneEvent(await runTurn({ assistant, flows }));
    let requestedLimit: number | null = null;
    const boundedDb: Db = {
      ...db,
      async listRecentMessages(conversationId, limit) {
        requestedLimit = limit;
        return db.listRecentMessages(conversationId, limit);
      },
    };

    const stream = await streamConversationTurn({
      db: boundedDb,
      assistant,
      flows,
      connections: [],
      organizationId: DEMO_ORG.id,
      subjectType: "visitor",
      subjectId: "visitor-1",
      conversationId: first.conversationId,
      message: "continue",
      signal: new AbortController().signal,
    });
    await new Response(stream).text();

    expect(requestedLimit).toBe(RECENT_HISTORY_LIMIT);
  });

  it("starts a fresh conversation for a different subject (ownership guard)", async () => {
    const { assistant, flows } = await fixture();
    const first = doneEvent(await runTurn({ assistant, flows }));
    await db.appendMessage({ conversationId: first.conversationId, requestId: "review-private-outcome", role: "assistant", content: [{ type: "text", action: "human_review", text: "Private review outcome" }] });
    const hijackEvents = await runTurn({ assistant, flows, subjectId: "visitor-2", conversationId: first.conversationId });
    expect(JSON.stringify(hijackEvents)).not.toContain("Private review outcome");
    const hijack = doneEvent(hijackEvents);
    expect(hijack.conversationId).not.toBe(first.conversationId);
    // The original conversation gained no messages from the other subject.
    expect(await db.listMessages(first.conversationId)).toHaveLength(3);
  });

  it("starts a fresh conversation when the subject type differs", async () => {
    const { assistant, flows } = await fixture();
    const first = doneEvent(
      await runTurn({
        assistant,
        flows,
        subjectType: "sso",
        subjectId: "shared-identifier",
        verifiedIdentity: { subjectId: "shared-identifier" },
      })
    );
    const anonymous = doneEvent(
      await runTurn({
        assistant,
        flows,
        subjectType: "visitor",
        subjectId: "shared-identifier",
        conversationId: first.conversationId,
      })
    );

    expect(anonymous.conversationId).not.toBe(first.conversationId);
    expect(await db.listMessages(first.conversationId)).toHaveLength(2);
  });

  it("starts a fresh conversation when the conversation belongs to another assistant", async () => {
    const a = await fixture();
    const b = await fixture();
    const first = doneEvent(await runTurn({ assistant: a.assistant, flows: a.flows }));
    const crossed = doneEvent(
      await runTurn({
        assistant: b.assistant,
        flows: b.flows,
        conversationId: first.conversationId,
      })
    );
    expect(crossed.conversationId).not.toBe(first.conversationId);
  });

  it("skips the usage ledger entirely on the no-model path", async () => {
    const { assistant, flows } = await fixture();
    let recordCalls = 0;
    const meteredDb: Db = {
      ...db,
      async recordAiUsage(rows) {
        recordCalls += 1;
        return db.recordAiUsage(rows);
      },
    };
    const stream = await streamConversationTurn({
      db: meteredDb,
      assistant,
      flows,
      connections: [],
      organizationId: DEMO_ORG.id,
      subjectType: "visitor",
      subjectId: "visitor-1",
      message: "hello",
      signal: new AbortController().signal,
    });
    await new Response(stream).text();
    // No model ran, so nothing was metered, and no empty-batch write happened.
    expect(recordCalls).toBe(0);
  });

  it("frames every event as one JSON object per line", async () => {
    const { assistant, flows } = await fixture();
    const stream = await streamConversationTurn({
      db,
      assistant,
      flows,
      connections: [],
      organizationId: DEMO_ORG.id,
      subjectType: "member",
      subjectId: "member-1",
      message: "ping",
      signal: new AbortController().signal,
    });
    const raw = await new Response(stream).text();
    expect(raw.endsWith("\n")).toBe(true);
    for (const line of raw.trim().split("\n")) {
      expect(() => JSON.parse(line)).not.toThrow();
    }
  });
});

describe("streamConversationTurn (AI Teammates, #768)", () => {
  async function teammateFixture(collectionIds: string[] = []) {
    return db.table("teammates").insert({
      organizationId: DEMO_ORG.id,
      ownerId: "member-1",
      name: "Nora",
      title: "Support Copywriter",
      roleDescription: "You answer colleagues from our internal docs.",
      collectionIds,
    });
  }

  /** A Collection with one searchable chunk, and the id to scope a Teammate to. */
  async function seedCollection(name: string, content: string) {
    const host = await db.createAssistant(DEMO_ORG.id, { title: `${name} host` });
    const collection = await db.createCollection(host.id, { name });
    const source = await db.createSource({
      collectionId: collection.id,
      name: `${name} source`,
      kind: "text",
    });
    const concept = await db.createConcept({
      collectionId: collection.id,
      sourceId: source.id,
      path: `${name}/topic.md`,
      frontmatter: { type: "Note", title: name },
      body: content,
    });
    await db.saveChunks([
      {
        conceptId: concept.id,
        collectionId: collection.id,
        sourceId: source.id,
        content,
        embedding: null,
      },
    ]);
    return collection;
  }

  async function runTeammateTurn(
    teammate: Awaited<ReturnType<typeof teammateFixture>>,
    over: { message?: string; conversationId?: string | null; db?: Db } = {}
  ): Promise<RuntimeEvent[]> {
    const stream = await streamConversationTurn({
      db: over.db ?? db,
      teammate,
      connections: [],
      organizationId: DEMO_ORG.id,
      subjectType: "member",
      subjectId: "member-1",
      conversationId: over.conversationId ?? null,
      message: over.message ?? "what do we tell people about refunds?",
      signal: new AbortController().signal,
    });
    const text = await new Response(stream).text();
    return text
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as RuntimeEvent);
  }

  it("hands a long thread's stored summary to the turn as standing context", async () => {
    const teammate = await teammateFixture();
    const { conversationId } = doneEvent(await runTeammateTurn(teammate));
    const conversation = await db.getConversation(conversationId);
    await db.mergeConversationSessionState({
      id: conversationId,
      expectedVersion: conversation!.sessionVersion,
      patch: { historySummary: { text: "We agreed to ship on Friday.", throughMessageId: "m-old" } },
    });
    const spy = vi.spyOn(engine, "runAssistantChat");
    try {
      await runTeammateTurn(teammate, { conversationId });
      const standing = spy.mock.calls[0]![0].memoryDocuments ?? [];
      expect(standing.join("\n")).toContain("We agreed to ship on Friday.");
    } finally {
      spy.mockRestore();
    }
  });

  it("queues the summary fold once a thread is longer than the window", async () => {
    const teammate = await teammateFixture();
    const { conversationId } = doneEvent(await runTeammateTurn(teammate));
    for (let i = 0; i < 40; i += 1) {
      await db.appendMessage({
        conversationId,
        role: i % 2 === 0 ? "user" : "assistant",
        content: [{ type: "text", text: `earlier ${i}` }],
      });
    }
    await runTeammateTurn(teammate, { conversationId });
    const queued = await db.claimBackgroundJobs({
      kind: "summarize_conversation",
      workerId: "turn-test",
      now: new Date(Date.now() + 3_600_000).toISOString(),
      staleBefore: new Date(0).toISOString(),
      limit: 50,
    });
    expect(queued.some((job) => (job.payload as { conversationId?: string }).conversationId === conversationId)).toBe(true);
  });

  it("gives the Conversation to the Teammate and to no Assistant", async () => {
    const teammate = await teammateFixture();
    const { conversationId } = doneEvent(await runTeammateTurn(teammate));
    const conversation = await db.getConversation(conversationId);
    expect(conversation?.teammateId).toBe(teammate.id);
    expect(conversation?.assistantId).toBeNull();
    // Member-subject, which is what keeps internal chat out of the Visitor
    // population in Insights (#764) without a second exclusion rule.
    expect(conversation?.subjectType).toBe("member");
  });

  it("continues its own thread and refuses another Teammate's", async () => {
    const nora = await teammateFixture();
    const other = await teammateFixture();
    const first = doneEvent(await runTeammateTurn(nora));
    const same = doneEvent(
      await runTeammateTurn(nora, { conversationId: first.conversationId })
    );
    expect(same.conversationId).toBe(first.conversationId);
    const crossed = doneEvent(
      await runTeammateTurn(other, { conversationId: first.conversationId })
    );
    expect(crossed.conversationId).not.toBe(first.conversationId);
  });

  it("searches exactly the Collections in scope and cites them", async () => {
    const inScope = await seedCollection(
      "Refund policy",
      "Refunds are processed within five working days."
    );
    await seedCollection(
      "Unscoped policy",
      "Refunds require a manager signature."
    );
    const teammate = await teammateFixture([inScope.id]);

    const searched: Array<{ organizationId: string; collectionIds: string[] }> = [];
    const spyDb: Db = {
      ...db,
      async searchCollectionChunks(organizationId, collectionIds, query) {
        searched.push({ organizationId, collectionIds });
        return db.searchCollectionChunks(organizationId, collectionIds, query);
      },
    };

    const events = await runTeammateTurn(teammate, { db: spyDb });
    expect(searched).toEqual([
      { organizationId: DEMO_ORG.id, collectionIds: [inScope.id] },
    ]);
    const sources = events.flatMap((e) =>
      e.type === "part" && e.part.type === "sources" ? e.part.sources : []
    );
    expect(sources.map((s) => s.collectionName)).toEqual(["Refund policy"]);
  });

  it("registers no search at all for an empty Knowledge Scope", async () => {
    const teammate = await teammateFixture();
    let searchCalls = 0;
    const spyDb: Db = {
      ...db,
      async searchCollectionChunks(organizationId, collectionIds, query) {
        searchCalls += 1;
        return db.searchCollectionChunks(organizationId, collectionIds, query);
      },
    };
    const events = await runTeammateTurn(teammate, { db: spyDb });
    expect(searchCalls).toBe(0);
    // Nothing was searched, so nothing claims to have been: no tool row in the
    // Thinking panel, and no "I couldn't find it in the knowledge base".
    expect(events.some((e) => e.type === "tool-start")).toBe(false);
    const reply = events
      .filter((e) => e.type === "part" && e.part.type === "text")
      .map((e) => (e.type === "part" && e.part.type === "text" ? e.part.text : ""))
      .join(" ");
    expect(reply).not.toMatch(/knowledge base/i);
  });

  it("delivers nothing for a proactive trigger and opens no Conversation", async () => {
    const teammate = await teammateFixture();
    const stream = await streamConversationTurn({
      db,
      teammate,
      connections: [],
      organizationId: DEMO_ORG.id,
      subjectType: "member",
      subjectId: "member-proactive",
      conversationId: null,
      message: "",
      trigger: "chat_open",
      signal: new AbortController().signal,
    });
    expect((await new Response(stream).text()).trim()).toBe("");
    expect(
      await db.listTeammateConversations(teammate.id, "member-proactive")
    ).toEqual([]);
  });

  it("attributes telemetry to the Organization and to no Assistant", async () => {
    const teammate = await teammateFixture();
    const events: RuntimeEventInput[] = [];
    const spyDb: Db = {
      ...db,
      async recordRuntimeEvent(event) {
        events.push(event);
        return db.recordRuntimeEvent(event);
      },
    };
    await runTeammateTurn(teammate, { db: spyDb });
    expect(events).toHaveLength(1);
    expect(events[0].organizationId).toBe(DEMO_ORG.id);
    // The Teammate's id is not an Assistant id: writing it into a column that
    // references `assistants` would be a dangling reference.
    expect(events[0].assistantId).toBeNull();
  });
});

describe("long-term memory gate (#664)", () => {
  const queuedPromotionJobs = () =>
    db.claimBackgroundJobs({
      kind: "promote_memories",
      workerId: "turn-test",
      // Far future so jobs delayed by the quiet window are claimable.
      now: new Date(Date.now() + 3_600_000).toISOString(),
      staleBefore: new Date(0).toISOString(),
      limit: 50,
    });

  it("enqueues a promotion job for an SSO turn when the org toggle is on", async () => {
    const { assistant, flows } = await fixture();
    await db.setMemoryEnabled(DEMO_ORG.id, true);
    try {
      await runTurn({
        assistant,
        flows,
        subjectType: "sso",
        subjectId: "entra-sub-42",
        verifiedIdentity: { subjectId: "entra-sub-42" },
      });
      const jobs = await queuedPromotionJobs();
      expect(jobs.length).toBeGreaterThan(0);
      expect(jobs[0].payload).toMatchObject({
        kind: "promote_memories",
        organizationId: DEMO_ORG.id,
      });
    } finally {
      await db.setMemoryEnabled(DEMO_ORG.id, false);
    }
  });

  it("enqueues nothing for anonymous visitors or while the toggle is off", async () => {
    const { assistant, flows } = await fixture();
    // Toggle on, but anonymous visitor: no job.
    await db.setMemoryEnabled(DEMO_ORG.id, true);
    try {
      await runTurn({ assistant, flows, subjectId: "visitor-mem" });
      // Toggle off, SSO subject: no job either.
      await db.setMemoryEnabled(DEMO_ORG.id, false);
      await runTurn({
        assistant,
        flows,
        subjectType: "sso",
        subjectId: "entra-sub-43",
        verifiedIdentity: { subjectId: "entra-sub-43" },
      });
      expect(await queuedPromotionJobs()).toHaveLength(0);
    } finally {
      await db.setMemoryEnabled(DEMO_ORG.id, false);
    }
  });
});

/**
 * Basic Interaction (#565) end-to-end: courtesy is its own intent, answered
 * without retrieval. These run on the no-provider path, so they pin what the
 * turn does around the handler, the flow marker, the persisted part, and the
 * fact that nothing is metered or searched.
 */
describe("streamConversationTurn (Basic Interaction)", () => {
  it("answers a greeting from the built-in courtesy flow, citing nothing", async () => {
    const { assistant, flows } = await fixture();
    const basic = flows.find((f) => f.actions.includes("basic_reply"));
    expect(basic, "the built-in Basic Interaction flow ships by default").toBeTruthy();

    const events = await runTurn({ assistant, flows, message: "ciao" });
    expect(events.find((e) => e.type === "flow")).toMatchObject({
      flowId: basic!.id,
      isDefault: false,
    });

    const parts = events
      .filter((e) => e.type === "part")
      .map((e) => (e as { part: ChatReplyPart }).part);
    expect(parts.map((p) => p.type)).toEqual(["text"]);
    expect(parts[0]).toMatchObject({ action: "basic_reply" });
    // No sources, no escalation chip, no follow-ups under "hello".
    expect(parts.some((p) => p.type === "sources")).toBe(false);
    expect(parts.some((p) => p.type === "help_desk")).toBe(false);

    const done = doneEvent(events);
    const messages = await db.listMessages(done.conversationId);
    expect(messages.at(-1)?.flowName).toBe(basic!.name);
    // The deterministic short-circuit (#566) skips classification outright, so
    // the turn emits no notices at all and stores no trace, which is what
    // leaves the widget and the Inbox with no empty Thinking panel to render.
    expect(events.some((e) => e.type === "notice")).toBe(false);
    expect(messages.at(-1)?.trace).toBeNull();
  });

  it("meters nothing and searches nothing for a courtesy turn", async () => {
    const { assistant, flows } = await fixture();
    let searches = 0;
    let metered = 0;
    const watchedDb: Db = {
      ...db,
      async searchChunks(...args) {
        searches += 1;
        return db.searchChunks(...args);
      },
      async recordAiUsage(events) {
        metered += events.length;
        return db.recordAiUsage(events);
      },
    };
    const stream = await streamConversationTurn({
      db: watchedDb,
      assistant,
      flows,
      connections: [],
      organizationId: DEMO_ORG.id,
      subjectType: "visitor",
      subjectId: "visitor-courtesy",
      message: "grazie mille",
      signal: new AbortController().signal,
    });
    await new Response(stream).text();

    expect(searches).toBe(0);
    expect(metered).toBe(0);
  });

  it("leaves a courtesy-prefixed question to the knowledge path", async () => {
    const { assistant, flows } = await fixture();
    const basic = flows.find((f) => f.actions.includes("basic_reply"));
    const events = await runTurn({
      assistant,
      flows,
      message: "ciao, quando è la scadenza?",
    });
    const flowEvent = events.find((e) => e.type === "flow");
    expect(flowEvent).toMatchObject({ isDefault: true });
    expect((flowEvent as { flowId: string | null }).flowId).not.toBe(basic!.id);
  });

  it("falls back to the knowledge path when the courtesy flow is disabled", async () => {
    const { assistant, flows } = await fixture();
    const basic = flows.find((f) => f.actions.includes("basic_reply"))!;
    const without = flows.map((f) =>
      f.id === basic.id ? { ...f, enabled: false } : f
    );
    const events = await runTurn({ assistant, flows: without, message: "ciao" });
    expect(events.find((e) => e.type === "flow")).toMatchObject({
      isDefault: true,
    });
  });
});

/**
 * The proactive half of the turn (#541): a client event, not a message, starts
 * it. Same module, same persistence and telemetry contract, but no user message,
 * no classification, and no model, so a nudge costs nothing to deliver.
 */
describe("streamConversationTurn (proactive triggers)", () => {
  async function proactiveFixture(overrides: Partial<Flow> = {}) {
    const assistant = await db.createAssistant(DEMO_ORG.id, {
      title: "Proactive Assistant",
    });
    const flow = await db.createFlow(assistant.id, {
      name: "Welcome nudge",
      trigger: "chat_open",
      actions: ["notification"],
      actionSettings: {
        notification: { title: "Welcome", content: "Exam results are out." },
      },
    });
    const updated = { ...flow, ...overrides };
    return { assistant, flows: [updated] };
  }

  async function runProactive(input: {
    assistant: Assistant;
    flows: Flow[];
    trigger?: Flow["trigger"];
    subjectId?: string;
    conversationId?: string | null;
    dbOverride?: Db;
    elapsedSeconds?: number;
  }): Promise<RuntimeEvent[]> {
    const stream = await streamConversationTurn({
      db: input.dbOverride ?? db,
      assistant: input.assistant,
      flows: input.flows,
      connections: [],
      organizationId: DEMO_ORG.id,
      subjectType: "visitor",
      subjectId: input.subjectId ?? "visitor-proactive",
      conversationId: input.conversationId ?? null,
      message: "",
      trigger: input.trigger ?? "chat_open",
      ...(input.elapsedSeconds !== undefined
        ? { triggerContext: { elapsedSeconds: input.elapsedSeconds } }
        : {}),
      signal: new AbortController().signal,
    });
    const text = (await new Response(stream).text()).trim();
    if (!text) return [];
    return text.split("\n").map((line) => JSON.parse(line) as RuntimeEvent);
  }

  it("delivers the notification and persists it as an assistant message alone", async () => {
    const { assistant, flows } = await proactiveFixture();
    const events = await runProactive({ assistant, flows });

    const parts = events
      .filter((e) => e.type === "part")
      .map((e) => (e as { part: ChatReplyPart }).part);
    expect(parts).toEqual([
      {
        type: "notification",
        action: "notification",
        title: "Welcome",
        content: "Exam results are out.",
      },
    ]);

    const done = doneEvent(events);
    const messages = await db.listMessages(done.conversationId);
    // Nobody spoke, so nothing is persisted on the visitor's behalf.
    expect(messages.map((m) => m.role)).toEqual(["assistant"]);
    expect(messages[0]).toMatchObject({
      flowId: flows[0].id,
      flowName: "Welcome nudge",
    });
  });

  it("never writes into another kind of subject's Conversation that shares the id", async () => {
    const { assistant, flows } = await proactiveFixture();
    const signedIn = await db.createConversation({
      assistantId: assistant.id,
      subjectType: "sso",
      subjectId: "same-id",
    });
    const done = doneEvent(
      await runProactive({ assistant, flows, subjectId: "same-id", conversationId: signedIn.id }),
    );
    expect(done.conversationId).not.toBe(signedIn.id);
    expect(await db.listMessages(signedIn.id)).toEqual([]);
  });

  it("delivers nothing and creates no conversation when no flow has the trigger", async () => {
    const { assistant, flows } = await proactiveFixture({ trigger: "page_load" });
    const visitorId = "visitor-no-trigger";
    expect(await runProactive({ assistant, flows, subjectId: visitorId })).toEqual([]);
    expect(
      await db.listConversations(assistant.id, "visitor", visitorId)
    ).toEqual([]);
  });

  it("never runs a proactive flow that carries a non-Notification action", async () => {
    // A row the save path would refuse: written before the pairing rule, or
    // around the operations layer. proactiveFlowCandidates is the runtime
    // gate; this pins that it holds, since nothing keys proactive effects.
    const { assistant, flows } = await proactiveFixture({
      actions: ["notification", "send_email"],
    });
    const sendEmail = vi.spyOn(ACTION_HANDLERS, "send_email");
    try {
      expect(await runProactive({ assistant, flows })).toEqual([]);
      expect(sendEmail).not.toHaveBeenCalled();
    } finally {
      sendEmail.mockRestore();
    }
  });

  it("suppresses a second delivery in the same conversation", async () => {
    const { assistant, flows } = await proactiveFixture();
    const first = doneEvent(await runProactive({ assistant, flows }));

    const second = await runProactive({
      assistant,
      flows,
      conversationId: first.conversationId,
    });
    expect(second).toEqual([]);
    const messages = await db.listMessages(first.conversationId);
    expect(messages).toHaveLength(1);
  });

  it("ignores a disabled flow", async () => {
    const { assistant, flows } = await proactiveFixture({ enabled: false });
    expect(await runProactive({ assistant, flows })).toEqual([]);
  });

  it("ignores stored actions the trigger may not run", async () => {
    const { assistant, flows } = await proactiveFixture({
      actions: ["search_knowledge"],
    });
    expect(await runProactive({ assistant, flows })).toEqual([]);
  });

  it("starts a fresh conversation when the given one belongs to another visitor", async () => {
    const { assistant, flows } = await proactiveFixture();
    const theirs = doneEvent(
      await runProactive({ assistant, flows, subjectId: "visitor-a" })
    );
    const mine = doneEvent(
      await runProactive({
        assistant,
        flows,
        subjectId: "visitor-b",
        conversationId: theirs.conversationId,
      })
    );
    expect(mine.conversationId).not.toBe(theirs.conversationId);
  });

  it("honours the once-per-visitor rule across conversations", async () => {
    const assistant = await db.createAssistant(DEMO_ORG.id, {
      title: "Once Per Visitor Assistant",
    });
    const flow = await db.createFlow(assistant.id, {
      name: "One-time announcement",
      trigger: "chat_open",
      actions: ["notification"],
      actionSettings: {
        notification: { content: "Welcome aboard.", deliveryRule: "visitor" },
      },
    });
    const flows = [flow];
    const visitor = "visitor-once-ever";

    const first = doneEvent(await runProactive({ assistant, flows, subjectId: visitor }));
    // A brand-new conversation for the same visitor must not repeat it.
    expect(
      await runProactive({ assistant, flows, subjectId: visitor })
    ).toEqual([]);
    // A different visitor still gets it.
    const other = doneEvent(
      await runProactive({ assistant, flows, subjectId: "visitor-other" })
    );
    expect(other.conversationId).not.toBe(first.conversationId);
  });

  it("redelivers every time under the always rule", async () => {
    const assistant = await db.createAssistant(DEMO_ORG.id, {
      title: "Always Assistant",
    });
    const flow = await db.createFlow(assistant.id, {
      name: "Repeat nudge",
      trigger: "chat_open",
      actions: ["notification"],
      actionSettings: {
        notification: { content: "Hello again.", deliveryRule: "always" },
      },
    });
    const flows = [flow];

    const first = doneEvent(
      await runProactive({ assistant, flows, subjectId: "visitor-always" })
    );
    const again = await runProactive({
      assistant,
      flows,
      subjectId: "visitor-always",
      conversationId: first.conversationId,
    });
    expect(doneEvent(again).conversationId).toBe(first.conversationId);
    expect(await db.listMessages(first.conversationId)).toHaveLength(2);
  });

  it("ignores the delivery rule on the preview surface", async () => {
    // Preview is a demo surface, not a visitor session: an admin who restarts it
    // expects to see the nudge again (#545).
    const { assistant, flows } = await proactiveFixture();
    const first = await streamConversationTurn({
      db,
      assistant,
      flows,
      connections: [],
      organizationId: DEMO_ORG.id,
      subjectType: "member",
      subjectId: "member-preview",
      message: "",
      trigger: "chat_open",
      keyResolution: { surface: "preview", memberId: "member-preview" },
      signal: new AbortController().signal,
    });
    const firstEvents = (await new Response(first).text())
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as RuntimeEvent);
    const conversationId = doneEvent(firstEvents).conversationId;

    const again = await streamConversationTurn({
      db,
      assistant,
      flows,
      connections: [],
      organizationId: DEMO_ORG.id,
      subjectType: "member",
      subjectId: "member-preview",
      conversationId,
      message: "",
      trigger: "chat_open",
      keyResolution: { surface: "preview", memberId: "member-preview" },
      signal: new AbortController().signal,
    });
    const againText = (await new Response(again).text()).trim();
    expect(againText).not.toBe("");
    expect(await db.listMessages(conversationId)).toHaveLength(2);
  });

  it("re-checks the reported dwell instead of trusting it", async () => {
    const assistant = await db.createAssistant(DEMO_ORG.id, {
      title: "Dwell Assistant",
    });
    const flow = await db.createFlow(assistant.id, {
      name: "Dwell nudge",
      trigger: "time_on_page",
      triggerSettings: { timeOnPage: { seconds: 45 } },
      actions: ["notification"],
      actionSettings: { notification: { content: "Need a hand?" } },
    });
    const flows = [flow];

    // A client claiming less than the configured dwell gets nothing...
    expect(
      await runProactive({
        assistant,
        flows,
        trigger: "time_on_page",
        subjectId: "visitor-early",
        elapsedSeconds: 10,
      })
    ).toEqual([]);
    // ...and one that reports no measure at all gets nothing either.
    expect(
      await runProactive({
        assistant,
        flows,
        trigger: "time_on_page",
        subjectId: "visitor-unmeasured",
      })
    ).toEqual([]);

    const events = await runProactive({
      assistant,
      flows,
      trigger: "time_on_page",
      subjectId: "visitor-lingered",
      elapsedSeconds: 45,
    });
    expect(doneEvent(events).conversationId).toBeTruthy();
  });

  it("meters no tokens, a verbatim notification calls no model", async () => {
    const { assistant, flows } = await proactiveFixture();
    const captured: RuntimeEventInput[] = [];
    let metered = 0;
    const meteredDb: Db = {
      ...db,
      async recordAiUsage(events) {
        metered += events.length;
        return db.recordAiUsage(events);
      },
      async recordRuntimeEvent(event) {
        captured.push(event);
      },
    };
    await runProactive({ assistant, flows, dbOverride: meteredDb });

    expect(metered).toBe(0);
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({
      kind: "chat_turn",
      status: "succeeded",
      surface: "widget",
      flowName: "Welcome nudge",
      inputTokens: 0,
      outputTokens: 0,
    });
  });
});

describe("chat_turn telemetry (ADR-0011)", () => {
  const captureDb = (captured: RuntimeEventInput[]): Db => ({
    ...db,
    async recordRuntimeEvent(event) {
      captured.push(event);
    },
  });

  it("records one succeeded chat_turn event for a completed turn", async () => {
    const { assistant, flows } = await fixture();
    const captured: RuntimeEventInput[] = [];
    const stream = await streamConversationTurn({
      db: captureDb(captured),
      assistant,
      flows,
      connections: [],
      organizationId: DEMO_ORG.id,
      subjectType: "visitor",
      subjectId: "visitor-1",
      message: "hello",
      signal: new AbortController().signal,
    });
    await new Response(stream).text();

    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({
      organizationId: DEMO_ORG.id,
      assistantId: assistant.id,
      kind: "chat_turn",
      status: "succeeded",
      surface: "widget",
    });
    expect(captured[0].conversationId).toBeTruthy();
    expect(captured[0].durationMs ?? -1).toBeGreaterThanOrEqual(0);
    // Where the time went (#1112): no connections, so no model ran, but the
    // turn read the database and sent an answer.
    const timings = captured[0].timings as TurnTimings | null | undefined;
    expect(timings).toMatchObject({ modelCalls: 0, modelMs: 0, queueMs: 0, overlap: 1, trigger: "live" });
    expect(timings?.firstTokenMs).toBeTypeOf("number");
    expect(timings?.waitMs).toBeGreaterThanOrEqual(timings?.dbMs ?? 0);
    expect(timings?.waitMs ?? Infinity).toBeLessThanOrEqual((captured[0].durationMs ?? 0) + 5);
  });

  it("dates the first token from new output, not from replayed gate outcomes (#1112)", async () => {
    const spy = vi.spyOn(engine, "runAssistantChat").mockImplementation(async (options) => {
      await new Promise((resolve) => setTimeout(resolve, 60));
      const part: ChatReplyPart = { type: "text", action: "custom_message", text: "Fresh answer" };
      options.emit?.({ type: "part", part });
      return { parts: [part], effects: [], flowId: null, flowName: "Default behavior", usage: [] };
    });
    try {
      const { assistant, flows } = await fixture();
      const first = await runTurn({ assistant, flows, message: "first" });
      const conversationId = doneEvent(first).conversationId;
      await db.appendMessage({
        conversationId,
        requestId: "review-first-token",
        role: "assistant",
        content: [{ type: "text", action: "custom_message", text: "Approved while you were away" }],
      });
      const captured: RuntimeEventInput[] = [];
      const stream = await streamConversationTurn({
        db: captureDb(captured),
        assistant,
        flows,
        connections: [],
        organizationId: DEMO_ORG.id,
        subjectType: "visitor",
        subjectId: "visitor-1",
        conversationId,
        message: "second",
        signal: new AbortController().signal,
      });
      const text = await new Response(stream).text();
      expect(text).toContain("Approved while you were away");
      const timings = captured[0]?.timings as TurnTimings | undefined;
      // The replayed part went out at once; the first new part 60 ms later.
      expect(timings?.firstTokenMs ?? 0).toBeGreaterThanOrEqual(50);
    } finally {
      spy.mockRestore();
    }
  });

  it.each([
    [{}, "live"],
    [{ turnTrigger: "slack" as const }, "slack"],
    [{ usageAttribution: { surface: "routine" as const }, turnTrigger: "api" as const }, "routine"],
  ])("names what started the turn in its timings (%j)", async (extra, trigger) => {
    const { assistant, flows } = await fixture();
    const captured: RuntimeEventInput[] = [];
    const stream = await streamConversationTurn({
      db: captureDb(captured),
      assistant,
      flows,
      connections: [],
      organizationId: DEMO_ORG.id,
      subjectType: "visitor",
      subjectId: "visitor-1",
      message: "hello",
      signal: new AbortController().signal,
      ...extra,
    });
    await new Response(stream).text();
    expect((captured[0]?.timings as TurnTimings | undefined)?.trigger).toBe(trigger);
  });

  it("attributes the preview surface when a preview key is resolved", async () => {
    const { assistant, flows } = await fixture();
    const captured: RuntimeEventInput[] = [];
    const stream = await streamConversationTurn({
      db: captureDb(captured),
      assistant,
      flows,
      connections: [],
      organizationId: DEMO_ORG.id,
      subjectType: "member",
      subjectId: "member-1",
      message: "ping",
      signal: new AbortController().signal,
      keyResolution: { surface: "preview", memberId: "member-1" },
    });
    await new Response(stream).text();
    expect(captured[0]?.surface).toBe("preview");
  });

  it("completes the turn even when the telemetry sink throws (fire-safe)", async () => {
    const { assistant, flows } = await fixture();
    const failingDb: Db = {
      ...db,
      async recordRuntimeEvent() {
        throw new Error("telemetry sink down");
      },
    };
    const stream = await streamConversationTurn({
      db: failingDb,
      assistant,
      flows,
      connections: [],
      organizationId: DEMO_ORG.id,
      subjectType: "visitor",
      subjectId: "visitor-1",
      message: "hello",
      signal: new AbortController().signal,
    });
    const events = (await new Response(stream).text())
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as RuntimeEvent);
    expect(events.at(-1)?.type).toBe("done");
  });

  it("records a failed chat_turn with an error class when the turn throws", async () => {
    const { assistant, flows } = await fixture();
    const captured: RuntimeEventInput[] = [];
    const brokenDb: Db = {
      ...db,
      async commitConversationTurn() {
        throw new TypeError("persist boom");
      },
      async recordRuntimeEvent(event) {
        captured.push(event);
      },
    };
    const stream = await streamConversationTurn({
      db: brokenDb,
      assistant,
      flows,
      connections: [],
      organizationId: DEMO_ORG.id,
      subjectType: "visitor",
      subjectId: "visitor-err",
      message: "hello",
      signal: new AbortController().signal,
    });
    const events = (await new Response(stream).text())
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as RuntimeEvent);

    expect(events.at(-1)?.type).toBe("error");
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({
      kind: "chat_turn",
      status: "failed",
      errorClass: "TypeError",
    });
  });
});

describe("daily budget (notify mode)", () => {
  const budgetKey = `budget:${DEMO_ORG.id}`;
  const activeBudgetAlerts = async () =>
    (await db.listAlerts(DEMO_ORG.id)).filter(
      (a) => a.sourceKey === budgetKey && a.status === "active"
    );

  it("atomically settles and releases an admitted hard-budget turn", async () => {
    const { assistant } = await fixture();
    const exact = await db.createFlow(assistant.id, {
      name: "Budget settlement",
      description: "settle this budget",
      actions: ["custom_message"],
      customMessage: "settled",
    });
    await db.setOrgBudget(DEMO_ORG.id, {
      dailyTokenLimit: 1_000_000,
      dailyEuroLimit: null,
      enforcement: "block",
    });
    process.env.GOOGLE_GENERATIVE_AI_API_KEY = "test-platform-key";
    let settled = 0;
    let released = 0;
    const watchedDb: Db = {
      ...db,
      async settleOrgBudgetReservation(id, rows) {
        settled += 1;
        return db.settleOrgBudgetReservation(id, rows);
      },
      async releaseOrgBudgetReservation(id) {
        released += 1;
        return db.releaseOrgBudgetReservation(id);
      },
    };
    try {
      const stream = await streamConversationTurn({
        db: watchedDb,
        assistant,
        flows: [exact],
        connections: [],
        organizationId: DEMO_ORG.id,
        subjectType: "visitor",
        subjectId: "visitor-budget-settlement",
        message: "settle this budget",
        signal: new AbortController().signal,
      });
      await new Response(stream).text();
      expect(settled).toBe(1);
      expect(released).toBe(0);
    } finally {
      delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
      await db.setOrgBudget(DEMO_ORG.id, {
        dailyTokenLimit: null,
        dailyEuroLimit: null,
        enforcement: "notify",
      });
    }
  });

  it("raises one refresh-while-active Alert over budget and keeps answering", async () => {
    const { assistant, flows } = await fixture();
    await db.setOrgBudget(DEMO_ORG.id, {
      dailyTokenLimit: 10,
      dailyEuroLimit: null,
      enforcement: "notify",
    });
    await db.recordAiUsage([
      {
        organizationId: DEMO_ORG.id,
        assistantId: assistant.id,
        stage: "generate",
        provider: "anthropic",
        modelId: "claude-opus-4-8",
        inputTokens: 50,
        outputTokens: 50,
      },
    ]);

    const first = await runTurn({ assistant, flows, message: "over budget?" });
    // Notify mode: the turn still completes normally.
    expect(doneEvent(first).messageId).not.toBeNull();
    expect(await activeBudgetAlerts()).toHaveLength(1);

    // A second over-budget turn refreshes the alert instead of duplicating it.
    await runTurn({ assistant, flows, message: "still over" });
    expect(await activeBudgetAlerts()).toHaveLength(1);
  });

  it("auto-resolves the Alert once the org is back under budget", async () => {
    const { assistant, flows } = await fixture();
    await db.setOrgBudget(DEMO_ORG.id, {
      dailyTokenLimit: 10_000_000,
      dailyEuroLimit: null,
      enforcement: "notify",
    });
    await runTurn({ assistant, flows, message: "back under" });
    expect(await activeBudgetAlerts()).toHaveLength(0);
  });

  it("block mode answers with neutral copy + escalation and persists the exchange", async () => {
    const { assistant, flows } = await fixture();
    await db.setOrgBudget(DEMO_ORG.id, {
      dailyTokenLimit: 10,
      dailyEuroLimit: null,
      enforcement: "block",
    });
    await db.recordAiUsage([
      {
        organizationId: DEMO_ORG.id,
        assistantId: assistant.id,
        stage: "generate",
        provider: "anthropic",
        modelId: "claude-opus-4-8",
        inputTokens: 100,
        outputTokens: 0,
      },
    ]);

    let recordCalls = 0;
    const meteredDb: Db = {
      ...db,
      async recordAiUsage(rows) {
        recordCalls += 1;
        return db.recordAiUsage(rows);
      },
    };
    const stream = await streamConversationTurn({
      db: meteredDb,
      assistant,
      flows,
      connections: [],
      organizationId: DEMO_ORG.id,
      subjectType: "visitor",
      subjectId: "visitor-blocked",
      message: "are you there?",
      signal: new AbortController().signal,
    });
    const events = (await new Response(stream).text())
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as RuntimeEvent);

    const done = doneEvent(events);
    expect(done.messageId).not.toBeNull();
    // No model ran and nothing was metered.
    expect(recordCalls).toBe(0);

    const messages = await db.listMessages(done.conversationId);
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    const parts = messages[1].content as { type: string; text?: string }[];
    expect(parts.map((p) => p.type)).toEqual(["text", "help_desk"]);
    expect(parts[0].text).toContain("daily usage limit");

    // Reset for later tests.
    await db.setOrgBudget(DEMO_ORG.id, {
      dailyTokenLimit: null,
      dailyEuroLimit: null,
      enforcement: "notify",
    });
  });

  it("fails open when the budget read itself fails", async () => {
    const { assistant, flows } = await fixture();
    const failingDb: Db = {
      ...db,
      async getOrgBudget() {
        throw new Error("budget table unavailable");
      },
    };
    const stream = await streamConversationTurn({
      db: failingDb,
      assistant,
      flows,
      connections: [],
      organizationId: DEMO_ORG.id,
      subjectType: "visitor",
      subjectId: "visitor-1",
      message: "hello",
      signal: new AbortController().signal,
    });
    const text = await new Response(stream).text();
    const events = text
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as RuntimeEvent);
    expect(doneEvent(events).messageId).not.toBeNull();
  });
});

describe("readFlowTrustTier (new-flow watch semantics)", () => {
  it("maps a missing trust row to watch, trust is earned, not presumed", async () => {
    const assistant = await db.createAssistant(DEMO_ORG.id, {
      title: "No-history Fixture",
    });
    // No materialized row exists for this flow yet.
    expect(await readFlowTrustTier(db, assistant.id, "brand-new-flow")).toBe(
      "watch"
    );
  });

  it("a no-history flow's generative answer therefore offers human escalation", async () => {
    const assistant = await db.createAssistant(DEMO_ORG.id, {
      title: "No-history Escalation Fixture",
    });
    const tier = await readFlowTrustTier(db, assistant.id, "brand-new-flow");
    const parts: ChatReplyPart[] = [
      { type: "text", action: "search_knowledge", text: "a generated answer" },
    ];
    expect(needsWatchEscalation(parts, tier)).toBe(true);
  });

  it("returns the materialized tier when a row exists", async () => {
    const assistant = await db.createAssistant(DEMO_ORG.id, {
      title: "Measured Flow Fixture",
    });
    await db.upsertFlowTrust({
      assistantId: assistant.id,
      flowId: "measured",
      organizationId: DEMO_ORG.id,
      runs: 20,
      passes: 20,
      tier: "auto",
    });
    expect(await readFlowTrustTier(db, assistant.id, "measured")).toBe("auto");
  });

  it("stays fail-open (null) on a read error, absence-of-history must not out-trust a measured flow", async () => {
    const failing: Db = {
      ...db,
      async getFlowTrust() {
        throw new Error("trust table unavailable");
      },
    };
    expect(await readFlowTrustTier(failing, "a", "f")).toBeNull();
  });
});

/**
 * Ticket #328: every successful terminal path, normal completion, FAQ quick
 * reply, budget block, ends in the same finishTurn ritual, so all three must
 * record the same succeeded chat_turn telemetry contract (org/assistant ids,
 * messageId, flowName, duration).
 */
describe("finishTurn telemetry consistency (#328)", () => {
  const captureDb = (captured: RuntimeEventInput[]): Db => ({
    ...db,
    async recordRuntimeEvent(event) {
      captured.push(event);
    },
  });

  async function capturedTurn(input: {
    assistant: Assistant;
    flows: Flow[];
    message: string;
    faqQuestion?: boolean;
  }): Promise<RuntimeEventInput> {
    const captured: RuntimeEventInput[] = [];
    const stream = await streamConversationTurn({
      db: captureDb(captured),
      assistant: input.assistant,
      flows: input.flows,
      connections: [],
      organizationId: DEMO_ORG.id,
      subjectType: "visitor",
      subjectId: "visitor-1",
      message: input.message,
      faqQuestion: input.faqQuestion,
      signal: new AbortController().signal,
    });
    await new Response(stream).text();
    expect(captured).toHaveLength(1);
    return captured[0];
  }

  function expectSucceededContract(event: RuntimeEventInput, flowName: string) {
    expect(event).toMatchObject({
      organizationId: DEMO_ORG.id,
      kind: "chat_turn",
      status: "succeeded",
      surface: "widget",
      flowName,
    });
    expect(event.messageId).toBeTruthy();
    expect(event.durationMs ?? -1).toBeGreaterThanOrEqual(0);
  }

  it("the FAQ quick-reply path records the shared succeeded contract", async () => {
    const { assistant, flows } = await fixture();
    const collection = await db.createCollection(assistant.id, {
      name: "FAQ Collection",
    });
    const faqSource = await db.createSource({
      collectionId: collection.id,
      name: "Is telemetry recorded?",
      kind: "faq",
    });
    await db.setSourceAssistantLinks(faqSource.id, [assistant.id]);
    await db.createConcept({
      collectionId: collection.id,
      sourceId: faqSource.id,
      path: "faq/telemetry.md",
      frontmatter: { type: "FAQ", title: "Is telemetry recorded?" },
      body: "Yes, one chat_turn per turn.",
    });
    const event = await capturedTurn({
      assistant,
      flows,
      message: "Is telemetry recorded?",
      faqQuestion: true,
    });
    expectSucceededContract(event, "FAQ");
  });

  it("the budget-block path records the shared succeeded contract", async () => {
    const { assistant, flows } = await fixture();
    await db.setOrgBudget(DEMO_ORG.id, {
      dailyTokenLimit: 1,
      dailyEuroLimit: null,
      enforcement: "block",
    });
    await db.recordAiUsage([
      {
        organizationId: DEMO_ORG.id,
        assistantId: assistant.id,
        stage: "generate",
        provider: "anthropic",
        modelId: "claude-opus-4-8",
        inputTokens: 50,
        outputTokens: 50,
      },
    ]);
    try {
      const event = await capturedTurn({
        assistant,
        flows,
        message: "blocked?",
      });
      expectSucceededContract(event, "Budget limit");
    } finally {
      await db.setOrgBudget(DEMO_ORG.id, {
        dailyTokenLimit: null,
        dailyEuroLimit: null,
        enforcement: "notify",
      });
    }
  });

  it("the normal-completion path records the shared succeeded contract", async () => {
    const { assistant, flows } = await fixture();
    const event = await capturedTurn({
      assistant,
      flows,
      message: "hello there",
    });
    expectSucceededContract(event, event.flowName ?? "");
    expect(event.flowName).toBeTruthy();
  });
});

describe("plan-cap gate (#442)", () => {
  // The mock assistant's provider is google; setting its platform env key
  // makes turnConnectionKind resolve a platform-funded credential without
  // any network call (the gate blocks before the engine ever runs).
  const PLATFORM_KEY = "GOOGLE_GENERATIVE_AI_API_KEY";

  afterEach(() => {
    resetEnterpriseCapabilities();
    delete process.env[PLATFORM_KEY];
  });

  it("turnConnectionKind is null with no credentials (deterministic path)", async () => {
    const { assistant } = await fixture();
    expect(turnConnectionKind(assistant, [])).toBeNull();
  });

  it("turnConnectionKind maps a platform env key to 'platform'", async () => {
    const { assistant } = await fixture();
    process.env[PLATFORM_KEY] = "test-platform-key";
    expect(turnConnectionKind(assistant, [])).toBe("platform");
  });

  it("admits the configured reserve's funding when the default provider has no key", async () => {
    const { assistant } = await fixture();
    vi.stubEnv("OPENAI_API_KEY", undefined);
    vi.stubEnv("ANTHROPIC_API_KEY", undefined);
    vi.stubEnv("AI_GATEWAY_API_KEY", undefined);
    vi.stubEnv(PLATFORM_KEY, "test-platform-google");
    try {
      expect(turnConnectionKind({
        ...assistant,
        modelProvider: "openai",
        modelId: "gpt-5.4-mini",
        tools: { ...assistant.tools, evaluationModels: {
          fallback: { provider: "anthropic", modelId: "claude-sonnet-5" },
        } },
      }, [{
        id: "reserve-connection", organizationId: assistant.organizationId,
        provider: "anthropic", type: "api_key", displayName: "Reserve",
        encryptedKey: "plain:test-reserve", keyHint: "", config: {},
        createdBy: null, createdAt: assistant.createdAt, preferredForEmbedding: false,
      }])).toBe("byok");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("a blocking enforcement pauses a platform-funded turn with a graceful reply", async () => {
    const { assistant, flows } = await fixture();
    process.env[PLATFORM_KEY] = "test-platform-key";
    registerEnterpriseCapabilities({
      metering: {
        checkUsage: async ({ connectionKind, resource }) => {
          expect(connectionKind).toBe("platform");
          // A conversation turn spends the AI allowance, never another meter's.
          expect(resource).toBe("ai");
          return {
            outcome: "block",
            message: "Included usage exhausted.",
            resource: "ai",
            window: "week",
            resetsAt: new Date(Date.now() + 86_400_000).toISOString(),
          };
        },
        getUsageLimits: async () => null,
      },
    });

    const events = await runTurn({ assistant, flows, message: "hello" });
    const flowEvent = events.find((e) => e.type === "flow");
    expect(flowEvent).toMatchObject({ flowName: "Usage limit" });
    const parts = events
      .filter((e) => e.type === "part")
      .map((e) => (e as { part: ChatReplyPart }).part);
    expect(parts[0]).toMatchObject({
      type: "text",
      text: "Included usage exhausted.",
    });
    expect(parts[1]).toMatchObject({ type: "help_desk" });
    // The exchange persists like any turn: the visitor is never dropped.
    const done = doneEvent(events);
    expect(done.messageId).toBeTruthy();
  });

  it("a pending organization runs no turn at all, not even on its own key", async () => {
    // Managed onboarding (#444): a fresh signup can build everything, but its
    // assistants stay silent until staff activate it. Unlike the usage cap
    // this applies to bring-your-own-key traffic too, because a pending
    // organization is not yet a customer.
    const { assistant, flows } = await fixture();
    const metering = { called: false };
    registerEnterpriseCapabilities({
      activation: {
        getActivation: async () => ({
          state: "pending",
          visitorMessage: "This assistant isn’t available yet.",
        }),
      },
      metering: {
        checkUsage: async () => {
          metering.called = true;
          return { outcome: "allow" };
        },
        getUsageLimits: async () => null,
      },
    });

    const events = await runTurn({ assistant, flows, message: "hello" });

    expect(events.find((e) => e.type === "flow")).toMatchObject({
      flowName: "Pending activation",
    });
    const parts = events
      .filter((e) => e.type === "part")
      .map((e) => (e as { part: ChatReplyPart }).part);
    expect(parts[0]).toMatchObject({
      type: "text",
      text: "This assistant isn’t available yet.",
    });
    // The visitor still gets a way to reach a human, and the exchange is
    // persisted like any other turn.
    expect(parts[1]).toMatchObject({ type: "help_desk" });
    expect(doneEvent(events).messageId).toBeTruthy();
    // No credential was even considered: the org has no funded traffic yet.
    expect(metering.called).toBe(false);
  });

  it("the OSS default lets every organization answer, self-hosting is never gated", async () => {
    // The whole open-core boundary rests on this: with no enterprise
    // registration, activation is unconditionally active.
    const { assistant, flows } = await fixture();
    const events = await runTurn({ assistant, flows, message: "hello" });
    expect(events.find((e) => e.type === "flow")).not.toMatchObject({
      flowName: "Pending activation",
    });
    doneEvent(events);
  });

  it("only a block interrupts the turn, the no-credential path never even asks", async () => {
    const { assistant, flows } = await fixture();
    // Deliberately offline: no credentials resolve → connectionKind null →
    // checkUsage is never called, proving the deterministic path is exempt
    // from the gate. (Warn-through-the-gate, outcome "warn" leaves the turn
    // untouched, is covered at the unit level in ee/metering.test.ts; a
    // warn turn here would need a live model call.)
    const checkUsage = { called: false };
    registerEnterpriseCapabilities({
      metering: {
        checkUsage: async () => {
          checkUsage.called = true;
          return {
            outcome: "warn",
            usedFraction: 0.9,
            resource: "ai",
            window: "week",
            resetsAt: new Date(Date.now() + 86_400_000).toISOString(),
          };
        },
        getUsageLimits: async () => null,
      },
    });
    const events = await runTurn({ assistant, flows, message: "hello there" });
    expect(checkUsage.called).toBe(false);
    expect(events.find((e) => e.type === "flow")).not.toMatchObject({
      flowName: "Usage limit",
    });
    doneEvent(events);
  });
});

/**
 * The replay exists for one thing: an outcome persisted while the Visitor was
 * away, which their live transcript never saw (#841). A proactive Notification
 * is the opposite case — the widget rendered it as it fired — so replaying it
 * shows the nudge a second time, inside the answer to the message the Visitor
 * typed after reading it. The client reducer de-dupes only `component` parts,
 * so nothing downstream catches this.
 */
describe("replayableTrailingParts", () => {
  const assistant = (parts: ChatReplyPart[], requestId: string | null = "review-background") => ({
    requestId,
    id: crypto.randomUUID(),
    conversationId: "c1",
    role: "assistant" as const,
    content: parts as unknown[],
    flowName: "",
    feedback: 0 as const,
    createdAt: new Date().toISOString(),
  });
  const user = () => ({
    id: crypto.randomUUID(),
    conversationId: "c1",
    role: "user" as const,
    content: [{ type: "text", action: "message", text: "hello" }] as unknown[],
    flowName: "",
    feedback: 0 as const,
    createdAt: new Date().toISOString(),
  });

  const gateOutcome: ChatReplyPart = {
    type: "text",
    action: "custom_message",
    text: "Approved, your refund is on its way.",
  };
  const nudge: ChatReplyPart = {
    type: "text",
    action: "notification",
    text: "Need a hand with fees?",
  };
  const nudgeButton: ChatReplyPart = {
    type: "button",
    action: "notification",
    label: "Fees",
    buttonType: "send_text",
    text: "Tell me about fees",
  };

  it.each([null, "ordinary-turn"])("does not replay an ordinary completed answer (%s)", (requestId) => {
    expect(replayableTrailingParts([user(), assistant([gateOutcome], requestId)] as never)).toEqual([]);
  });

  it("does not trust a gate-like ID paired with a user turn", () => {
    expect(replayableTrailingParts([{ ...user(), requestId: "review-user" }, assistant([gateOutcome], "review-user")] as never)).toEqual([]);
  });

  it("keeps asynchronous review and webhook outcomes in order, excluding audit calls", () => {
    const audit = { type: "tool_calls", calls: [] } as unknown as ChatReplyPart;
    const callback = { ...gateOutcome, text: "Callback received" };
    const stored = [user(), assistant([nudge], "ordinary-turn"), assistant([gateOutcome, audit]), assistant([callback], "webhook-background")];
    expect(replayableTrailingParts(stored as never)).toEqual([gateOutcome, callback]);
  });

  it("replays an outcome the Visitor never saw", () => {
    const stored = [user(), assistant([gateOutcome])];
    expect(replayableTrailingParts(stored as never)).toEqual([gateOutcome]);
  });

  it("never replays a proactive Notification the widget already rendered", () => {
    const stored = [assistant([nudge, nudgeButton])];
    expect(replayableTrailingParts(stored as never)).toEqual([]);
  });

  it("keeps the outcome when a nudge trails beside it", () => {
    const stored = [user(), assistant([nudge]), assistant([gateOutcome])];
    expect(replayableTrailingParts(stored as never)).toEqual([gateOutcome]);
  });

  it("stops at the Visitor's last message", () => {
    const stored = [assistant([gateOutcome]), user()];
    expect(replayableTrailingParts(stored as never)).toEqual([]);
  });
});

describe("concurrency admission", () => {
  // As in the plan-cap gate: the platform env key makes the mock assistant's
  // google model resolve without any network call, and a verbatim Flow
  // answers it, so what is under test is the slot and nothing else.
  const PLATFORM_KEY = "GOOGLE_GENERATIVE_AI_API_KEY";

  // The limits under test are the defaults, whatever the shell running the
  // suite exports.
  const CAPACITY_ENV = [
    "CHAT_MAX_CONCURRENT_TURNS_PER_ORG",
    "CHAT_MAX_CONCURRENT_TURNS_PER_PLATFORM_PROVIDER",
    "CHAT_TURN_QUEUE_WAIT_MS",
  ] as const;
  const saved = Object.fromEntries(CAPACITY_ENV.map((name) => [name, process.env[name]]));
  beforeEach(() => {
    for (const name of CAPACITY_ENV) delete process.env[name];
  });
  afterEach(() => {
    delete process.env[PLATFORM_KEY];
    for (const name of CAPACITY_ENV) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  });

  async function verbatimTurn(watchedDb: Db, subjectId: string) {
    const { assistant } = await fixture();
    const exact = await db.createFlow(assistant.id, {
      name: "Slot check",
      description: "check the slot",
      actions: ["custom_message"],
      customMessage: "slot checked",
    });
    const stream = await streamConversationTurn({
      db: watchedDb,
      assistant,
      flows: [exact],
      connections: [],
      organizationId: DEMO_ORG.id,
      subjectType: "visitor",
      subjectId,
      message: "check the slot",
      signal: new AbortController().signal,
    });
    const text = await new Response(stream).text();
    return text
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as RuntimeEvent);
  }

  it("holds one slot per scope for the turn and gives it back after", async () => {
    process.env[PLATFORM_KEY] = "test-platform-key";
    const acquired: { key: string; limit: number }[][] = [];
    let released = 0;
    const watchedDb: Db = {
      ...db,
      async acquireTurnConcurrency(input) {
        acquired.push(input.scopes);
        return db.acquireTurnConcurrency(input);
      },
      async releaseTurnConcurrency(leaseId) {
        released += 1;
        return db.releaseTurnConcurrency(leaseId);
      },
    };
    const events = await verbatimTurn(watchedDb, "visitor-slot-ok");
    expect(events.at(-1)?.type).toBe("done");
    expect(acquired).toEqual([
      [
        { key: `org:${DEMO_ORG.id}`, limit: 50 },
        { key: "platform:google", limit: 200 },
      ],
    ]);
    expect(released).toBe(1);
  });

  it("answers busy, with a wait, when every slot stays taken", async () => {
    process.env[PLATFORM_KEY] = "test-platform-key";
    process.env.CHAT_TURN_QUEUE_WAIT_MS = "0";
    const watchedDb: Db = {
      ...db,
      async acquireTurnConcurrency() {
        return null;
      },
    };
    const events = await verbatimTurn(watchedDb, "visitor-slot-busy");
    const error = events.find((event) => event.type === "error");
    expect(error).toMatchObject({ type: "error", code: "busy" });
    expect((error as { retryAfterMs?: number }).retryAfterMs).toBeGreaterThanOrEqual(4_000);
    // The turn never reached the engine: no Flow answered.
    expect(events.some((event) => event.type === "flow")).toBe(false);
  });

  it("takes no slot on the deterministic no-model path", async () => {
    let acquired = 0;
    const watchedDb: Db = {
      ...db,
      async acquireTurnConcurrency(input) {
        acquired += 1;
        return db.acquireTurnConcurrency(input);
      },
    };
    const events = await verbatimTurn(watchedDb, "visitor-slot-none");
    expect(events.at(-1)?.type).toBe("done");
    expect(acquired).toBe(0);
  });
});


describe("live Business hours in published Conversation Turns", () => {
  it("applies a holiday edit without changing the Publication", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-07-06T12:00:00Z"));
    try {
      const { assistant } = await fixture();
      const hours = defaultChannelAvailability().hours;
      hours.monday = { enabled: true, ranges: [{ id: "shift", opensHour: 9, opensMinute: 0, closesHour: 17, closesMinute: 0 }] };
      const schedule = await db.saveBusinessHours(DEMO_ORG.id, null, { name: "Live calendar", timezone: "UTC", hours, holidays: [], isDefault: false });
      const flow = await db.createFlow(assistant.id, { name: "Office opening", description: "office opening", actions: ["custom_message"], customMessage: "The office is open", conditions: [{ id: "gate", kind: "schedule", mode: "business_hours", businessHoursId: schedule.id, direction: "during" }] });
      const publication = await db.createPublication(assistant.id, buildPublicationConfig(assistant, [flow], []));
      const snapshotFlows = publication.config.flows;
      const first = await runTurn({ assistant, flows: snapshotFlows, message: "office opening", subjectId: "hours-before" });
      expect(JSON.stringify(first)).toContain("The office is open");
      const origin = await db.createAssistant(DEMO_ORG.id, { title: "Hours handover" });
      const handover = await db.createFlow(origin.id, { name: "Office", description: "office opening", actions: ["handover"], actionSettings: { handover: { assistantId: assistant.id } } });
      const firstHandover = await runTurn({ assistant: origin, flows: [handover], message: "office opening", subjectId: "handover-before" });
      expect(JSON.stringify(firstHandover)).toContain("The office is open");
      await db.saveBusinessHours(DEMO_ORG.id, schedule.id, { ...schedule, holidays: [{ id: "closure", name: "Closure", startDate: "2026-07-06", endDate: "2026-07-06", yearly: false }] });
      const second = await runTurn({ assistant, flows: snapshotFlows, message: "office opening", subjectId: "hours-after" });
      expect(JSON.stringify(second)).not.toContain("The office is open");
      const secondHandover = await runTurn({ assistant: origin, flows: [handover], message: "office opening", subjectId: "handover-after" });
      expect(JSON.stringify(secondHandover)).not.toContain("The office is open");
      expect((await db.getLatestPublication(assistant.id))?.id).toBe(publication.id);
    } finally { vi.useRealTimers(); }
  });
});
