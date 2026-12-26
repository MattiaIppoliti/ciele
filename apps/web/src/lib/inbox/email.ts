import type { ConversationEmails } from "@ciele/ops";
import type { ConversationEmail, StoredMessage } from "@agent-hub/core";
import { EMAIL_RESEND_HOURS } from "@agent-hub/core";

/** The email side of the open Conversation as last read, and when: every age counts from `readAt`. */
export interface ReadEmails extends ConversationEmails {
  conversationId: string;
  readAt: number;
}

/** The mail provider deletes a received email, and its files, after this. */
const FILE_DAYS = 30;
const HOUR_MS = 60 * 60_000;
/** A send ends within 20 seconds; one that still says so after this was interrupted. */
const SENDING_MS = 30_000;

export const emailConfirmed = (email: ConversationEmail) => email.authentication?.dmarc?.toLowerCase() === "pass";
export const filesExpired = (email: ConversationEmail, readAt: number) =>
  readAt - Date.parse(email.createdAt) > FILE_DAYS * 24 * HOUR_MS;

/** The address replies go to, once it is known. */
export const correspondentOf = (read: ReadEmails | null) => read?.emails[0]?.correspondent ?? null;

/** Under the person's name: who wrote, how sure that is, and where a reply goes. */
export function senderLine(read: ReadEmails): string {
  const latest = read.emails.filter((email) => email.direction === "in").at(-1);
  if (!latest) return "";
  const identity = emailConfirmed(latest)
    ? "The mail server confirmed this sender's domain."
    : "Sender identity is not verified.";
  return latest.sender
    ? `${latest.sender} · ${identity} Replies go to ${latest.correspondent}.`
    : `${latest.correspondent} · ${identity}`;
}

export interface ReplyStatus {
  text: string;
  retry: "yes" | "late" | "no";
}

/** What became of one reply. Null until a read that is newer than it. */
export function replyStatus(read: ReadEmails, message: Pick<StoredMessage, "id" | "createdAt">): ReplyStatus | null {
  const row = read.emails.find((email) => email.id === message.id);
  const age = read.readAt - Date.parse(message.createdAt);
  if (row?.status === "sent") return { text: "Sent", retry: "no" };
  if (row?.status === "bounced") return { text: "Not delivered", retry: "no" };
  // No row: the send was interrupted before it started, or this read is older.
  if (row?.status !== "failed" && age < SENDING_MS) return row ? { text: "Sending…", retry: "no" } : null;
  return { text: "Not sent", retry: age > EMAIL_RESEND_HOURS * HOUR_MS ? "late" : "yes" };
}

export function answeringLine(state: "ai" | "waiting" | "held", mine: boolean, holder: string | null): string {
  if (state !== "held") return "Nobody is answering this email yet.";
  return mine ? "You are answering this email." : `${holder ?? "A Member"} is answering this email.`;
}
