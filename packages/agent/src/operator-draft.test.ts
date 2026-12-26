import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@agent-hub/db";
import { DEMO_ORG, getMockDb } from "@agent-hub/db";
import type { KnowledgeSearchResult } from "@agent-hub/core";
import { resolveAssistantChatModel } from "./models";
import { draftOperatorReply } from "./operator-draft";
import { ProviderRateLimitedError } from "./rate-limit-retry";

const mocks = vi.hoisted(() => ({ generateObject: vi.fn() }));
vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  generateObject: mocks.generateObject,
}));
vi.mock("./models", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./models")>()),
  resolveAssistantChatModel: vi.fn(),
}));

const store = getMockDb();
const hit = (n: number): KnowledgeSearchResult => ({
  conceptId: `concept-${n}`,
  conceptTitle: `Policy ${n}`,
  conceptPath: `p${n}.md`,
  collectionId: "col-1",
  collectionName: "Policies",
  sourceName: `policy-${n}.pdf`,
  sourceId: `src-${n}`,
  directAccess: false,
  resourceUrl: null,
  content: `Fact number ${n}.`,
  similarity: 0.9,
});

const searchChunks = vi.fn();
const releaseSlot = vi.fn();
const acquireSlot = vi.fn();
const releaseBudget = vi.fn();
const settleBudget = vi.fn();
const appendMessage = vi.fn();
const appendOperatorMessage = vi.fn();
let budget: { dailyTokenLimit: number; enforcement: "block" } | null = null;

const db = Object.assign(Object.create(store) as Db, {
  searchChunks,
  appendMessage,
  appendOperatorMessage,
  acquireTurnConcurrency: acquireSlot,
  releaseTurnConcurrency: releaseSlot,
  reserveOrgBudget: async () => (budget ? "reservation" : null),
  releaseOrgBudgetReservation: releaseBudget,
  settleOrgBudgetReservation: settleBudget,
});

async function setup(texts: string[] = ["When can I enrol?"], collectionId: string | null = null) {
  const assistant = await store.createAssistant(DEMO_ORG.id, { title: "Draft test" });
  const conversation = await store.createConversation({
    assistantId: assistant.id,
    subjectType: "visitor",
    subjectId: `v-${crypto.randomUUID()}`,
    title: "t",
  });
  for (const text of texts) {
    await store.appendMessage({ conversationId: conversation.id, role: "user", content: [{ type: "text", text }] });
  }
  return { assistant, conversation: { ...conversation, collectionId } };
}

function draft(
  target: Awaited<ReturnType<typeof setup>>,
  over: Partial<Parameters<typeof draftOperatorReply>[0]> = {}
) {
  return draftOperatorReply({
    db,
    systemDb: db,
    ...target,
    memberId: "member-1",
    started: null,
    signal: new AbortController().signal,
    ...over,
  });
}

beforeEach(() => {
  budget = { dailyTokenLimit: 1_000_000, enforcement: "block" };
  vi.spyOn(store, "getOrgBudget").mockImplementation(async () => budget as never);
  vi.spyOn(console, "error").mockImplementation(() => {});
  mocks.generateObject.mockResolvedValue({
    object: { reply: "Enrolment opens in May.", usedSources: [1] },
    usage: { inputTokens: 12, outputTokens: 5 },
  });
  vi.mocked(resolveAssistantChatModel).mockReturnValue({
    model: {},
    provider: "anthropic",
    modelId: "claude-test",
    credentialKind: "platform",
    usedFallback: false,
  } as unknown as ReturnType<typeof resolveAssistantChatModel>);
  searchChunks.mockResolvedValue([hit(1), hit(2)]);
  acquireSlot.mockResolvedValue("lease");
  releaseSlot.mockResolvedValue(undefined);
  releaseBudget.mockResolvedValue(undefined);
  settleBudget.mockResolvedValue(true);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

describe("draftOperatorReply", () => {
  it("returns the text and only the Sources it used, and saves no message", async () => {
    mocks.generateObject.mockResolvedValue({
      object: { reply: "  Enrolment opens in May. ", usedSources: [2, 2, 0, 9, -1, 1.5] },
      usage: { inputTokens: 12, outputTokens: 5 },
    });
    const result = await draft(await setup());
    expect(result).toMatchObject({ ok: true, draft: { text: "Enrolment opens in May." } });
    expect(result.ok && result.draft.sources.map((source) => source.conceptTitle)).toEqual(["Policy 2"]);
    expect(appendMessage).not.toHaveBeenCalled();
    expect(appendOperatorMessage).not.toHaveBeenCalled();
  });

  it("meters the call under its own stage, Member and Conversation, and frees the slot", async () => {
    const target = await setup();
    await draft(target);
    expect(settleBudget).toHaveBeenCalledWith("reservation", [
      expect.objectContaining({
        stage: "operator_draft",
        surface: "widget",
        conversationId: target.conversation.id,
        spenders: { memberId: "member-1" },
        inputTokens: 12,
        outputTokens: 5,
      }),
    ]);
    expect(releaseSlot).toHaveBeenCalledOnce();
  });

  it("asks no model before a Visitor wrote anything", async () => {
    expect(await draft(await setup([]))).toEqual({ ok: false, reason: "no_question" });
    expect(mocks.generateObject).not.toHaveBeenCalled();
    expect(acquireSlot).not.toHaveBeenCalled();
  });

  it("says when no model is connected, and never offers a Member's own subscription", async () => {
    vi.mocked(resolveAssistantChatModel).mockReturnValue(null);
    expect(await draft(await setup())).toEqual({ ok: false, reason: "no_model" });
    // Two arguments: no KeyResolution reaches the resolver.
    expect(vi.mocked(resolveAssistantChatModel).mock.calls[0]).toHaveLength(2);
  });

  it("stops on a spent budget before it takes a slot", async () => {
    budget = { dailyTokenLimit: 0, enforcement: "block" };
    vi.spyOn(store, "getOrgTokensUsedToday").mockResolvedValue(10);
    expect(await draft(await setup())).toEqual({ ok: false, reason: "budget" });
    expect(acquireSlot).not.toHaveBeenCalled();
    expect(mocks.generateObject).not.toHaveBeenCalled();
  });

  it("answers busy when every slot is taken or the provider refuses, and releases the reservation", async () => {
    const target = await setup();
    mocks.generateObject.mockRejectedValue(new ProviderRateLimitedError({ statusCode: 429, retryAfterMs: 1_000 } as never));
    expect(await draft(target)).toEqual({ ok: false, reason: "busy" });
    expect(releaseBudget).toHaveBeenCalledWith("reservation");
    expect(releaseSlot).toHaveBeenCalledOnce();

    releaseBudget.mockClear();
    mocks.generateObject.mockClear();
    acquireSlot.mockResolvedValue(null);
    vi.useFakeTimers();
    try {
      const pending = draft(target);
      await vi.advanceTimersByTimeAsync(4_000);
      expect(await pending).toEqual({ ok: false, reason: "busy" });
    } finally {
      vi.useRealTimers();
    }
    expect(mocks.generateObject).not.toHaveBeenCalled();
    expect(releaseBudget).toHaveBeenCalledWith("reservation");
  });

  it("searches assistant-wide when the anchored Collection has no match", async () => {
    searchChunks.mockResolvedValueOnce([]).mockResolvedValueOnce([hit(1)]);
    const result = await draft(await setup(["Fees?", "And for evening students?"], "col-1"));
    expect(searchChunks.mock.calls.map((call) => call[1])).toEqual(["col-1", null]);
    expect(searchChunks.mock.calls[0]![2]).toMatchObject({ text: "Fees?\nAnd for evening students?" });
    expect(result.ok && result.draft.sources).toHaveLength(1);
  });

  it("fails, and does not claim that no Source exists, when the search breaks", async () => {
    searchChunks.mockRejectedValue(new Error("index down"));
    expect(await draft(await setup())).toEqual({ ok: false, reason: "failed" });
    expect(mocks.generateObject).not.toHaveBeenCalled();
    expect(releaseSlot).toHaveBeenCalledOnce();
    expect(releaseBudget).toHaveBeenCalledOnce();
  });

  it("rethrows a cancel and frees what it held", async () => {
    const controller = new AbortController();
    mocks.generateObject.mockImplementation(async () => {
      controller.abort();
      controller.signal.throwIfAborted();
    });
    await expect(draft(await setup(), { signal: controller.signal })).rejects.toThrow();
    expect(releaseSlot).toHaveBeenCalledOnce();
    expect(releaseBudget).toHaveBeenCalledOnce();
  });

  it("answers with the published configuration, and gives the model what the Member started", async () => {
    const target = await setup();
    vi.spyOn(store, "getLatestPublication").mockResolvedValue({
      config: { assistant: { answeringStyle: "Published style", modelId: "published-model" } },
    } as never);
    await draft(
      { ...target, assistant: { ...target.assistant, answeringStyle: "Live style" } },
      { started: "Dear Sam," }
    );
    expect(vi.mocked(resolveAssistantChatModel).mock.calls[0]![0]).toMatchObject({ modelId: "published-model" });
    const call = mocks.generateObject.mock.calls[0]![0] as { system: string; prompt: string };
    expect(call.system).toContain("Published style");
    expect(call.system).not.toContain("Live style");
    expect(call.prompt).toContain("Dear Sam,");
    expect(call.prompt).toContain("Visitor: When can I enrol?");
  });
});
