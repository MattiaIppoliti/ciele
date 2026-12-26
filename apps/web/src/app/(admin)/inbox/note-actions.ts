"use server";

import {
  OperationError,
  createConversationNoteOp,
  deleteConversationNoteOp,
  listConversationNotePeopleOp,
  listConversationNotesOp,
  restoreConversationNoteOp,
  updateConversationNoteOp,
  type ConversationNotePeople,
} from "@ciele/ops";
import type { ConversationNote } from "@agent-hub/core";
import { CapabilityRefusedError } from "@/lib/authz";
import { runOperation } from "@/lib/operations";

/**
 * Internal Notes on a Conversation. Each action answers a refusal as a result,
 * like the operator actions beside it: the Member reads it on the card.
 */
type NoteResult<T> = { ok: true; value: T } | { ok: false; error: string };

async function attempt<T>(run: () => Promise<T>): Promise<NoteResult<T>> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    if (error instanceof OperationError || error instanceof CapabilityRefusedError) {
      return { ok: false, error: error.message };
    }
    throw error;
  }
}

/** The notes, and with `withPeople` who can be named: the card asks for them once. */
export async function readConversationNotesAction(
  conversationId: string,
  withPeople: boolean
): Promise<NoteResult<{ notes: ConversationNote[]; people: ConversationNotePeople | null }>> {
  return attempt(async () => {
    const [notes, people] = await Promise.all([
      runOperation(listConversationNotesOp, { conversationId }),
      withPeople ? runOperation(listConversationNotePeopleOp, { conversationId }) : null,
    ]);
    return { notes, people };
  });
}

export async function createConversationNoteAction(conversationId: string, body: string): Promise<NoteResult<ConversationNote>> {
  return attempt(() => runOperation(createConversationNoteOp, { conversationId, body }));
}

export async function updateConversationNoteAction(id: string, body: string): Promise<NoteResult<ConversationNote>> {
  return attempt(() => runOperation(updateConversationNoteOp, { id, body }));
}

export async function deleteConversationNoteAction(id: string): Promise<NoteResult<ConversationNote>> {
  return attempt(() => runOperation(deleteConversationNoteOp, { id }));
}

export async function restoreConversationNoteAction(id: string): Promise<NoteResult<ConversationNote>> {
  return attempt(() => runOperation(restoreConversationNoteOp, { id }));
}
