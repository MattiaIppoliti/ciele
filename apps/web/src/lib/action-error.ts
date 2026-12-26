/**
 * A refusal's own words, across the Server Action boundary.
 *
 * A production build never sends a thrown error's message to the browser: the
 * client gets a fixed sentence about Server Components and a `digest`. So an
 * action that throws "A Role called Admin already exists" used to reach the
 * Member as that fixed sentence, in a toast. The digest is the one field that
 * does cross, and Next keeps one an error already carries, so the server puts
 * the message there for the errors written for a person to read, and for those
 * alone: an unexpected failure can quote a query or a row and stays redacted.
 *
 * Client-safe on purpose (no ops import): the server decides which errors are
 * refusals, see `lib/operations.ts`, `lib/org-mutation.ts` and `lib/authz.ts`.
 */

const REFUSAL_DIGEST_PREFIX = "CIELE_ACTION_REFUSAL;";

/** Part of the sentence a production build puts in place of every thrown message. */
const REDACTED_MARKER = "omitted in production builds";

/**
 * Marks an error whose message is meant for the Member, so it reaches them.
 * `words` replaces the message for an error that says more than the Member may
 * read, such as a schema refusal, whose message is its whole issue list.
 */
export function carryActionMessage<E extends Error>(error: E, words: string = error.message): E {
  const carrier = error as E & { digest?: string };
  if (!carrier.digest) carrier.digest = `${REFUSAL_DIGEST_PREFIX}${words}`;
  return error;
}

/** A refusal an action throws in its own words: `throw actionRefusal("…")`. */
export function actionRefusal(message: string): Error {
  return carryActionMessage(new Error(message));
}

/** Whether a message is the framework's placeholder and not something to show. */
export function isRedactedActionMessage(message: string): boolean {
  return message.includes(REDACTED_MARKER);
}

/**
 * The words a refusal carried across, or null when the error carries none. The
 * error pages show a digest as a reference, so they read it through here: a
 * page render can throw a refusal too, and its digest is not an id.
 */
export function actionRefusalWords(error: unknown): string | null {
  const digest = (error as { digest?: unknown } | null)?.digest;
  if (typeof digest !== "string" || !digest.startsWith(REFUSAL_DIGEST_PREFIX)) return null;
  return digest.slice(REFUSAL_DIGEST_PREFIX.length) || null;
}

/**
 * What to tell the Member when an action threw: the refusal's own words when
 * the server sent them, the caller's fallback when the message was redacted or
 * there is none, otherwise the message (a development build, or an error the
 * browser itself raised).
 */
export function actionErrorMessage(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback;
  const words = actionRefusalWords(error);
  if (words) return words;
  if (!error.message || isRedactedActionMessage(error.message)) return fallback;
  return error.message;
}
