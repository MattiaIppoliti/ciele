import { describe, expect, it, vi } from "vitest";
import { DEMO_MEMBER, DEMO_ORG, getMockDb } from "@agent-hub/db";

import {
  getInboxConversationReviewOp,
  getInboxFacetsOp,
  listInboxPageOp,
  readConversationsForExportOp,
  readInboxSummaryWindowOp,
  setConversationLegalHoldOp,
  summariseConversationOp,
} from "./inbox";
import type { OperationContext } from "./operation";
import { authorizeOperation } from "./operation";

function context(): OperationContext {
  return {
    organizationId: DEMO_ORG.id,
    userId: DEMO_MEMBER.userId,
    role: "viewer",
    db: getMockDb(),
    ports: {},
  };
}

describe("Inbox read model", () => {
  it("uses the same full query contract for pages and bounded summary traversal", async () => {
    const ctx = context();
    const pageSpy = vi.spyOn(ctx.db, "getInboxPage");
    const query = { search: "demo", feedback: "up" as const, staff: "include" as const };

    await listInboxPageOp.run(ctx, { ...query, limit: 7 });
    expect(pageSpy).toHaveBeenCalledWith(
      DEMO_ORG.id,
      expect.objectContaining({ ...query, limit: 7 }),
    );

    const summary = await readInboxSummaryWindowOp.run(ctx, {
      query,
      limit: 25,
    });
    expect(summary.conversations.length).toBeLessThanOrEqual(25);
    expect(pageSpy).toHaveBeenLastCalledWith(
      DEMO_ORG.id,
      expect.objectContaining({ ...query, limit: 25 }),
    );
  });

  it("reads export transcripts from filtered pages instead of the legacy unbounded list", async () => {
    const ctx = context();
    const pageSpy = vi.spyOn(ctx.db, "getInboxPage");
    const first = (await ctx.db.getInboxPage(DEMO_ORG.id, { limit: 1 }))
      .conversations[0];

    const result = await readConversationsForExportOp.run(ctx, {
      query: { conversationIds: [first.id, "forged-id"] },
      limit: 500,
    });

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.conversation.id).toBe(first.id);
    expect(pageSpy).toHaveBeenLastCalledWith(
      DEMO_ORG.id,
      expect.objectContaining({ conversationIds: [first.id, "forged-id"] }),
    );
  });

  it("guards facets and review hydration through the organization read boundary", async () => {
    const ctx = context();
    const page = await listInboxPageOp.run(ctx, { limit: 1 });
    const first = page.conversations[0];

    await expect(getInboxFacetsOp.run(ctx, {})).resolves.toMatchObject({
      locations: expect.any(Array),
    });
    await expect(
      getInboxConversationReviewOp.run(ctx, { conversationId: first.id }),
    ).resolves.toMatchObject({ messages: expect.any(Array) });

    await expect(
      getInboxConversationReviewOp.run(
        { ...ctx, organizationId: "foreign-org" },
        { conversationId: first.id },
      ),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  // The Human review card shipped reading a `reviews` state nothing filled on
  // select, so it either never appeared or showed the *previous* Conversation's
  // requests. It belongs to the same hydration as the transcript: one read, one
  // conversation, and never a list that outlives the selection.
  it("hydrates the conversation's review requests with its transcript", async () => {
    const ctx = context();
    const page = await listInboxPageOp.run(ctx, { limit: 10 });
    const first = page.conversations[0]!;

    const listSpy = vi.spyOn(ctx.db, "table");
    const review = await getInboxConversationReviewOp.run(ctx, {
      conversationId: first.id,
    });
    expect(review.reviews).toEqual(expect.any(Array));
    expect(listSpy).toHaveBeenCalledWith("reviewRequests");

    await ctx.db.table("reviewRequests").insert({
      organizationId: DEMO_ORG.id,
      assistantId: first.assistantId ?? "assistant-demo",
      conversationId: first.id,
      flowId: "flow-demo",
      actionIndex: 0,
      title: "Approve refund",
      message: "",
      summary: "",
      channel: "email",
      assignees: ["ann@campus.edu"],
      inputs: [],
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      haltMessage: "",
      simulated: false,
    });

    const withReview = await getInboxConversationReviewOp.run(ctx, {
      conversationId: first.id,
    });
    expect(withReview.reviews).toHaveLength(1);
    expect(withReview.reviews[0]!.conversationId).toBe(first.id);

    // A request belonging to another Conversation must not ride along: the
    // stale card the fix removes was exactly a list from a different one.
    await ctx.db.table("reviewRequests").insert({
      organizationId: DEMO_ORG.id,
      assistantId: first.assistantId ?? "assistant-demo",
      conversationId: "conv-somewhere-else",
      flowId: "flow-demo",
      actionIndex: 0,
      title: "Somewhere else",
      message: "",
      summary: "",
      channel: "email",
      assignees: ["bob@campus.edu"],
      inputs: [],
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      haltMessage: "",
      simulated: false,
    });
    const still = await getInboxConversationReviewOp.run(ctx, {
      conversationId: first.id,
    });
    expect(still.reviews.map((r) => r.conversationId)).toEqual([first.id]);
  });
});

describe("legal hold (#801, CYB-12)", () => {
  it("flips the flag on an owned conversation and survives a page read", async () => {
    const ctx = context();
    const first = (await ctx.db.getInboxPage(DEMO_ORG.id, { limit: 1 }))
      .conversations[0]!;

    const held = await setConversationLegalHoldOp.run(ctx, {
      id: first.id,
      legalHold: true,
    });
    expect(held.legalHold).toBe(true);

    const reread = (
      await ctx.db.getInboxPage(DEMO_ORG.id, {
        conversationIds: [first.id],
        staff: "include",
        limit: 1,
      })
    ).conversations[0]!;
    expect(reread.legalHold).toBe(true);

    const released = await setConversationLegalHoldOp.run(ctx, {
      id: first.id,
      legalHold: false,
    });
    expect(released.legalHold).toBe(false);
  });

  it("is an administrative act, not a member one", () => {
    // Suspending a deletion the Organization committed to is the same rung as
    // setting the retention window itself.
    expect(setConversationLegalHoldOp.capability).toBe("inbox:legalHold");
  });

  it("refuses a conversation outside the caller's Organization", async () => {
    const ctx = context();
    await expect(
      setConversationLegalHoldOp.run(
        { ...ctx, organizationId: "some-other-org" },
        { id: "conv-demo", legalHold: true },
      ),
    ).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("deleting a Conversation with an open webhook gate (#842)", () => {
  it("tells the other system to stop before the row cascades away", async () => {
    const ctx = context();
    const assistant = await ctx.db.createAssistant(DEMO_ORG.id, { title: "Gate" });
    const conversation = await ctx.db.createConversation({
      assistantId: assistant.id,
      subjectType: "visitor",
      subjectId: "v-1",
      title: "Waiting",
    });
    const order: string[] = [];
    const deleteConversation = ctx.db.deleteConversation.bind(ctx.db);
    ctx.db.deleteConversation = async (id) => {
      order.push(`delete:${id}`);
      await deleteConversation(id);
    };
    ctx.ports = {
      unsubscribeWebhooks: async (id) => {
        order.push(`unsubscribe:${id}`);
      },
    };
    const { deleteConversationOp } = await import("./inbox");
    await deleteConversationOp.run(ctx, { id: conversation.id });
    expect(order).toEqual([`unsubscribe:${conversation.id}`, `delete:${conversation.id}`]);
    expect(await ctx.db.getConversation(conversation.id)).toBeNull();
  });
});

describe("the Conversation Summary", () => {
  const db = getMockDb();
  const say = (conversationId: string, role: "user" | "assistant", text: string) =>
    db.appendMessage({ conversationId, role, content: [{ type: "text", text }] });
  async function thread(count: number) {
    const assistant = await db.createAssistant(DEMO_ORG.id, { title: "Summary test" });
    const conversation = await db.createConversation({
      assistantId: assistant.id,
      subjectType: "visitor",
      subjectId: `summary-${crypto.randomUUID()}`,
      metadata: { browser: "Safari" },
    });
    for (let i = 0; i < count; i += 1) await say(conversation.id, i % 2 ? "assistant" : "user", `message ${i}`);
    return conversation;
  }
  const port = vi.fn<NonNullable<NonNullable<OperationContext["ports"]>["summariseConversation"]>>(
    async ({ messages }) => ({
      ok: true,
      summary: {
        wants: "A refund",
        answered: "",
        open: "",
        throughMessageId: messages.at(-1)!.id,
        generatedAt: "2026-12-01T10:00:00.000Z",
        modelId: "test",
      },
    }),
  );
  const ctx = (): OperationContext => ({ ...context(), ports: { summariseConversation: port } });

  it("writes once, reuses while current, and writes again after a new message", async () => {
    port.mockClear();
    const { id } = await thread(6);
    const first = await summariseConversationOp.run(ctx(), { id });
    expect((await db.getConversation(id))?.metadata).toMatchObject({ browser: "Safari", summary: first });
    await expect(getInboxConversationReviewOp.run(ctx(), { conversationId: id })).resolves.toMatchObject({ summary: first });
    await expect(summariseConversationOp.run(ctx(), { id })).resolves.toEqual(first);
    expect(port).toHaveBeenCalledOnce();

    await say(id, "user", "One more thing");
    const second = await summariseConversationOp.run(ctx(), { id });
    expect(port).toHaveBeenCalledTimes(2);
    expect(port.mock.lastCall![0]).toMatchObject({ memberId: DEMO_MEMBER.userId, conversationId: id });
    expect(second.throughMessageId).not.toBe(first.throughMessageId);
  });

  it("refuses a short thread, a foreign one and a Teammate's, before any call", async () => {
    port.mockClear();
    const { id } = await thread(5);
    await expect(summariseConversationOp.run(ctx(), { id })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(
      summariseConversationOp.run({ ...ctx(), organizationId: "foreign-org" }, { id }),
    ).rejects.toMatchObject({ code: "not_found" });
    const teammate = await db.table("teammates").insert({
      organizationId: DEMO_ORG.id,
      ownerId: DEMO_MEMBER.userId,
      name: "Iris",
    });
    const own = await db.createConversation({
      teammateId: teammate.id,
      subjectType: "member",
      subjectId: DEMO_MEMBER.userId,
    });
    await expect(summariseConversationOp.run(ctx(), { id: own.id })).rejects.toMatchObject({ code: "not_found" });
    expect(port).not.toHaveBeenCalled();
  });

  it("stores nothing when messages were deleted meanwhile", async () => {
    const { id } = await thread(6);
    const read = vi.spyOn(db, "getConversation");
    const before = (await db.getConversation(id))!;
    read.mockResolvedValueOnce(before).mockResolvedValueOnce({ ...before, messagesDeletedThrough: "2026-12-01T00:00:00.000Z" });
    await expect(summariseConversationOp.run(ctx(), { id })).rejects.toMatchObject({ code: "conflict" });
    read.mockRestore();
    expect((await db.getConversation(id))?.metadata.summary).toBeUndefined();
  });

  it.each([
    [{ ok: false, reason: "no_model" }, "invalid_input", /No AI provider/],
    [{ ok: false, reason: "budget" }, "invalid_input", /daily AI budget/],
    [{ ok: false, reason: "blocked", detail: "Plan limit reached" }, "invalid_input", /Plan limit reached/],
    [{ ok: false, reason: "failed" }, "conflict", /Could not write/],
  ] as const)("says why there is none", async (result, code, message) => {
    const { id } = await thread(6);
    port.mockResolvedValueOnce(result);
    const refusal = summariseConversationOp.run(ctx(), { id });
    await expect(refusal).rejects.toMatchObject({ code });
    await expect(refusal).rejects.toThrow(message);
  });

  it("needs inbox:triage on that Conversation's Assistant", async () => {
    const { id, assistantId } = await thread(6);
    const allowed = async (over: Partial<OperationContext>) =>
      (await authorizeOperation({ ...ctx(), ...over }, summariseConversationOp, { id })).allowed;
    expect(await allowed({})).toBe(true);
    expect(await allowed({ capabilities: ["inbox:view"] })).toBe(false);
    // A Role on this Assistant replaces the Organization's.
    const grant = vi.spyOn(db, "getMemberAssistantGrant").mockResolvedValue({
      role: "viewer",
      scope: "all",
      override: { role: "viewer", capabilities: ["inbox:view"] } as never,
    });
    expect(await allowed({})).toBe(false);
    expect(grant).toHaveBeenCalledWith(DEMO_ORG.id, DEMO_MEMBER.userId, assistantId);
    grant.mockRestore();
  });
});
