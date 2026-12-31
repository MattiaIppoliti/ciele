import { z } from "zod";
import type { Conversation, ConversationNote } from "@agent-hub/core";
import { parseMentionTokens } from "@agent-hub/core";
import {
  OperationError,
  authorizeOperation,
  defineOperation,
  type OperationContext,
  type WorkNotificationRow,
} from "./operation";
import { requireConversation } from "./inbox";
import { membersWhoCan } from "./members-who-can";
import { workPerson, type WorkPerson } from "./work-access";

const BETWEEN_MEMBERS = { withheld: "Internal Notes are between Members: no model reads or writes one." };

/**
 * Internal Notes on a Conversation: what Members write to each other in the
 * Inbox, with Task comment mentions. Console only. No machine route, no
 * Teammate and no Ciele AI reads or writes one, and no other Inbox read carries
 * them, because those reach the Visitor, a model or an export.
 *
 * Nothing here passes a note's words to the audit log or to a notification:
 * both are read by surfaces that must not see them.
 */

const body = z.string().trim().min(1).max(10_000);
const noteId = z.string().min(1).max(64);
const conversationId = z.string().min(1);

/** How long a deleted note can be brought back with Undo. */
export const NOTE_RESTORE_WINDOW_MS = 10 * 60 * 1000;

/** None: no list shows a note, and its card reads for itself. */
const entities = () => [];

async function conversationAssistant(ctx: OperationContext, id: string): Promise<string | null> {
  return (await ctx.db.getConversation(id))?.assistantId ?? null;
}
async function noteAssistant(ctx: OperationContext, id: string): Promise<string | null> {
  const note = await ctx.db.table("conversationNotes").get(id);
  return note ? conversationAssistant(ctx, note.conversationId) : null;
}

function requireMember(ctx: OperationContext): string {
  if (ctx.teammate) throw new OperationError("invalid_input", "Teammates cannot use internal notes");
  if (!ctx.userId) throw new OperationError("invalid_input", "Internal notes need a signed-in Member");
  return ctx.userId;
}

async function requireOwnNote(
  ctx: OperationContext,
  id: string
): Promise<{ note: ConversationNote; conversation: Conversation }> {
  const userId = requireMember(ctx);
  const note = await ctx.db.table("conversationNotes").get(id);
  if (!note || note.organizationId !== ctx.organizationId) {
    throw new OperationError("not_found", "Note not found");
  }
  const conversation = await requireConversation(ctx, note.conversationId);
  if (note.authorMemberId !== userId) {
    throw new OperationError("invalid_input", "Only its author can change a note.");
  }
  return { note, conversation };
}

function refuseHeld(conversation: Conversation): void {
  if (conversation.legalHold) {
    throw new OperationError(
      "invalid_input",
      "This conversation is under legal hold. Its notes cannot be edited or deleted."
    );
  }
}

/** Tells each mentioned Member who can open the Conversation, never the author. */
async function notifyMentions(
  ctx: OperationContext,
  conversation: Conversation,
  note: ConversationNote,
  mentioned: readonly string[]
): Promise<void> {
  const others = mentioned.filter((id) => id !== ctx.userId);
  if (!others.length || !conversation.assistantId) return;
  const audience = new Set(await membersWhoCan(ctx, conversation.assistantId, "inbox:view"));
  const rows: WorkNotificationRow[] = others
    .filter((id) => audience.has(id))
    .map((recipientId) => ({
      organizationId: ctx.organizationId,
      recipientId,
      kind: "conversation_mentioned",
      conversationId: conversation.id,
      noteId: note.id,
      projectId: null,
      taskId: null,
      actorMemberId: ctx.userId,
    }));
  if (!rows.length) return;
  if (ctx.ports?.workLog) return ctx.ports.workLog.notify(rows);
  for (const row of rows) await ctx.db.table("memberNotifications").insert(row);
}

export const listConversationNotesOp = defineOperation({
  name: "inbox.notes.list",
  capability: "inbox:view",
  assistant: (ctx, input) => conversationAssistant(ctx, input.conversationId),
  effect: "read",
  agents: BETWEEN_MEMBERS,
  input: z.object({ conversationId }),
  entities: () => [],
  run: async (ctx, input): Promise<ConversationNote[]> => {
    requireMember(ctx);
    await requireConversation(ctx, input.conversationId);
    // RLS keeps an author's own deleted notes readable, for the Undo.
    return (await ctx.db.table("conversationNotes").list({ conversationId: input.conversationId })).filter(
      (note) => note.organizationId === ctx.organizationId && !note.deletedAt
    );
  },
});

export interface ConversationNotePeople {
  /** Every Member, to name an author or a mention under their current name. */
  people: WorkPerson[];
  /** The Members a note here can mention: those who can open the Conversation. */
  mentionableIds: string[];
  viewerId: string;
  /** Whether the viewer's Role on this Assistant lets them write a note. */
  canWrite: boolean;
}

export const listConversationNotePeopleOp = defineOperation({
  name: "inbox.notes.people",
  capability: "inbox:view",
  assistant: (ctx, input) => conversationAssistant(ctx, input.conversationId),
  effect: "read",
  agents: BETWEEN_MEMBERS,
  input: z.object({ conversationId }),
  entities: () => [],
  run: async (ctx, input): Promise<ConversationNotePeople> => {
    const viewerId = requireMember(ctx);
    const conversation = await requireConversation(ctx, input.conversationId);
    const [members, mentionableIds, write] = await Promise.all([
      ctx.db.listMembers(ctx.organizationId),
      membersWhoCan(ctx, conversation.assistantId!, "inbox:view"),
      authorizeOperation(ctx, createConversationNoteOp, { conversationId: input.conversationId, body: "" }),
    ]);
    return { people: members.map(workPerson), mentionableIds, viewerId, canWrite: write.allowed };
  },
});

export const createConversationNoteOp = defineOperation({
  name: "inbox.notes.create",
  capability: "inbox:triage",
  assistant: (ctx, input) => conversationAssistant(ctx, input.conversationId),
  effect: "write",
  agents: BETWEEN_MEMBERS,
  input: z.object({ conversationId, body }),
  entities,
  run: async (ctx, input): Promise<ConversationNote> => {
    const authorMemberId = requireMember(ctx);
    const conversation = await requireConversation(ctx, input.conversationId);
    const mentions = parseMentionTokens(input.body);
    const note = await ctx.db.table("conversationNotes").insert({
      organizationId: ctx.organizationId,
      conversationId: conversation.id,
      authorMemberId,
      body: input.body,
      mentions,
    });
    await notifyMentions(ctx, conversation, note, mentions);
    return note;
  },
});

export const updateConversationNoteOp = defineOperation({
  name: "inbox.notes.update",
  capability: "inbox:triage",
  assistant: (ctx, input) => noteAssistant(ctx, input.id),
  effect: "write",
  agents: BETWEEN_MEMBERS,
  input: z.object({ id: noteId, body }),
  entities,
  run: async (ctx, input): Promise<ConversationNote> => {
    const { note, conversation } = await requireOwnNote(ctx, input.id);
    if (note.deletedAt) throw new OperationError("not_found", "Note not found");
    if (input.body === note.body) return note;
    refuseHeld(conversation);
    const mentions = parseMentionTokens(input.body);
    const updated = await ctx.db.table("conversationNotes").update(note.id, {
      body: input.body,
      mentions,
      editedAt: new Date().toISOString(),
    });
    // Only somebody the edit adds hears about it.
    await notifyMentions(ctx, conversation, updated, mentions.filter((id) => !note.mentions.includes(id)));
    return updated;
  },
});

export const deleteConversationNoteOp = defineOperation({
  name: "inbox.notes.delete",
  capability: "inbox:triage",
  assistant: (ctx, input) => noteAssistant(ctx, input.id),
  effect: "consequential",
  agents: BETWEEN_MEMBERS,
  input: z.object({ id: noteId }),
  entities,
  run: async (ctx, input): Promise<ConversationNote> => {
    const { note, conversation } = await requireOwnNote(ctx, input.id);
    if (note.deletedAt) return note;
    refuseHeld(conversation);
    return ctx.db.table("conversationNotes").update(note.id, { deletedAt: new Date().toISOString() });
  },
});

/** Undo for a delete, within the restore window. A legal hold does not stop it. */
export const restoreConversationNoteOp = defineOperation({
  name: "inbox.notes.restore",
  capability: "inbox:triage",
  assistant: (ctx, input) => noteAssistant(ctx, input.id),
  effect: "write",
  agents: BETWEEN_MEMBERS,
  input: z.object({ id: noteId }),
  entities,
  run: async (ctx, input): Promise<ConversationNote> => {
    const { note } = await requireOwnNote(ctx, input.id);
    if (!note.deletedAt) return note;
    if (Date.now() - Date.parse(note.deletedAt) > NOTE_RESTORE_WINDOW_MS) {
      throw new OperationError("invalid_input", "That note was deleted too long ago to bring back.");
    }
    return ctx.db.table("conversationNotes").update(note.id, { deletedAt: null });
  },
});
