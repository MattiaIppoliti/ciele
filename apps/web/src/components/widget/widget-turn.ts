import type { StoredMessage } from "@agent-hub/core";
import type { TurnOutcome } from "@/components/chat/turn-session";
import { MAX_WIDGET_MESSAGE_CHARS } from "@/lib/widget-limits";
import type { WidgetLiveState } from "@/lib/widget-live";

/**
 * What the Widget does when a message got no answer, when the Visitor picks
 * another Conversation, and when they press Escape. Plain functions, because
 * vitest does not load the component that calls them.
 */

/** What a Visitor reads when the request itself failed and no turn answered. */
export const TURN_FAILED = "I can't answer right now. Try again in a moment.";

/**
 * What a Visitor reads when an answer was cut off part-way. The same sentence
 * the runtime sends when a turn fails on its side, so both read alike.
 */
export const TURN_CUT_OFF = "I could not finish this answer. Please try again.";

/** What a Visitor reads when a message is over the route's limit. */
export function messageTooLongText(maxLength: number = MAX_WIDGET_MESSAGE_CHARS): string {
  return `Could not send your message because it is longer than ${maxLength.toLocaleString("en-US")} characters. Shorten it, then send it again.`;
}

/**
 * A line about the Conversation, drawn centred in the transcript. It is a
 * status region of its own, so a screen reader says it when it appears,
 * unless `announced` is set: the transcript's standing status region already
 * reads that sentence, and a second region would say it twice.
 */
export interface WidgetNotice {
  role: "notice";
  id?: string;
  text: string;
  sentAt?: string;
  announced?: boolean;
}

/**
 * The line left in the transcript when a message was not sent for its length.
 * The same sentence goes to the transcript's status region, which is mounted
 * before the sentence arrives and is therefore the one a screen reader hears.
 */
export function tooLongNotice(text: string): WidgetNotice {
  return { role: "notice", text, announced: true };
}

/**
 * The transcript without the refusals above. Each one is about the text in the
 * composer at that moment, so the next refusal replaces it and a message that
 * goes takes it away.
 */
export function withoutTooLongNotice<M extends { role: string }>(rows: readonly M[]): M[] {
  return rows.filter((row) => !(row.role === "notice" && "announced" in row && row.announced));
}

/** What the transcript says while the Visitor waits for a person (#1083). */
export function waitingNotice(): WidgetNotice {
  return {
    role: "notice",
    text: "You asked to talk to a person. Someone from the team will join here shortly.",
  };
}

/** The live-region role a notice carries in the transcript, if any. */
export function noticeLiveRole(notice: Pick<WidgetNotice, "announced">): "status" | undefined {
  return notice.announced ? undefined : "status";
}

export type UnansweredTurn =
  /**
   * The route refused the message for its length. Sending it again cannot
   * work, so the words go back into the composer to be shortened.
   */
  | { kind: "too_long"; text: string }
  /**
   * No answer, or half of one. `text` is what the bubble adds; null when the
   * runtime already wrote its own sentence there. The same turn can be sent
   * again.
   */
  | { kind: "retry"; text: string | null };

/**
 * Whether a finished turn left the Visitor without an answer, and what to do
 * about it. Null for an answered turn, for one the Visitor stopped, and for a
 * 429, whose bubble already says how long to wait.
 *
 * `erroredInStream` is an `error` event that named no capacity code: the turn
 * broke on the server after it started.
 */
export function unansweredTurn(
  outcome: TurnOutcome,
  erroredInStream = false
): UnansweredTurn | null {
  if (outcome.status === "done") {
    return erroredInStream ? { kind: "retry", text: null } : null;
  }
  if (outcome.status !== "failed") return null;
  if (outcome.http?.status === 413) {
    const body = outcome.http.body as { error?: unknown; maxLength?: unknown } | null;
    if (body?.error === "message_too_long") {
      return {
        kind: "too_long",
        text: messageTooLongText(
          typeof body.maxLength === "number" ? body.maxLength : undefined
        ),
      };
    }
  }
  return {
    kind: "retry",
    text: outcome.reason === "interrupted" ? TURN_CUT_OFF : TURN_FAILED,
  };
}

/** A message to send again, under the id of the turn that carried it. */
export interface RetryableMessage {
  message: string;
  turnId: string;
  faq: boolean;
}

/**
 * The answer a reopened transcript is missing. The Visitor asked and moved to
 * another page before the reply was complete: the request ended with the page,
 * and only the question was saved. Nothing will arrive for it, so the Widget
 * says the answer was cut off instead of ending on the question.
 *
 * Null when it ends on anything else, and while a person holds the
 * Conversation or is awaited in it: they answer, and not the Assistant.
 *
 * `retry` carries the stored turn id, which is what keeps the server from
 * saving the question twice (and replays the answer if it was finished after
 * all). It is null where there is no id to repeat: a message from before turn
 * ids, and a study answer, whose id belongs to its exercise.
 */
export function cutOffAnswer(loaded: {
  messages: readonly Pick<StoredMessage, "role" | "content" | "requestId">[];
  live: Pick<WidgetLiveState, "state"> | null;
}): { text: string; retry: RetryableMessage | null } | null {
  if (loaded.live?.state === "held" || loaded.live?.state === "waiting") return null;
  const last = loaded.messages.at(-1);
  if (last?.role !== "user") return null;
  const message = last.content
    .map((part) => {
      const { type, text } = (part ?? {}) as { type?: unknown; text?: unknown };
      return type === "text" && typeof text === "string" ? text : "";
    })
    .join("")
    .trim();
  const turnId = last.requestId ?? "";
  return {
    text: TURN_CUT_OFF,
    retry: message && turnId && !turnId.startsWith("study_") ? { message, turnId, faq: false } : null,
  };
}

export interface LoadedWidgetConversation {
  messages: StoredMessage[];
  live: WidgetLiveState | null;
  /**
   * The server's clock when it answered (the response's `Date`), or null when
   * the response names none. Message times are the server's, so an age is
   * measured against this and not against the Visitor's own clock.
   */
  serverNow: number | null;
}

/**
 * Reads one stored Conversation from the history route. Null when it could
 * not be read, for any reason: a refused request answers JSON too, and taking
 * its missing `messages` for an empty transcript would blank the chat the
 * Visitor is in.
 */
export async function readWidgetConversation(
  request: () => Promise<Response>
): Promise<LoadedWidgetConversation | null> {
  try {
    const response = await request();
    if (!response.ok) return null;
    const data = (await response.json()) as {
      messages?: unknown;
      live?: WidgetLiveState | null;
    } | null;
    if (!data || !Array.isArray(data.messages)) return null;
    const answeredAt = Date.parse(response.headers.get("date") ?? "");
    return {
      messages: data.messages as StoredMessage[],
      live: data.live ?? null,
      serverNow: Number.isFinite(answeredAt) ? answeredAt : null,
    };
  } catch {
    return null;
  }
}

/**
 * What Escape does in the chat. Something that is open takes the key first: a
 * menu, a dialog or a list closes itself. Then the support view goes back one
 * step (form, channels, desks, and from its first screen to the chat), then
 * the history view closes, then full screen. With none of them open it closes
 * the chat, which is what the launcher on the host page waits to hear: only
 * the chat itself answers Escape by closing.
 */
export function escapeAction(input: {
  key: string;
  /** An IME is composing: Escape belongs to it. */
  composing: boolean;
  /** A menu, dialog or list is open and handles the key itself. */
  overlayOpen: boolean;
  /** The support view (desks, channels, a form) replaces the chat. */
  supportOpen: boolean;
  historyOpen: boolean;
  fullscreen: boolean;
}): "none" | "support-back" | "close-history" | "exit-fullscreen" | "close-chat" {
  if (input.key !== "Escape" || input.composing || input.overlayOpen) return "none";
  if (input.supportOpen) return "support-back";
  if (input.historyOpen) return "close-history";
  if (input.fullscreen) return "exit-fullscreen";
  return "close-chat";
}

/** What the Widget shows: the chat, or one of the two views that replace it. */
export type WidgetView = "chat" | "support" | "history";

/**
 * The control focus returns to when the Visitor comes back to the chat from
 * another view and the control that had focus went with that view: the one
 * that opened it, which is still in the page.
 */
export function viewOpenerSelector(left: Exclude<WidgetView, "chat">): string {
  return left === "support" ? "[data-contact-support]" : 'button[aria-label="View history"]';
}

/**
 * What counts as "something open" for {@link escapeAction}. A closed list
 * that stays in the page does not: the composer's model picker keeps its
 * listbox mounted, hidden and inert, and counting it made Escape do nothing.
 */
export const ESCAPE_OVERLAY_SELECTOR = ["dialog", "alertdialog", "menu", "listbox"]
  .map((role) => `[role="${role}"]:not([aria-hidden="true"]):not([inert])`)
  .join(", ");
