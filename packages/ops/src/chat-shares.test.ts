import { describe, expect, it, vi } from "vitest";
import { DEMO_MEMBER, DEMO_ORG, createOrgPinnedDb, getMockDb } from "@agent-hub/db";
import { createChatShareOp, deleteChatShareOp, listChatSharesOp, openSharedChatOp, refreshChatShareOp } from "./chat-shares";
import type { OperationContext } from "./operation";
import { createTeammateOp, deleteTeammateOp, updateTeammateOp } from "./teammates";

const ctx = (over: Partial<OperationContext> = {}): OperationContext => ({
  db: getMockDb(), organizationId: DEMO_ORG.id, userId: DEMO_MEMBER.userId, role: "editor", ...over,
});
const colleague = () => ctx({ userId: "u-martina", role: "viewer" });

async function chat(title = "Salary question") {
  const owner = ctx();
  const teammate = await createTeammateOp.run(owner, { name: "Sharer", visibility: "org" });
  const conversation = await owner.db.createConversation({ teammateId: teammate.id, subjectType: "member", subjectId: owner.userId, title });
  await owner.db.appendMessage({ conversationId: conversation.id, role: "user", content: [{ type: "text", text: "Hi" }] });
  return { owner, teammate, input: { id: teammate.id, conversationId: conversation.id } };
}

describe("sharing a chat", () => {
  it("gives a colleague the words up to the moment it was shared", async () => {
    const { owner, teammate, input } = await chat();
    const share = await createChatShareOp.run(owner, input);
    expect((await createChatShareOp.run(owner, input)).id).toBe(share.id);
    const open = () => openSharedChatOp.run(colleague(), { shareId: share.id });
    const read = await open();
    expect(read).toMatchObject({ own: false, teammate: { id: teammate.id, name: "Sharer", retired: false }, messages: [{ role: "user" }] });
    expect(read.ownerName).toBeTruthy();
    expect(read).not.toHaveProperty("organizationId");

    await new Promise((resolve) => setTimeout(resolve, 5));
    await owner.db.appendMessage({ conversationId: input.conversationId, role: "user", content: [{ type: "text", text: "Later" }] });
    expect((await open()).messages).toHaveLength(1);
    await refreshChatShareOp.run(owner, input);
    expect((await open()).messages).toHaveLength(2);

    await deleteChatShareOp.run(owner, input);
    await deleteChatShareOp.run(owner, input);
    await expect(open()).rejects.toMatchObject({ code: "not_found" });
    expect((await createChatShareOp.run(owner, input)).id).not.toBe(share.id);
  });

  it("lists a Member's own links only", async () => {
    const { owner, input } = await chat();
    const share = await createChatShareOp.run(owner, input);
    expect((await listChatSharesOp.run(owner, {})).map((row) => row.id)).toContain(share.id);
    expect(await listChatSharesOp.run(colleague(), {})).toEqual([]);
  });

  it("refuses everybody but the person the chat belongs to", async () => {
    const { input } = await chat();
    await expect(createChatShareOp.run(ctx({ userId: "u-martina", role: "owner" }), input)).rejects.toMatchObject({ code: "not_found" });
    await expect(createChatShareOp.run(ctx({ organizationId: "other" }), input)).rejects.toMatchObject({ code: "not_found" });
    const teammate = { id: "t", name: "T", ceiling: "edit", grants: [], approvalBypass: true } as const;
    for (const actor of [ctx({ userId: "" }), ctx({ apiKeyId: "key" }), ctx({ agentAuthor: "Ciele AI" }), ctx({ teammate })]) {
      await expect(createChatShareOp.run(actor, input)).rejects.toThrow("Only a person");
      await expect(deleteChatShareOp.run(actor, input)).rejects.toThrow("Only a person");
      await expect(openSharedChatOp.run(actor, { shareId: "x" })).rejects.toThrow("Only a person");
    }
    const pinned = ctx({ db: createOrgPinnedDb(getMockDb(), DEMO_ORG.id) });
    await expect(listChatSharesOp.run(pinned, {})).rejects.toThrow();
  });

  it("answers the same for another Organization's link and one that never existed", async () => {
    const { owner, input } = await chat();
    const share = await createChatShareOp.run(owner, input);
    for (const [actor, shareId] of [[ctx({ organizationId: "other" }), share.id], [colleague(), "nope"]] as const) {
      await expect(openSharedChatOp.run(actor, { shareId })).rejects.toMatchObject({ code: "not_found", message: "Shared chat not found" });
    }
  });

  it("follows the Teammate: private closes the link, retired keeps it", async () => {
    const { owner, teammate, input } = await chat();
    const share = await createChatShareOp.run(owner, input);
    await updateTeammateOp.run(owner, { id: teammate.id, patch: { visibility: "private" } });
    await expect(openSharedChatOp.run(colleague(), { shareId: share.id })).rejects.toMatchObject({ code: "not_found" });
    await expect(refreshChatShareOp.run(owner, input)).rejects.toThrow("private");
    await updateTeammateOp.run(owner, { id: teammate.id, patch: { visibility: "org" } });
    await deleteTeammateOp.run(ctx({ role: "owner" }), { id: teammate.id });
    expect((await openSharedChatOp.run(colleague(), { shareId: share.id })).teammate.retired).toBe(true);
  });

  it("refuses an empty chat and the Flows Agent's", async () => {
    const owner = ctx();
    const { teammate } = await chat();
    const empty = await owner.db.createConversation({ teammateId: teammate.id, subjectType: "member", subjectId: owner.userId });
    await expect(createChatShareOp.run(owner, { id: teammate.id, conversationId: empty.id })).rejects.toThrow("no messages");
    const agent = await owner.db.table("teammates").insert({ organizationId: DEMO_ORG.id, name: "Flows", ownerId: owner.userId, systemKind: "flows_agent" });
    const canvas = await owner.db.createConversation({ teammateId: agent.id, subjectType: "member", subjectId: owner.userId });
    await expect(createChatShareOp.run(owner, { id: agent.id, conversationId: canvas.id })).rejects.toThrow("cannot be shared");
  });

  it("tells the audit log which Teammate, never what the chat was about", async () => {
    const { owner, input } = await chat("Salary question");
    const record = vi.spyOn(owner.db, "recordAuditEntry");
    try {
      await createChatShareOp.run(owner, input);
      await refreshChatShareOp.run(owner, input);
      await deleteChatShareOp.run(owner, input);
      expect(record.mock.calls.map(([entry]) => [entry.operation, entry.targetLabel])).toEqual([
        ["chats.shares.create", "Sharer"],
        ["chats.shares.refresh", "Sharer"],
        ["chats.shares.delete", "Sharer"],
      ]);
      expect(JSON.stringify(record.mock.calls)).not.toContain("Salary");
    } finally {
      record.mockRestore();
    }
  });
});
