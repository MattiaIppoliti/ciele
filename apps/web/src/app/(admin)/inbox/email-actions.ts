"use server";

import { listConversationEmailsOp, resendEmailOp } from "@ciele/ops";
import type { EmailStatus } from "@agent-hub/core";
import { actionErrorMessage } from "@/lib/action-error";
import type { ReadEmails } from "@/lib/inbox/email";
import { runOperation } from "@/lib/operations";

/** The email side of one Conversation, for the parts of the Inbox that show it. */
export async function readConversationEmailsAction(conversationId: string): Promise<ReadEmails> {
  const read = await runOperation(listConversationEmailsOp, { id: conversationId });
  return { ...read, conversationId, readAt: Date.now() };
}

export async function resendEmailAction(
  messageId: string
): Promise<{ ok: true; emailStatus: EmailStatus } | { ok: false; error: string }> {
  try {
    return { ok: true, ...(await runOperation(resendEmailOp, { messageId })) };
  } catch (error) {
    return { ok: false, error: actionErrorMessage(error, "Could not send the reply. Try again.") };
  }
}
