import { z } from "zod";
import type {
  Contact,
  ContactErasurePreview,
  ContactNote,
  ContactsPage,
  ContactSummary,
  InboxConversation,
} from "@agent-hub/core";
import { CONTACT_FIELD_CAP } from "@agent-hub/core";
import type { MutatedEntity } from "./entities";
import { readInboxWindow, requireConversation } from "./inbox";
import { OperationError, contextAllows, defineOperation, type OperationContext } from "./operation";
import { workPerson } from "./work-access";

const PERSONAL_DATA = { withheld: "Personal data about Visitors: no model reads it, merges people or erases one." };

/**
 * Contacts: the people behind Visitor Conversations. The database makes and
 * links them (20261228160000_contacts.sql); these read, annotate, merge and
 * erase. Console only: no machine route, no Teammate and no Ciele AI, because
 * the rule that a limited Member sees a person only through the Assistants
 * they may open lives in RLS, which an API key does not pass.
 *
 * Nothing here gives a name, an email, a field or a note to the audit log: an
 * erased person would live on in it. The entity's id is the whole record.
 */

/** The most Conversations a Contact's page lists. */
export const CONTACT_CONVERSATION_LIMIT = 500;

const contactId = z.string().min(1).max(64);
const noteBody = z.string().trim().min(1).max(10_000);
const fieldsSchema = z
  .array(z.object({ label: z.string().trim().min(1).max(40), value: z.string().trim().min(1).max(500) }))
  .max(CONTACT_FIELD_CAP);

const contactEntity = (id: string): MutatedEntity[] => [{ kind: "contact", id }];

async function requireContact(ctx: OperationContext, id: string): Promise<ContactSummary> {
  const summary = await ctx.db.getContactSummary(id);
  if (!summary || summary.contact.organizationId !== ctx.organizationId) {
    throw new OperationError("not_found", "Contact not found");
  }
  return summary;
}

/** Merge and erase reach Conversations the caller could not otherwise see. */
async function requireWholeContact(ctx: OperationContext, id: string): Promise<ContactSummary> {
  const summary = await requireContact(ctx, id);
  if (!summary.seesEveryAssistant) {
    throw new OperationError("invalid_input", "You need access to every assistant to do this.");
  }
  return summary;
}

export const listContactsOp = defineOperation({
  name: "contacts.list",
  capability: "inbox:view",
  effect: "read",
  agents: PERSONAL_DATA,
  input: z.object({
    search: z.string().max(200).optional(),
    cursor: z.string().max(400).nullable().optional(),
    limit: z.number().int().min(1).max(100).optional(),
  }),
  entities: () => [],
  run: (ctx, query): Promise<ContactsPage> => ctx.db.getContactsPage(ctx.organizationId, query),
});

export interface ContactFact {
  id: string;
  text: string;
  createdAt: string;
}

export interface ContactDetail extends Omit<ContactSummary, "subjects"> {
  signedIn: boolean;
  /** Null when nothing is remembered by design, or the reader may not see it. */
  facts: ContactFact[] | null;
  canEdit: boolean;
  /** Merge and erase. */
  canErase: boolean;
}

export const getContactOp = defineOperation({
  name: "contacts.get",
  capability: "inbox:view",
  effect: "read",
  agents: PERSONAL_DATA,
  input: z.object({ id: contactId }),
  entities: () => [],
  run: async (ctx, { id }): Promise<ContactDetail> => {
    const { subjects, ...summary } = await requireContact(ctx, id);
    let facts: ContactFact[] | null = null;
    if (subjects.length > 0 && contextAllows(ctx, "memories:view")) {
      const [memories, links] = await Promise.all([
        Promise.all(subjects.map((subjectId) => ctx.db.listMemories({ organizationId: ctx.organizationId, subjectId }))),
        summary.seesEveryAssistant ? [] : contactLinks(ctx, id),
      ]);
      // The table's own policy asks which Assistants the Member may open; the
      // Inbox asks for more (`inbox:view`), so its links decide here.
      const visible = new Set(links.map((link) => link.conversationId));
      facts = memories
        .flat()
        .filter((memory) => summary.seesEveryAssistant || (memory.conversationId && visible.has(memory.conversationId)))
        .map((memory) => ({ id: memory.id, text: memory.text, createdAt: memory.createdAt }));
    }
    return {
      ...summary,
      signedIn: subjects.length > 0,
      facts,
      canEdit: contextAllows(ctx, "inbox:triage"),
      canErase: summary.seesEveryAssistant && contextAllows(ctx, "contacts:erase"),
    };
  },
});

const contactLinks = (ctx: OperationContext, id: string) =>
  ctx.db
    .table("contactConversations")
    .list({ contactId: id }, { orderBy: "lastSeenAt", ascending: false, limit: CONTACT_CONVERSATION_LIMIT });

export const listContactConversationsOp = defineOperation({
  name: "contacts.conversations",
  capability: "inbox:view",
  effect: "read",
  agents: PERSONAL_DATA,
  input: z.object({ id: contactId }),
  entities: () => [],
  run: async (ctx, { id }): Promise<InboxConversation[]> => {
    await requireContact(ctx, id);
    const conversationIds = (await contactLinks(ctx, id)).map((link) => link.conversationId);
    // An empty list means "every Conversation" to the Inbox read.
    if (conversationIds.length === 0) return [];
    return (await readInboxWindow({ ctx, query: { conversationIds }, limit: CONTACT_CONVERSATION_LIMIT })).conversations;
  },
});

/** Which Contact a Conversation belongs to, for the Inbox's link. */
export const getConversationContactOp = defineOperation({
  name: "contacts.forConversation",
  capability: "inbox:view",
  assistant: async (ctx, input) => (await ctx.db.getConversation(input.conversationId))?.assistantId ?? null,
  effect: "read",
  agents: PERSONAL_DATA,
  input: z.object({ conversationId: z.string().min(1) }),
  entities: () => [],
  run: async (ctx, { conversationId }): Promise<{ contactId: string } | null> => {
    await requireConversation(ctx, conversationId);
    const [link] = await ctx.db
      .table("contactConversations")
      .list({ conversationId }, { orderBy: "firstSeenAt", limit: 1 });
    return link ? { contactId: link.contactId } : null;
  },
});

export const updateContactOp = defineOperation({
  name: "contacts.update",
  capability: "inbox:triage",
  effect: "write",
  agents: PERSONAL_DATA,
  input: z.object({ id: contactId, name: z.string().trim().max(200).optional(), fields: fieldsSchema.optional() }),
  entities: ({ id }) => contactEntity(id),
  run: async (ctx, { id, name, fields }): Promise<Contact> => {
    await requireContact(ctx, id);
    return ctx.db.table("contacts").update(id, {
      ...(name !== undefined ? { name: name || null } : {}),
      ...(fields ? { fields } : {}),
    });
  },
});

export interface ContactNoteView extends ContactNote {
  authorName: string | null;
  /** Written by the reader, who alone may edit or delete it. */
  mine: boolean;
}

export const listContactNotesOp = defineOperation({
  name: "contacts.notes.list",
  capability: "inbox:view",
  effect: "read",
  agents: PERSONAL_DATA,
  input: z.object({ contactId }),
  entities: () => [],
  run: async (ctx, input): Promise<ContactNoteView[]> => {
    await requireContact(ctx, input.contactId);
    const [notes, members] = await Promise.all([
      ctx.db.table("contactNotes").list({ contactId: input.contactId }),
      ctx.db.listMembers(ctx.organizationId),
    ]);
    const names = new Map(members.map((member) => [member.userId, workPerson(member).name]));
    return notes.map((note) => ({
      ...note,
      authorName: note.authorMemberId ? names.get(note.authorMemberId) ?? null : null,
      mine: note.authorMemberId === ctx.userId,
    }));
  },
});

export const createContactNoteOp = defineOperation({
  name: "contacts.notes.create",
  capability: "inbox:triage",
  effect: "write",
  agents: PERSONAL_DATA,
  input: z.object({ contactId, body: noteBody }),
  entities: (input) => contactEntity(input.contactId),
  run: async (ctx, input): Promise<ContactNote> => {
    await requireContact(ctx, input.contactId);
    return ctx.db.table("contactNotes").insert({
      organizationId: ctx.organizationId,
      contactId: input.contactId,
      authorMemberId: ctx.userId,
      body: input.body,
    });
  },
});

async function requireOwnNote(ctx: OperationContext, id: string): Promise<ContactNote> {
  const note = await ctx.db.table("contactNotes").get(id);
  if (!note || note.organizationId !== ctx.organizationId) throw new OperationError("not_found", "Note not found");
  await requireContact(ctx, note.contactId);
  if (note.authorMemberId !== ctx.userId) {
    throw new OperationError("invalid_input", "Only its author can change a note.");
  }
  return note;
}

export const updateContactNoteOp = defineOperation({
  name: "contacts.notes.update",
  capability: "inbox:triage",
  effect: "write",
  agents: PERSONAL_DATA,
  input: z.object({ id: contactId, body: noteBody }),
  entities: (_input, note: ContactNote) => contactEntity(note.contactId),
  run: async (ctx, { id, body }): Promise<ContactNote> => {
    const note = await requireOwnNote(ctx, id);
    if (note.body === body) return note;
    return ctx.db.table("contactNotes").update(id, { body, editedAt: new Date().toISOString() });
  },
});

export const deleteContactNoteOp = defineOperation({
  name: "contacts.notes.delete",
  capability: "inbox:triage",
  effect: "consequential",
  agents: PERSONAL_DATA,
  input: z.object({ id: contactId }),
  entities: (_input, note: ContactNote) => contactEntity(note.contactId),
  run: async (ctx, { id }): Promise<ContactNote> => {
    const note = await requireOwnNote(ctx, id);
    await ctx.db.table("contactNotes").delete(id);
    return note;
  },
});

export const mergeContactsOp = defineOperation({
  name: "contacts.merge",
  capability: "contacts:erase",
  effect: "consequential",
  agents: PERSONAL_DATA,
  input: z.object({ keepId: contactId, droppedId: contactId }),
  entities: ({ keepId, droppedId }) => [...contactEntity(keepId), ...contactEntity(droppedId)],
  run: async (ctx, { keepId, droppedId }): Promise<{ id: string }> => {
    if (keepId === droppedId) throw new OperationError("invalid_input", "Choose another contact.");
    const [keep, dropped] = await Promise.all([requireWholeContact(ctx, keepId), requireWholeContact(ctx, droppedId)]);
    const label = (field: { label: string }) => field.label.trim().toLowerCase();
    const kept = new Set(keep.contact.fields.map(label));
    const added = dropped.contact.fields.filter((field) => !kept.has(label(field))).length;
    if (keep.contact.fields.length + added > CONTACT_FIELD_CAP) {
      throw new OperationError("invalid_input", "These contacts have more than 20 fields together. Remove some first.");
    }
    await ctx.db.mergeContacts(keepId, droppedId);
    return { id: keepId };
  },
});

async function requireErasure(ctx: OperationContext, id: string): Promise<ContactErasurePreview> {
  await requireWholeContact(ctx, id);
  const preview = await ctx.db.previewContactErasure(id);
  if (!preview) throw new OperationError("not_found", "Contact not found");
  return preview;
}

export const previewContactErasureOp = defineOperation({
  name: "contacts.erasePreview",
  capability: "contacts:erase",
  effect: "read",
  agents: PERSONAL_DATA,
  input: z.object({ id: contactId }),
  entities: () => [],
  run: async (ctx, { id }): Promise<Omit<ContactErasurePreview, "webhookConversationIds">> => {
    const { webhookConversationIds: _internal, ...preview } = await requireErasure(ctx, id);
    return preview;
  },
});

export const eraseContactOp = defineOperation({
  name: "contacts.erase",
  capability: "contacts:erase",
  effect: "consequential",
  agents: PERSONAL_DATA,
  input: z.object({ id: contactId }),
  entities: ({ id }) => [...contactEntity(id), { kind: "inbox" }],
  run: async (ctx, { id }): Promise<void> => {
    const preview = await requireErasure(ctx, id);
    if (preview.held > 0) {
      throw new OperationError(
        "invalid_input",
        preview.held === 1
          ? "1 conversation is under legal hold. Release it first."
          : `${preview.held} conversations are under legal hold. Release them first.`
      );
    }
    // The subscriptions cascade with the Conversations, so the other system is
    // told first, as when one Conversation is deleted.
    for (const conversationId of preview.webhookConversationIds) {
      await ctx.ports?.unsubscribeWebhooks?.(conversationId);
    }
    await ctx.db.eraseContact(id);
  },
});
