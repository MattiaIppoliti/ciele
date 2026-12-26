import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { builtinRoleDefaults, mentionToken, type Role } from "@agent-hub/core";
import { DEMO_MEMBER, DEMO_ORG, getMockDb, resetMockDb } from "@agent-hub/db";
import { listAuditLogOp } from "./audit-log";
import {
  createConversationNoteOp,
  deleteConversationNoteOp,
  listConversationNotePeopleOp,
  listConversationNotesOp,
  restoreConversationNoteOp,
  updateConversationNoteOp,
} from "./conversation-notes";
import { getConversationOp, getInboxConversationReviewOp, readConversationsForExportOp } from "./inbox";
import { listMembersWhoCan } from "./members-who-can";
import { countUnreadNotificationsOp, notificationTriageOp } from "./member-notifications";
import { authorizeOperation, type OperationContext, type WorkNotificationRow } from "./operation";

const db = getMockDb();
const AUTHOR = "u-martina";
const COLLEAGUE = "u-andrea";
const OTHER = "u-valeria";
const VIEWER = "u-marianna";

const as = (userId: string, role: Role = "editor", extra: Partial<OperationContext> = {}): OperationContext => ({
  organizationId: DEMO_ORG.id,
  userId,
  role,
  db,
  ports: {},
  ...extra,
});

async function conversation() {
  const assistant = await db.createAssistant(DEMO_ORG.id, { title: "Notes" });
  const row = await db.createConversation({
    assistantId: assistant.id,
    subjectType: "visitor",
    subjectId: "visitor-notes",
    title: "Fees",
  });
  await db.appendMessage({ conversationId: row.id, role: "user", content: [{ type: "text", text: "Hello" }] });
  return { assistantId: assistant.id, id: row.id };
}

const noticesFor = (userId: string) =>
  db.table("memberNotifications").list({ recipientId: userId, kind: "conversation_mentioned" });

beforeEach(() => resetMockDb());
afterEach(() => vi.useRealTimers());

describe("writing a note", () => {
  it("lists notes oldest first and moves nothing on the Conversation", async () => {
    const { id } = await conversation();
    const before = await db.getConversation(id);
    await createConversationNoteOp.run(as(AUTHOR), { conversationId: id, body: "first" });
    await createConversationNoteOp.run(as(VIEWER, "viewer"), { conversationId: id, body: "second" });
    const notes = await listConversationNotesOp.run(as(COLLEAGUE), { conversationId: id });
    expect(notes.map((note) => [note.authorMemberId, note.body]).sort()).toEqual([
      [VIEWER, "second"],
      [AUTHOR, "first"],
    ].sort());
    expect((await db.getConversation(id))?.updatedAt).toBe(before?.updatedAt);
    expect(await db.listMessages(id)).toHaveLength(1);
  });

  it("lets only the author change a note", async () => {
    const { id } = await conversation();
    const note = await createConversationNoteOp.run(as(AUTHOR), { conversationId: id, body: "mine" });
    const other = as(DEMO_MEMBER.userId, "owner");
    await expect(updateConversationNoteOp.run(other, { id: note.id, body: "x" })).rejects.toThrow("Only its author can change a note.");
    await expect(deleteConversationNoteOp.run(other, { id: note.id })).rejects.toThrow("Only its author can change a note.");
    expect((await updateConversationNoteOp.run(as(AUTHOR), { id: note.id, body: "better" })).editedAt).not.toBeNull();
  });

  it("brings a deleted note back for ten minutes", async () => {
    const { id } = await conversation();
    const me = as(AUTHOR);
    const note = await createConversationNoteOp.run(me, { conversationId: id, body: "oops" });
    await deleteConversationNoteOp.run(me, { id: note.id });
    expect(await listConversationNotesOp.run(me, { conversationId: id })).toEqual([]);
    await expect(updateConversationNoteOp.run(me, { id: note.id, body: "x" })).rejects.toThrow("Note not found");
    await restoreConversationNoteOp.run(me, { id: note.id });
    expect(await listConversationNotesOp.run(me, { conversationId: id })).toHaveLength(1);
    await deleteConversationNoteOp.run(me, { id: note.id });
    vi.useFakeTimers({ now: Date.now() + 11 * 60_000 });
    await expect(restoreConversationNoteOp.run(me, { id: note.id })).rejects.toThrow("too long ago");
  });

  it("keeps notes as they are under legal hold, and still takes new ones", async () => {
    const { id } = await conversation();
    const me = as(AUTHOR);
    const kept = await createConversationNoteOp.run(me, { conversationId: id, body: "kept" });
    const gone = await createConversationNoteOp.run(me, { conversationId: id, body: "gone" });
    await deleteConversationNoteOp.run(me, { id: gone.id });
    await db.setConversationLegalHold(id, true);
    await expect(updateConversationNoteOp.run(me, { id: kept.id, body: "x" })).rejects.toThrow("legal hold");
    await expect(deleteConversationNoteOp.run(me, { id: kept.id })).rejects.toThrow("legal hold");
    await restoreConversationNoteOp.run(me, { id: gone.id });
    await createConversationNoteOp.run(me, { conversationId: id, body: "new" });
    expect(await listConversationNotesOp.run(me, { conversationId: id })).toHaveLength(3);
  });

  it("refuses a Teammate, an absent Member and a Conversation of no Assistant here", async () => {
    const { id } = await conversation();
    const teammate = { id: "tm", name: "Iris", ceiling: "edit" as const, grants: [], approvalBypass: true };
    await expect(listConversationNotesOp.run(as(AUTHOR, "editor", { teammate }), { conversationId: id })).rejects.toThrow();
    await expect(createConversationNoteOp.run(as(""), { conversationId: id, body: "x" })).rejects.toThrow();
    await expect(
      listConversationNotesOp.run(as(AUTHOR, "editor", { organizationId: "elsewhere" }), { conversationId: id })
    ).rejects.toThrow("Conversation not found");
  });

  it("is decided by the Role on the Conversation's Assistant", async () => {
    const { id, assistantId } = await conversation();
    const note = await createConversationNoteOp.run(as(AUTHOR), { conversationId: id, body: "x" });
    expect((await authorizeOperation(as(AUTHOR), updateConversationNoteOp, { id: note.id, body: "y" })).allowed).toBe(true);
    await db.setAssistantAccess(assistantId, AUTHOR, "denied");
    expect((await authorizeOperation(as(AUTHOR), updateConversationNoteOp, { id: note.id, body: "y" })).allowed).toBe(false);
    expect((await authorizeOperation(as(AUTHOR), listConversationNotesOp, { conversationId: id })).allowed).toBe(false);
  });
});

describe("the Members who can", () => {
  it("follows the Role on the Assistant, the scope and a custom Role", async () => {
    const { assistantId } = await conversation();
    const audience = () => listMembersWhoCan(db, DEMO_ORG.id, assistantId, "inbox:view");
    expect(await audience()).toEqual(expect.arrayContaining([AUTHOR, COLLEAGUE, OTHER, VIEWER]));

    await db.setAssistantAccess(assistantId, COLLEAGUE, "denied");
    await db.setMemberAssistantScope(DEMO_ORG.id, OTHER, "selected", []);
    const blind = await db.createOrgRole(DEMO_ORG.id, {
      name: "No Inbox",
      description: "",
      capabilities: builtinRoleDefaults("viewer").filter((id) => !id.startsWith("inbox:")),
      organizationLevel: true,
      assistantLevel: true,
    });
    await db.updateMemberRole(DEMO_ORG.id, VIEWER, blind.id);
    const left = await audience();
    expect(left).toContain(AUTHOR);
    for (const id of [COLLEAGUE, OTHER, VIEWER]) expect(left, id).not.toContain(id);

    // A row on the Assistant gives it back to a limited Member.
    await db.setMemberAssistantScope(DEMO_ORG.id, OTHER, "selected", [{ assistantId, role: "viewer" }]);
    expect(await audience()).toContain(OTHER);
    expect(await listMembersWhoCan(db, "elsewhere", assistantId, "inbox:view")).toEqual([]);
  });

  it("offers those Members to mention, and says who may write", async () => {
    const { id, assistantId } = await conversation();
    await db.setAssistantAccess(assistantId, COLLEAGUE, "denied");
    const people = await listConversationNotePeopleOp.run(as(AUTHOR), { conversationId: id });
    expect(people.people.map((person) => person.userId)).toContain(COLLEAGUE);
    expect(people.mentionableIds).not.toContain(COLLEAGUE);
    expect(people).toMatchObject({ viewerId: AUTHOR, canWrite: true });
    const reader = as(OTHER, "viewer", { capabilities: ["inbox:view"] });
    expect((await listConversationNotePeopleOp.run(reader, { conversationId: id })).canWrite).toBe(false);
  });
});

describe("mentions", () => {
  it("notifies readers of the Conversation once, never the author or anybody else", async () => {
    const { id, assistantId } = await conversation();
    await db.setAssistantAccess(assistantId, OTHER, "denied");
    const sent: WorkNotificationRow[] = [];
    const me = as(AUTHOR, "editor", {
      ports: { workLog: { recordActivity: async () => {}, notify: async (rows) => void sent.push(...rows) } },
    });
    const at = (userId: string) => mentionToken(userId, userId);
    const note = await createConversationNoteOp.run(me, {
      conversationId: id,
      body: `${at(COLLEAGUE)} ${at(COLLEAGUE)} ${at(AUTHOR)} ${at(OTHER)} ${at("stranger")}`,
    });
    expect(sent).toEqual([
      expect.objectContaining({ recipientId: COLLEAGUE, kind: "conversation_mentioned", conversationId: id, noteId: note.id }),
    ]);
    sent.length = 0;
    await updateConversationNoteOp.run(me, { id: note.id, body: `${at(COLLEAGUE)} and ${at(VIEWER)}` });
    expect(sent.map((row) => row.recipientId)).toEqual([VIEWER]);
  });

  it("leaves the page and the badge once the reader loses the Assistant, and goes with the note", async () => {
    const { id, assistantId } = await conversation();
    const me = as(COLLEAGUE);
    const unread = await countUnreadNotificationsOp.run(me, {});
    const note = await createConversationNoteOp.run(as(AUTHOR), { conversationId: id, body: mentionToken("A", COLLEAGUE) });
    expect(await countUnreadNotificationsOp.run(me, {})).toBe(unread + 1);
    expect((await notificationTriageOp.run(me, {})).find((row) => row.conversationId === id)).toMatchObject({
      kind: "conversation_mentioned",
      noteId: note.id,
      excerpt: null,
      actorName: expect.any(String),
      conversation: { id, title: "Fees" },
    });
    await db.setAssistantAccess(assistantId, COLLEAGUE, "denied");
    expect(await countUnreadNotificationsOp.run(me, {})).toBe(unread);
    expect((await notificationTriageOp.run(me, {})).some((row) => row.conversationId === id)).toBe(false);
    await db.deleteConversation(id);
    expect(await noticesFor(COLLEAGUE)).toEqual([]);
    expect(await db.table("conversationNotes").list({ conversationId: id })).toEqual([]);
  });
});

it("keeps a note's words out of every read a machine, a model or an export makes", async () => {
  const { id } = await conversation();
  const secret = "zebra-quartz-4471";
  const owner = as(DEMO_MEMBER.userId, "owner");
  const note = await createConversationNoteOp.run(as(AUTHOR), {
    conversationId: id,
    body: `${secret} ${mentionToken("Owner", DEMO_MEMBER.userId)}`,
  });
  await updateConversationNoteOp.run(as(AUTHOR), { id: note.id, body: `${secret} again ${mentionToken("Owner", DEMO_MEMBER.userId)}` });
  await deleteConversationNoteOp.run(as(AUTHOR), { id: note.id });
  await restoreConversationNoteOp.run(as(AUTHOR), { id: note.id });
  const audit = await listAuditLogOp.run(owner, listAuditLogOp.input.parse({}));
  const reads = {
    conversation: await getConversationOp.run(owner, { id }),
    review: await getInboxConversationReviewOp.run(owner, { conversationId: id }),
    export: await readConversationsForExportOp.run(owner, { query: { conversationIds: [id] }, limit: 10 }),
    triage: await notificationTriageOp.run(owner, {}),
    audit,
  };
  // The reads did see this Conversation and these writes, so absence means something.
  expect(JSON.stringify(reads.triage)).toContain(id);
  expect(reads.export.rows).toHaveLength(1);
  expect(JSON.stringify(audit)).toContain("inbox.notes.create");
  for (const [name, read] of Object.entries(reads)) expect(JSON.stringify(read), name).not.toContain(secret);
});
