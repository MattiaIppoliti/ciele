const ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

let lastStamp = 0;

/**
 * A strictly-increasing wall-clock stamp (ms). Rows written in quick
 * succession (batch inserts, back-to-back calls in one process) get distinct,
 * ordered created_at values, so "newest first" and drop-oldest capping stay
 * deterministic where Postgres `now()` would tie within a statement.
 */
export function monotonicNow(): number {
  lastStamp = Math.max(lastStamp + 1, Date.now());
  return lastStamp;
}

/** Short public id in the style of "hAOzUt5m-cHI". */
export function shortId(length = 12): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < length; i++) {
    out += i === 8 ? "-" : ALPHABET[bytes[i] % ALPHABET.length];
  }
  return out;
}

/**
 * The id of the Conversation a message opens when it names none: made from its
 * owner (an Assistant or a Teammate) and the id of the turn that carries it, so
 * a retry finds the Conversation of the first attempt. The Widget derives it
 * before the server answers, to find that Conversation again on the next page.
 */
export function openedConversationId(ownerId: string, turnId: string): string {
  return `turn_${ownerId}_${turnId}`;
}
