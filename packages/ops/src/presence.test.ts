import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PRESENCE_LEASE_MS, PRESENCE_WRITING_MS } from "@agent-hub/core";
import { DEMO_MEMBER, DEMO_ORG, getMockDb, resetMockDb } from "@agent-hub/db";
import { listAuditLogOp } from "./audit-log";
import { getConversationOp, getInboxConversationReviewOp } from "./inbox";
import { readConversationLiveOp } from "./operators";
import type { OperationContext } from "./operation";
import { touchPresenceOp } from "./presence";

const db = getMockDb();
const ADA = "u-martina";
const BO = "u-andrea";

const as = (userId: string, extra: Partial<OperationContext> = {}): OperationContext => ({
  organizationId: DEMO_ORG.id,
  userId,
  role: "editor",
  db,
  ports: {},
  ...extra,
});
let id: string;
const beat = (userId: string, extra: { writing?: "reply" | "note"; leave?: boolean } = {}) =>
  touchPresenceOp.run(as(userId), { kind: "conversation", id, ...extra });

beforeEach(async () => {
  resetMockDb();
  const assistant = await db.createAssistant(DEMO_ORG.id, { title: "Presence" });
  id = (await db.createConversation({ assistantId: assistant.id, subjectType: "visitor", subjectId: "v" })).id;
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("presence.touch", () => {
  it("answers the others by name, never the caller, and forgets who left", async () => {
    expect(await beat(ADA)).toEqual([]);
    const seen = await beat(BO);
    expect(seen).toEqual([{ userId: ADA, name: expect.any(String), writing: null }]);
    expect(Object.keys(seen[0]!)).toEqual(["userId", "name", "writing"]);
    expect(await beat(ADA, { leave: true })).toEqual([]);
    expect(await beat(BO)).toEqual([]);
  });

  it("ends writing before it ends presence", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await beat(ADA, { writing: "note" });
    // A second tab that only looks does not clear it.
    await beat(ADA);
    expect((await beat(BO))[0]?.writing).toBe("note");
    vi.setSystemTime(Date.now() + PRESENCE_WRITING_MS + 1);
    expect((await beat(BO))[0]?.writing).toBeNull();
    vi.setSystemTime(Date.now() + PRESENCE_LEASE_MS);
    expect(await beat(BO)).toEqual([]);
  });

  it("neither shows nor answers a person who hides", async () => {
    await beat(DEMO_MEMBER.userId);
    expect(await beat(ADA)).toHaveLength(1);
    await db.updateProfile({ presenceVisible: false });
    expect(await beat(ADA)).toEqual([]);
    expect(await beat(DEMO_MEMBER.userId)).toEqual([]);
    expect(await beat(ADA)).toEqual([]);
  });

  it("refuses a Teammate, a caller with no Member and a Conversation it cannot open", async () => {
    const input = { kind: "conversation" as const, id };
    await expect(
      touchPresenceOp.run(as(ADA, { teammate: { id: "t1", name: "Iris" } as unknown as OperationContext["teammate"] }), input)
    ).rejects.toMatchObject({ code: "invalid_input" });
    await expect(touchPresenceOp.run(as(""), input)).rejects.toMatchObject({ code: "invalid_input" });
    await expect(touchPresenceOp.run(as(ADA), { ...input, id: "nope" })).rejects.toMatchObject({ code: "not_found" });
  });

  it("reads no Members while alone and never writes to the audit log", async () => {
    const audit = async () => (await listAuditLogOp.run(as(DEMO_MEMBER.userId, { role: "owner" }), {})).entries.length;
    const before = await audit();
    const listMembers = vi.spyOn(db, "listMembers");
    await beat(ADA, { writing: "reply" });
    expect(listMembers).not.toHaveBeenCalled();
    await beat(BO);
    expect(listMembers).toHaveBeenCalledTimes(1);
    await beat(ADA, { leave: true });
    expect(await audit()).toBe(before);
  });

  it("stays out of every other read of the Conversation", async () => {
    await beat(ADA, { writing: "reply" });
    const reads = await Promise.all([
      getConversationOp.run(as(BO), { id }),
      getInboxConversationReviewOp.run(as(BO), { conversationId: id }),
      readConversationLiveOp.run(as(BO), { id, after: new Date(0).toISOString() }),
    ]);
    expect(JSON.stringify(reads)).not.toMatch(/presence|"writing"|u-martina/i);
  });
});
