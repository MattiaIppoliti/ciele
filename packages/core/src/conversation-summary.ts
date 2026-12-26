/**
 * The Conversation Summary: what the Visitor wants, what was answered and what
 * is still open, written by the AI when a Member asks for it in the Inbox.
 *
 * Pure rules over the stored transcript: when a summary is worth writing, and
 * when the stored one no longer covers the Conversation.
 */
import { messageText } from "./message";
import type { ConversationSummary, StoredMessage } from "./types";

/** Below both limits a thread is quicker to read than to summarize. */
const MIN_MESSAGES = 6;
const MIN_CHARS = 2_000;

/** What a summary is written from: everything said, without the join and leave lines. */
export function summarizableMessages(messages: readonly StoredMessage[]): StoredMessage[] {
  return messages.filter(
    (message) => message.role !== "system" && messageText(message.content ?? [], " ").trim() !== ""
  );
}

export function canSummarizeConversation(messages: readonly StoredMessage[]): boolean {
  const said = summarizableMessages(messages);
  if (!said.some((message) => message.role === "user")) return false;
  if (said.length >= MIN_MESSAGES) return true;
  return said.reduce((total, message) => total + messageText(message.content, " ").trim().length, 0) >= MIN_CHARS;
}

/**
 * Compares ids, not counts or times: counts move with data retention, and a
 * join or leave line must not make a summary out of date.
 */
export function isSummaryOutOfDate(
  summary: ConversationSummary,
  messages: readonly StoredMessage[]
): boolean {
  return summarizableMessages(messages).at(-1)?.id !== summary.throughMessageId;
}
