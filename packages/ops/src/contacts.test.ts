import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { builtinRoleDefaults, type ContactSummary, type Role } from "@agent-hub/core";
import { DEMO_MEMBER, DEMO_ORG, getMockDb, resetMockDb } from "@agent-hub/db";
import { listAuditLogOp } from "./audit-log";
import {
  createContactNoteOp,
  deleteContactNoteOp,
  eraseContactOp,
  getContactOp,
  getConversationContactOp,
  listContactConversationsOp,
  listContactNotesOp,
  listContactsOp,
  mergeContactsOp,
  previewContactErasureOp,
  updateContactNoteOp,
  updateContactOp,
} from "./contacts";
import { authorizeOperation, type OperationContext } from "./operation";

const db = getMockDb();
const AUTHOR = "u-martina";
const SUBJECT = "sub-ada";
const EMAIL = "ada.rossi@quartz.example";

const as = (role: Role = "owner", extra: Partial<OperationContext> = {}): OperationContext => ({
  organizationId: DEMO_ORG.id,
  userId: DEMO_MEMBER.userId,
  role,
  db,
  ports: {},
  ...extra,
});

async function signIn(subjectId = SUBJECT, userEmail = EMAIL) {
  const assistant = await db.createAssistant(DEMO_ORG.id, { title: "Contacts" });
  const conversation = await db.createConversation({
    assistantId: assistant.id,
    subjectType: "sso",
    subjectId,
    metadata: { userEmail },
  });
  await db.appendMessage({ conversationId: conversation.id, role: "user", content: [{ type: "text", text: "Hello" }] });
  const link = await getConversationContactOp.run(as(), { conversationId: conversation.id });
  return { conversationId: conversation.id, id: link!.contactId };
}

/** What a Member limited to some Assistants reads: RLS answers, the mock does not. */
function limitTo(conversationIds: string[]) {
  const summary = db.getContactSummary.bind(db);
  vi.spyOn(db, "getContactSummary").mockImplementation(async (id) => {
    const row = await summary(id);
    return row && ({ ...row, seesEveryAssistant: false } satisfies ContactSummary);
  });
  const table = db.table.bind(db);
  vi.spyOn(db, "table").mockImplementation(((name: "contactConversations") => {
    const accessor = table(name);
    if (name !== "contactConversations") return accessor;
    return {
      ...accessor,
      list: async (...args: Parameters<typeof accessor.list>) =>
        (await accessor.list(...args)).filter((link) => conversationIds.includes(link.conversationId)),
    };
  }) as typeof db.table);
}

beforeEach(() => resetMockDb());
afterEach(() => vi.restoreAllMocks());

describe("who may do what", () => {
  it("reads with the Inbox, writes with triage, and leaves erasing to Owner and Admin", async () => {
    const { id } = await signIn();
    const allowed = async (role: Role, op: Parameters<typeof authorizeOperation>[1], input: unknown) =>
      (await authorizeOperation(as(role, { capabilities: builtinRoleDefaults(role) }), op, input)).allowed;
    const verdicts = async (role: Role) => [
      await allowed(role, listContactsOp, {}),
      await allowed(role, updateContactOp, { id, name: "Ada" }),
      await allowed(role, mergeContactsOp, { keepId: id, droppedId: "x" }),
      await allowed(role, eraseContactOp, { id }),
    ];
    expect(await verdicts("owner")).toEqual([true, true, true, true]);
    expect(await verdicts("admin")).toEqual([true, true, true, true]);
    expect((await verdicts("editor")).slice(1)).toEqual([true, false, false]);
    expect((await verdicts("viewer")).slice(2)).toEqual([false, false]);
  });

  it("refuses a Contact of another Organization", async () => {
    const { id } = await signIn();
    const elsewhere = as("owner", { organizationId: "elsewhere" });
    await expect(getContactOp.run(elsewhere, { id })).rejects.toThrow("Contact not found");
    await expect(updateContactOp.run(elsewhere, { id, name: "x" })).rejects.toThrow("Contact not found");
    await expect(eraseContactOp.run(elsewhere, { id })).rejects.toThrow("Contact not found");
    expect(await db.getContactSummary(id)).not.toBeNull();
  });

  it("refuses merge and erase to a Member who does not reach every Assistant", async () => {
    const [ada, bo] = [await signIn(), await signIn("sub-bo", "bo@quartz.example")];
    limitTo([ada.conversationId, bo.conversationId]);
    for (const attempt of [
      mergeContactsOp.run(as("admin"), { keepId: ada.id, droppedId: bo.id }),
      previewContactErasureOp.run(as("admin"), { id: ada.id }),
      eraseContactOp.run(as("admin"), { id: ada.id }),
    ]) {
      await expect(attempt).rejects.toThrow("You need access to every assistant to do this.");
    }
    expect((await getContactOp.run(as("admin"), { id: ada.id })).canErase).toBe(false);
  });
});

describe("a Contact's page", () => {
  it("lists the person's Conversations and never sends the sign-in ids", async () => {
    const first = await signIn();
    const second = await signIn();
    expect(second.id).toBe(first.id);
    const detail = await getContactOp.run(as(), { id: first.id });
    expect(detail).toMatchObject({ signedIn: true, conversationCount: 2, canEdit: true, canErase: true, facts: [] });
    expect(JSON.stringify(detail)).not.toContain(SUBJECT);
    const rows = await listContactConversationsOp.run(as(), { id: first.id });
    expect(rows.map((row) => row.id).sort()).toEqual([first.conversationId, second.conversationId].sort());
  });

  it("does not answer with the whole Inbox once the Conversations are gone", async () => {
    const { id, conversationId } = await signIn();
    await db.deleteConversation(conversationId);
    expect(await listContactConversationsOp.run(as(), { id })).toEqual([]);
  });

  it("drops the facts of Conversations the reader cannot open", async () => {
    const [seen, hidden] = [await signIn(), await signIn()];
    const subject = { organizationId: DEMO_ORG.id, subjectId: SUBJECT };
    await db.upsertMemories(subject, [
      { text: "seen", embedding: null, conversationId: seen.conversationId },
      { text: "hidden", embedding: null, conversationId: hidden.conversationId },
      { text: "orphan", embedding: null, conversationId: null },
    ]);
    const facts = async (ctx: OperationContext) =>
      (await getContactOp.run(ctx, { id: seen.id })).facts?.map((fact) => fact.text).sort() ?? null;
    expect(await facts(as())).toEqual(["hidden", "orphan", "seen"]);
    expect(await facts(as("viewer", { capabilities: ["inbox:view"] }))).toBeNull();
    limitTo([seen.conversationId]);
    expect(await facts(as())).toEqual(["seen"]);
  });
});

describe("details and notes", () => {
  it("holds twenty fields, each with a label and a value", async () => {
    const { id } = await signIn();
    const fields = (count: number) => Array.from({ length: count }, (_, index) => ({ label: `L${index}`, value: "v" }));
    const parse = (input: object) => updateContactOp.input.safeParse({ id, ...input }).success;
    expect([parse({ fields: fields(20) }), parse({ fields: fields(21) })]).toEqual([true, false]);
    expect(parse({ fields: [{ label: "x".repeat(41), value: "v" }] })).toBe(false);
    expect(parse({ fields: [{ label: "x", value: "v".repeat(501) }] })).toBe(false);
    expect(parse({ fields: [{ label: " ", value: "v" }] })).toBe(false);
    await updateContactOp.run(as(), { id, name: "", fields: fields(20) });
    expect((await getContactOp.run(as(), { id })).contact).toMatchObject({ name: null, email: EMAIL });
  });

  it("lets only the author change a note", async () => {
    const { id } = await signIn();
    const author = as("editor", { userId: AUTHOR });
    const note = await createContactNoteOp.run(author, { contactId: id, body: "mine" });
    await expect(updateContactNoteOp.run(as(), { id: note.id, body: "x" })).rejects.toThrow("Only its author can change a note.");
    await expect(deleteContactNoteOp.run(as(), { id: note.id })).rejects.toThrow("Only its author can change a note.");
    expect((await updateContactNoteOp.run(author, { id: note.id, body: "better" })).editedAt).not.toBeNull();
    expect(await listContactNotesOp.run(as(), { contactId: id })).toMatchObject([{ body: "better", mine: false, authorName: expect.any(String) }]);
    await deleteContactNoteOp.run(author, { id: note.id });
    expect(await listContactNotesOp.run(author, { contactId: id })).toEqual([]);
  });
});

describe("merge and erase", () => {
  it("refuses more than twenty fields together and counts an equal label once", async () => {
    const [keep, dropped] = [await signIn(), await signIn("sub-bo", "bo@quartz.example")];
    const label = (index: number) => ({ label: `L${index}`, value: "v" });
    await updateContactOp.run(as(), { id: keep.id, fields: Array.from({ length: 20 }, (_, index) => label(index)) });
    await updateContactOp.run(as(), { id: dropped.id, fields: [label(0), label(20)] });
    const merge = () => mergeContactsOp.run(as(), { keepId: keep.id, droppedId: dropped.id });
    await expect(merge()).rejects.toThrow("These contacts have more than 20 fields together. Remove some first.");
    await updateContactOp.run(as(), { id: dropped.id, fields: [{ label: "l0", value: "w" }] });
    await merge();
    expect((await getContactOp.run(as(), { id: keep.id })).conversationCount).toBe(2);
    await expect(getContactOp.run(as(), { id: dropped.id })).rejects.toThrow("Contact not found");
  });

  it("tells the other system first, and touches nothing under legal hold", async () => {
    const { id, conversationId } = await signIn();
    await db.updateConversationMetadata(conversationId, { pendingWebhookId: "hook-1" });
    const told: string[] = [];
    const ctx = as("owner", {
      ports: {
        unsubscribeWebhooks: async (value) => {
          expect(await db.getConversation(value)).not.toBeNull();
          told.push(value);
        },
      },
    });
    await db.setConversationLegalHold(conversationId, true);
    await expect(eraseContactOp.run(ctx, { id })).rejects.toThrow("1 conversation is under legal hold. Release it first.");
    expect(told).toEqual([]);
    await db.setConversationLegalHold(conversationId, false);
    expect(await previewContactErasureOp.run(ctx, { id })).not.toHaveProperty("webhookConversationIds");
    await eraseContactOp.run(ctx, { id });
    expect(told).toEqual([conversationId]);
    expect(await db.getConversation(conversationId)).toBeNull();
  });
});

it("leaves nothing of the person in the audit log", async () => {
  const [ada, bo] = [await signIn(), await signIn("sub-bo", "bo@quartz.example")];
  const fields = [{ label: "Faculty", value: "zebra-field" }];
  await updateContactOp.run(as(), { id: ada.id, name: "zebra-name", fields });
  const note = await createContactNoteOp.run(as(), { contactId: ada.id, body: "zebra-note" });
  await updateContactNoteOp.run(as(), { id: note.id, body: "zebra-again" });
  await deleteContactNoteOp.run(as(), { id: note.id });
  await mergeContactsOp.run(as(), { keepId: ada.id, droppedId: bo.id });
  await eraseContactOp.run(as(), { id: ada.id });
  const audit = JSON.stringify(await listAuditLogOp.run(as(), listAuditLogOp.input.parse({})));
  for (const name of ["contacts.update", "contacts.notes.create", "contacts.merge", "contacts.erase", ada.id]) {
    expect(audit).toContain(name);
  }
  for (const secret of ["zebra", "quartz.example", "Faculty", SUBJECT]) expect(audit).not.toContain(secret);
});
