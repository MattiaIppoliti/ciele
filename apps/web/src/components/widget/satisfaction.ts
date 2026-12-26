/**
 * When the Widget asks for a rating. A Conversation has no closed state, so
 * three moments stand in for its end: the Visitor closes the chat, goes quiet,
 * or the person who was answering leaves. Plain functions, because vitest does
 * not load the component that calls them.
 */

/** Quiet time after which a Conversation counts as over. */
export const SATISFACTION_IDLE_MS = 5 * 60_000;

export type SatisfactionReason = "close" | "idle" | "operator";

export function shouldAskForRating(input: {
  reason: SatisfactionReason;
  /** The published setting. */
  enabled: boolean;
  gated: boolean;
  conversationId: string | null;
  /** A turn is running. */
  pending: boolean;
  /** The chat itself is on screen, not the history or the support view. */
  chatShown: boolean;
  /** A person answers, or is awaited. */
  withPerson: boolean;
  /** The Visitor sent a message since this Conversation came on screen. */
  wroteThisSession: boolean;
  hasReply: boolean;
  draft: string;
  /** This browser was already asked about this Conversation. */
  asked: boolean;
}): boolean {
  if (!input.enabled || input.gated || !input.conversationId || input.asked) return false;
  // Asked by the poll that saw the person leave: that is the end by itself.
  if (input.reason === "operator") return true;
  if (input.pending || !input.chatShown || input.withPerson) return false;
  if (!input.wroteThisSession || !input.hasReply) return false;
  // Someone halfway through a sentence has not gone quiet.
  return input.reason === "close" || input.draft.trim() === "";
}

const ASKED_KEY = "ciele-rated";
const ASKED_MAX = 50;

/** Conversations this browser was asked about, newest first. */
export function readAsked(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(ASKED_KEY) ?? "[]");
    return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === "string") : [];
  } catch {
    // Storage can be blocked in an embedded frame, or hold something else.
    return [];
  }
}

export function markAsked(conversationId: string): void {
  try {
    const next = [conversationId, ...readAsked().filter((id) => id !== conversationId)];
    localStorage.setItem(ASKED_KEY, JSON.stringify(next.slice(0, ASKED_MAX)));
  } catch {
    /* asked again next time, which is the smaller harm */
  }
}
