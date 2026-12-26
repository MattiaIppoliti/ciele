import { OPERATOR_REPLY_MAX_CHARS, type OperatorDraftResult } from "@agent-hub/core";

/**
 * The rules of Draft with AI in the Inbox reply box, apart from React so they
 * can be tested (vitest does not collect `.tsx`).
 */

type DraftRefusal = Extract<OperatorDraftResult, { ok: false }>["reason"];

/**
 * What the Member wrote, to send as the reply they started. An untouched draft
 * is not theirs, so asking again writes another instead of extending it.
 */
export function startedText(box: string, lastDraft: string | null): string | undefined {
  if (!box.trim() || box === lastDraft) return undefined;
  return box.slice(0, OPERATOR_REPLY_MAX_CHARS);
}

/** What to tell the Member when there is no draft: a refusal, or the route's HTTP status. */
export function draftErrorCopy(cause: DraftRefusal | number): string {
  switch (cause) {
    case "no_question":
      return "There is no Visitor message to answer yet.";
    case "no_model":
      return "No AI model is connected. Ask an Admin to add one in Settings.";
    case "budget":
      return "The AI budget is used up. Write the reply yourself or ask an Admin.";
    case "busy":
    case 429:
      return "The AI is busy. Try again in a few seconds.";
    case 409:
      return "Take the conversation over before you draft a reply.";
    default:
      return "Could not write a draft. Try again.";
  }
}

/** Puts the earlier text back, unless the box no longer holds the draft as it was written. */
export function undoDraft(
  box: string,
  draft: string,
  previous: string
): { ok: true; text: string } | { ok: false; error: string } {
  if (box === draft) return { ok: true, text: previous };
  return {
    ok: false,
    error: box ? "You changed the draft, so it was kept." : "The draft is no longer in the reply box.",
  };
}
