"use server";

import { redirect } from "next/navigation";
import type { ContactField, ContactsPage } from "@agent-hub/core";
import {
  OperationError,
  createContactNoteOp,
  deleteContactNoteOp,
  eraseContactOp,
  getConversationContactOp,
  listContactsOp,
  mergeContactsOp,
  previewContactErasureOp,
  updateContactNoteOp,
  updateContactOp,
} from "@ciele/ops";
import { CapabilityRefusedError } from "@/lib/authz";
import type { ErasurePreview } from "@/lib/contacts";
import { runOperation } from "@/lib/operations";

/** A refusal comes back as a result, so the page can say why and stay open. */
export type ContactResult<T = null> = { ok: true; value: T } | { ok: false; error: string };

async function attempt<T>(run: () => Promise<T>): Promise<ContactResult<T>> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    if (error instanceof OperationError || error instanceof CapabilityRefusedError) {
      return { ok: false, error: error.message };
    }
    throw error;
  }
}

export async function readContactsAction(search: string, cursor: string | null): Promise<ContactResult<ContactsPage>> {
  return attempt(() => runOperation(listContactsOp, { search, cursor }));
}

/** The Contact of one Conversation, for the Inbox's "View contact". */
export async function readConversationContactAction(conversationId: string): Promise<ContactResult<{ contactId: string } | null>> {
  return attempt(() => runOperation(getConversationContactOp, { conversationId }));
}

export async function updateContactAction(id: string, patch: { name?: string; fields?: ContactField[] }): Promise<ContactResult> {
  return attempt(async () => {
    await runOperation(updateContactOp, { id, ...patch });
    return null;
  });
}

export async function createContactNoteAction(contactId: string, body: string): Promise<ContactResult> {
  return attempt(async () => {
    await runOperation(createContactNoteOp, { contactId, body });
    return null;
  });
}

export async function updateContactNoteAction(id: string, body: string): Promise<ContactResult> {
  return attempt(async () => {
    await runOperation(updateContactNoteOp, { id, body });
    return null;
  });
}

export async function deleteContactNoteAction(id: string): Promise<ContactResult> {
  return attempt(async () => {
    await runOperation(deleteContactNoteOp, { id });
    return null;
  });
}

export async function mergeContactsAction(keepId: string, droppedId: string): Promise<ContactResult> {
  return attempt(async () => {
    await runOperation(mergeContactsOp, { keepId, droppedId });
    return null;
  });
}

export async function previewContactErasureAction(id: string): Promise<ContactResult<ErasurePreview>> {
  return attempt(() => runOperation(previewContactErasureOp, { id }));
}

/** Goes back to the list: the page of an erased Contact is a 404. */
export async function eraseContactAction(id: string): Promise<ContactResult> {
  const result = await attempt(async () => {
    await runOperation(eraseContactOp, { id });
    return null;
  });
  if (result.ok) redirect("/contacts");
  return result;
}
