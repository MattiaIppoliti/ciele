import type { StoredMessage } from "@agent-hub/core";
import type { WidgetLiveState } from "@/lib/widget-live";

/**
 * Reopening the Conversation a Visitor was in when the Widget loads again:
 * on the next page of the host site, or after a reload. Plain functions,
 * because vitest does not load the component that calls them.
 *
 * Which Conversation: the one this browser was last in with this Assistant.
 * The Widget remembers its id beside the Visitor id, when the Visitor writes
 * in it, picks it from the history or asks for a person in it, and forgets it
 * on New chat. So a Visitor who started over is not thrown back, a nudge they
 * never answered is not what comes back, and a browser that holds no id asks
 * the server nothing: the frame is warmed on every page view of the host
 * site, and most of those Visitors never chatted.
 *
 * Whether it is still theirs to continue is decided from the stored
 * transcript, by {@link resumeDecision}.
 */

/** How old the last message may be for the Conversation to come back. */
export const RESUME_WINDOW_MS = 30 * 60_000;

/**
 * How long the Widget waits for the stored transcript before it starts clean.
 * Proactive triggers wait for this decision, so a request that never answers
 * must not hold them for the whole page view.
 */
export const RESUME_TIMEOUT_MS = 8_000;

type ConversationStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/**
 * The browser's storage, or null where it refuses to be read (a blocked
 * third-party frame). Nothing is remembered there, and the Widget starts
 * clean on each page as it did before.
 */
export function widgetStore(): ConversationStore | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * One key per Assistant: two Widgets on one site keep their own place. The
 * part before the id is declared in the cookie notice (`lib/cookie-consent.ts`)
 * as a prefix, which is how withdrawing consent removes it.
 */
function storeKey(assistantId: string): string {
  return `ciele-conversation.${assistantId}`;
}

/** The Conversation this browser was last in with the Assistant, if any. */
export function rememberedConversation(
  store: ConversationStore | null,
  assistantId: string
): string | null {
  try {
    const id = store?.getItem(storeKey(assistantId))?.trim();
    // An id, not whatever a page script may have left under the key.
    return id && id.length <= 100 ? id : null;
  } catch {
    return null;
  }
}

/** The Visitor is in this Conversation now: the newest one wins. */
export function rememberConversation(
  store: ConversationStore | null,
  assistantId: string,
  conversationId: string
): void {
  try {
    store?.setItem(storeKey(assistantId), conversationId);
  } catch {
    /* full or refused: the next page starts clean */
  }
}

/**
 * The Visitor left the Conversation (New chat), or it cannot come back. With
 * `only`, forgets nothing when the browser has moved on to another id since:
 * a late answer about an old Conversation must not erase the new one.
 */
export function forgetConversation(
  store: ConversationStore | null,
  assistantId: string,
  only?: string
): void {
  try {
    if (only !== undefined && store?.getItem(storeKey(assistantId)) !== only) return;
    store?.removeItem(storeKey(assistantId));
  } catch {
    /* nothing to forget */
  }
}

export type ResumeDecision =
  | {
      resume: true;
      /** A person holds it or is awaited, or the last message is recent. */
      reason: "person" | "recent";
      /**
       * Milliseconds since the Visitor last wrote, or null when they never
       * did. Lets the Widget go on listening for a Member who takes over, for
       * what is left of the time it would have listened on the page before.
       */
      visitorIdleMs: number | null;
    }
  | {
      resume: false;
      /**
       * `empty`: nothing was said. `not_started`: only the Assistant spoke (a
       * proactive notification the Visitor never answered). `stale`: the last
       * message is older than the window.
       */
      reason: "empty" | "not_started" | "stale";
    };

function time(value: string | undefined): number | null {
  const parsed = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Whether the remembered Conversation is reopened.
 *
 * - A Conversation a person holds, or is awaited in, always comes back, at
 *   any age: someone is answering, and a clean chat would send the Visitor's
 *   next words to the AI in a different Conversation.
 * - Otherwise the Visitor must have written in it. A Conversation that holds
 *   only a proactive notification is not one they were in, and the trigger
 *   that sent it decides again on the new page.
 * - One that ends on a notification with replies off comes back like any
 *   other: the Visitor wrote in it, so the notification does not close it.
 * - Then the last message, whoever wrote it, must be at most
 *   {@link RESUME_WINDOW_MS} old. `now` should be the server's clock (the
 *   response's `Date`), since the message times are the server's.
 */
export function resumeDecision(input: {
  messages: readonly Pick<StoredMessage, "role" | "createdAt">[];
  live: Pick<WidgetLiveState, "state"> | null;
  now: number;
}): ResumeDecision {
  const { messages, now } = input;
  const lastVisitorAt = time(messages.findLast((message) => message.role === "user")?.createdAt);
  const visitorIdleMs = lastVisitorAt === null ? null : Math.max(0, now - lastVisitorAt);

  if (input.live?.state === "held" || input.live?.state === "waiting") {
    return { resume: true, reason: "person", visitorIdleMs };
  }
  if (messages.length === 0) return { resume: false, reason: "empty" };
  if (!messages.some((message) => message.role === "user")) {
    return { resume: false, reason: "not_started" };
  }

  const lastAt = time(messages.at(-1)?.createdAt);
  if (lastAt === null || now - lastAt > RESUME_WINDOW_MS) {
    return { resume: false, reason: "stale" };
  }
  return { resume: true, reason: "recent", visitorIdleMs };
}
