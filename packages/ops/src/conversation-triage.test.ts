import { beforeEach, describe, expect, it } from "vitest";
import { MAX_CONVERSATION_LABELS, type Role } from "@agent-hub/core";
import { DEMO_MEMBER, DEMO_ORG, getMockDb, resetMockDb } from "@agent-hub/db";
import { listAuditLogOp } from "./audit-log";
import { listTriageOptionsOp, triageConversationsOp } from "./conversation-triage";
import { authorizeOperation, type OperationContext } from "./operation";

const db = getMockDb();
const EDITOR = "u-martina";
const COLLEAGUE = "u-andrea";
const VIEWER = "u-marianna";
const VISITOR_WORDS = "zebra-quartz-4471";

const as = (userId: string, role: Role = "editor", extra: Partial<OperationContext> = {}): OperationContext => ({
  organizationId: DEMO_ORG.id,
  userId,
  role,
  db,
  ports: {},
  ...extra,
});

const newConversation = (assistantId: string) =>
  db.createConversation({ assistantId, subjectType: "visitor", subjectId: VISITOR_WORDS, title: VISITOR_WORDS });

async function conversation() {
  const assistant = await db.createAssistant(DEMO_ORG.id, { title: "Triage" });
  return { assistantId: assistant.id, id: (await newConversation(assistant.id)).id };
}

const newLabel = (name: string) =>
  db.table("taskLabels").insert({ organizationId: DEMO_ORG.id, name, color: "blue" });

const wait = (conversationId: string, now: string) =>
  db.startConversationWait({ conversationId, helpDeskId: "desk", channelId: "channel", timeoutMinutes: 5, now });

beforeEach(() => resetMockDb());

describe("sorting Conversations", () => {
  it("changes only what the patch names, and reports each real change of assignee once", async () => {
    const { id, assistantId } = await conversation();
    const other = (await newConversation(assistantId)).id;
    const me = as(EDITOR);
    await triageConversationsOp.run(me, { ids: [other], patch: { assigneeId: COLLEAGUE } });
    const result = await triageConversationsOp.run(me, {
      ids: [id, other, id],
      patch: { assigneeId: COLLEAGUE, priority: "high" },
    });
    expect(result.conversations.map((row) => row.id).sort()).toEqual([id, other].sort());
    expect(result.assignments).toEqual([
      { conversationId: id, assistantId, fromMemberId: null, toMemberId: COLLEAGUE, actorMemberId: EDITOR, at: expect.any(String) },
    ]);
    expect((await triageConversationsOp.run(me, { ids: [id], patch: { status: "closed" } })).assignments).toEqual([]);
    expect((await db.getConversation(id))?.triage).toMatchObject({ status: "closed", priority: "high", assigneeMemberId: COLLEAGUE });
  });

  it("takes one Assistant at a time, of this Organization, and something to change", async () => {
    const [a, b] = [await conversation(), await conversation()];
    const patch = { status: "open" as const };
    await expect(triageConversationsOp.run(as(EDITOR), { ids: [a.id, b.id], patch })).rejects.toThrow("one assistant at a time");
    await expect(triageConversationsOp.run(as(EDITOR), { ids: [a.id, "missing"], patch })).rejects.toThrow("Conversation not found");
    await expect(
      triageConversationsOp.run(as(EDITOR, "editor", { organizationId: "elsewhere" }), { ids: [a.id], patch })
    ).rejects.toThrow("Conversation not found");
    expect(triageConversationsOp.input.safeParse({ ids: [a.id], patch: {} }).success).toBe(false);
    expect((await db.getConversation(a.id))?.triage?.status).toBeNull();
  });

  it("follows the Role on the Conversation's Assistant, up and down", async () => {
    const { id, assistantId } = await conversation();
    const input = { ids: [id], patch: { status: "open" as const } };
    const reader = as(VIEWER, "viewer", { capabilities: ["inbox:view"] });
    expect((await authorizeOperation(reader, triageConversationsOp, input)).allowed).toBe(false);
    await db.setAssistantAccess(assistantId, VIEWER, "editor");
    expect((await authorizeOperation(reader, triageConversationsOp, input)).allowed).toBe(true);
    expect((await listTriageOptionsOp.run(reader, { assistantIds: [assistantId] })).editableAssistantIds).toEqual([assistantId]);
    await db.setAssistantAccess(assistantId, EDITOR, "denied");
    expect((await authorizeOperation(as(EDITOR), triageConversationsOp, input)).allowed).toBe(false);
  });

  it("leaves a held or waiting Conversation out of a close and says why", async () => {
    const { id: held, assistantId } = await conversation();
    const [waiting, expired, plain] = await Promise.all([1, 2, 3].map(async () => (await newConversation(assistantId)).id));
    await db.takeOverConversation({ conversationId: held, memberId: COLLEAGUE, memberName: "Dana", now: new Date().toISOString() });
    await wait(waiting!, new Date().toISOString());
    await wait(expired!, "2026-01-01T10:00:00.000Z");
    const result = await triageConversationsOp.run(as(EDITOR), {
      ids: [held, waiting!, expired!, plain!],
      patch: { status: "closed" },
    });
    expect(result.conversations.map((row) => row.id)).toEqual([expired, plain]);
    expect(result.skipped).toEqual([
      { id: held, reason: "held", holderName: "Dana" },
      { id: waiting, reason: "waiting", holderName: null },
    ]);
  });

  it("assigns only somebody who may sort it", async () => {
    const { id, assistantId } = await conversation();
    await db.setAssistantAccess(assistantId, COLLEAGUE, "denied");
    const assign = (assigneeId: string) => triageConversationsOp.run(as(EDITOR), { ids: [id], patch: { assigneeId } });
    await expect(assign(COLLEAGUE)).rejects.toThrow("cannot open this conversation.");
    await expect(assign("stranger")).rejects.toThrow("That person cannot open this conversation.");
    const options = await listTriageOptionsOp.run(as(EDITOR), { assistantIds: [assistantId] });
    expect(options.people.map((person) => person.userId)).toContain(COLLEAGUE);
    expect(options.assignableIds).not.toContain(COLLEAGUE);
    expect(options.assignableIds).toContain(VIEWER);
  });

  it("holds a Conversation to twenty Labels of the Organization", async () => {
    const { id } = await conversation();
    const labels = await Promise.all(Array.from({ length: MAX_CONVERSATION_LABELS + 1 }, (_v, i) => newLabel(`L${i}`)));
    const all = labels.map((label) => label.id);
    const run = (patch: object) => triageConversationsOp.run(as(EDITOR), { ids: [id], patch });
    await run({ addLabelIds: all.slice(1) });
    await expect(run({ addLabelIds: [all[0]!] })).rejects.toThrow("at most 20 labels");
    await run({ addLabelIds: [all[0]!], removeLabelIds: [all[1]!] });
    expect((await db.getConversation(id))?.triage?.labelIds).toHaveLength(MAX_CONVERSATION_LABELS);
    await expect(run({ addLabelIds: ["missing"] })).rejects.toThrow("Label not found");
  });
});

it("describes the change in the audit log, never in the Visitor's words", async () => {
  const { id } = await conversation();
  const label = await newLabel("Refund");
  await triageConversationsOp.run(as(EDITOR), {
    ids: [id],
    patch: { status: "open", priority: "urgent", assigneeId: COLLEAGUE, addLabelIds: [label.id] },
  });
  const audit = JSON.stringify(await listAuditLogOp.run(as(DEMO_MEMBER.userId, "owner"), listAuditLogOp.input.parse({})));
  for (const word of ["inbox.conversations.triage", `Conversation ${id}`, "Open", "Urgent", "Refund"]) expect(audit).toContain(word);
  expect(audit).not.toContain(VISITOR_WORDS);
});
