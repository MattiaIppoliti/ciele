import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StoredMessage } from "@agent-hub/core";
import type { Db } from "@agent-hub/db";
import { DEMO_ORG, getMockDb } from "@agent-hub/db";
import {
  SUMMARY_HEAD_CHARS,
  SUMMARY_TAIL_CHARS,
  summariseConversation,
  summariseEscalation,
} from "./conversation-summary";
import { getClassifierModel } from "./models";

const mocks = vi.hoisted(() => ({ generateObject: vi.fn(), generateText: vi.fn() }));
vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  generateObject: mocks.generateObject,
  generateText: mocks.generateText,
}));
vi.mock("./models", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./models")>();
  return { ...actual, getClassifierModel: vi.fn(actual.getClassifierModel) };
});

function message(role: StoredMessage["role"], text: string): StoredMessage {
  return {
    id: `m-${Math.random()}`,
    conversationId: "c-1",
    role,
    content: [{ type: "text", text }],
    flowId: null,
    flowName: null,
    feedback: 0,
    trace: null,
    createdAt: "2026-10-21T10:00:00.000Z",
  };
}

describe("summariseEscalation (#1081)", () => {
  it("summarises nothing before the Visitor wrote, and asks no model", async () => {
    const db = getMockDb();
    const connections = vi.spyOn(db, "listProviderConnections");
    expect(
      await summariseEscalation({
        db,
        organizationId: DEMO_ORG.id,
        assistantId: "a-1",
        messages: [message("assistant", "Welcome!")],
      })
    ).toBeNull();
    expect(connections).not.toHaveBeenCalled();
  });

  it("returns null rather than failing when no connection can answer", async () => {
    const db = getMockDb();
    vi.spyOn(db, "listProviderConnections").mockResolvedValue([]);
    expect(
      await summariseEscalation({
        db,
        organizationId: DEMO_ORG.id,
        assistantId: "a-1",
        messages: [message("user", "My order never arrived")],
      })
    ).toBeNull();
  });

  it("returns null rather than failing when the connection read throws", async () => {
    const db = getMockDb();
    vi.spyOn(db, "listProviderConnections").mockRejectedValue(new Error("down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(
      await summariseEscalation({
        db,
        organizationId: DEMO_ORG.id,
        assistantId: "a-1",
        messages: [message("user", "Help")],
      })
    ).toBeNull();
  });
});

describe("the gated summary call", () => {
  const store = getMockDb();
  const release = vi.fn();
  const settle = vi.fn();
  let reservation: string | null = "reservation";
  const db = Object.assign(Object.create(store) as Db, {
    reserveOrgBudget: async () => reservation,
    releaseOrgBudgetReservation: release,
    settleOrgBudgetReservation: settle,
  });
  const thread = [message("user", "Where is my refund?"), message("assistant", "It was sent on Monday.")];
  const summarise = (messages = thread) =>
    summariseConversation({
      db,
      organizationId: DEMO_ORG.id,
      assistantId: "a-1",
      conversationId: "c-1",
      messages,
      memberId: "member-1",
    });
  const escalate = () =>
    summariseEscalation({ db, organizationId: DEMO_ORG.id, assistantId: "a-1", messages: thread });

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.resetAllMocks();
    reservation = "reservation";
    release.mockResolvedValue(undefined);
    settle.mockResolvedValue(true);
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(store, "getOrgBudget").mockResolvedValue({ dailyTokenLimit: 1_000_000, enforcement: "block" } as never);
    vi.spyOn(store, "getAssistant").mockResolvedValue({ guardrails: [] } as never);
    vi.mocked(getClassifierModel).mockReturnValue({
      model: {},
      provider: "anthropic",
      modelId: "claude-test",
      credentialKind: "platform",
    } as never);
    mocks.generateObject.mockResolvedValue({
      object: { wants: " A refund. ", answered: "x".repeat(700), open: "" },
      usage: { inputTokens: 12, outputTokens: 5 },
    });
    mocks.generateText.mockResolvedValue({ text: " Short. ", usage: { inputTokens: 3, outputTokens: 1 } });
  });
  afterEach(() => vi.restoreAllMocks());

  it("returns the clipped fields and what they cover, and records who asked", async () => {
    const result = await summarise([...thread, message("system", "Dana joined")]);
    expect(result).toMatchObject({
      ok: true,
      summary: { wants: "A refund.", open: "", throughMessageId: thread[1]!.id, modelId: "claude-test" },
    });
    expect(result.ok && result.summary.answered).toHaveLength(600);
    expect(result.ok && "partial" in result.summary).toBe(false);
    expect(settle).toHaveBeenCalledWith("reservation", [
      expect.objectContaining({
        stage: "conversation_summary",
        surface: "preview",
        conversationId: "c-1",
        inputTokens: 12,
        outputTokens: 5,
        spenders: { memberId: "member-1" },
      }),
    ]);
    expect(mocks.generateObject.mock.calls[0]![0].prompt).not.toContain("Dana joined");
  });

  it("keeps the opening and the end of a long transcript, and says so", async () => {
    const middle = message("assistant", `MIDDLE${"y".repeat(SUMMARY_HEAD_CHARS + SUMMARY_TAIL_CHARS)}`);
    const result = await summarise([message("user", "FIRST question"), middle, message("user", "LAST question")]);
    const { prompt } = mocks.generateObject.mock.calls[0]![0] as { prompt: string };
    expect(prompt).toContain("FIRST question");
    expect(prompt).toContain("LAST question");
    expect(prompt).toContain("left out here");
    expect(prompt.length).toBeLessThan(SUMMARY_HEAD_CHARS + SUMMARY_TAIL_CHARS + 200);
    expect(result).toMatchObject({ ok: true, summary: { partial: true } });
  });

  it("names a missing provider", async () => {
    vi.mocked(getClassifierModel).mockReturnValue(null);
    expect(await summarise()).toEqual({ ok: false, reason: "no_model" });
  });

  it("calls no model past a blocking budget, for either summary", async () => {
    reservation = null;
    expect(await summarise()).toEqual({ ok: false, reason: "budget" });
    expect(await escalate()).toBeNull();
    expect(mocks.generateObject).not.toHaveBeenCalled();
    expect(mocks.generateText).not.toHaveBeenCalled();
  });

  it("releases the reservation when the call fails, for either summary", async () => {
    mocks.generateObject.mockRejectedValue(new Error("timeout"));
    mocks.generateText.mockRejectedValue(new Error("timeout"));
    expect(await summarise()).toEqual({ ok: false, reason: "failed" });
    expect(await escalate()).toBeNull();
    expect(release).toHaveBeenCalledTimes(2);
    expect(settle).not.toHaveBeenCalled();
  });

  it("settles the escalation summary under its own stage", async () => {
    expect(await escalate()).toBe("Short.");
    expect(settle).toHaveBeenCalledWith("reservation", [
      expect.objectContaining({ stage: "escalation_summary", surface: "widget", inputTokens: 3 }),
    ]);
  });

  it("fails when the model says nothing about what the Visitor wants", async () => {
    mocks.generateObject.mockResolvedValue({ object: { wants: " ", answered: "", open: "" }, usage: {} });
    expect(await summarise()).toEqual({ ok: false, reason: "failed" });
  });
});
