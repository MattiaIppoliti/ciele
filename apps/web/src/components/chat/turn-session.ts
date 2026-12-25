import {
  consumeTurnStream,
  type ConsumeTurnOptions,
  type RuntimeEvent,
  type TurnView,
} from "@agent-hub/agent/client";

/**
 * One Conversation Turn as a chat surface runs it: the Preview, the Widget,
 * a Teammate chat and the Flows Agent all send a message, stream the reply
 * into their newest bot bubble and swap the placeholder id for the persisted
 * one when the turn is done. They each wrote that loop themselves, in `.tsx`
 * files no test reaches, and the copies had already drifted: two patched "the
 * last bot" and two patched "the last row, if it is a bot".
 *
 * What stays with each surface is what genuinely differs: its message shape,
 * its request body, its sounds, and what it shows when a turn fails (the
 * Widget says so in the bubble, the console toasts).
 */

/** A bot bubble a turn can stream into: any TurnView with a persisted id slot. */
export type StreamingBot = TurnView & { role: "bot"; id: string | null };

/**
 * Applies `fn` to the newest bot message, searching back past rows that are
 * not bots (a Channel notice, a queued user message). Returns the same list
 * when there is no bot, so a React state setter sees no change.
 */
export function patchLastBot<M extends { role: string }>(
  messages: readonly M[],
  fn: (bot: Extract<M, { role: "bot" }>) => Extract<M, { role: "bot" }>,
): M[] {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "bot") {
      const next = [...messages];
      next[i] = fn(messages[i] as Extract<M, { role: "bot" }>);
      return next;
    }
  }
  return messages as M[];
}

export type TurnOutcome =
  | { status: "done" }
  /**
   * The route refused the message with a 429 before any turn started. The
   * bubble already says so (the same fallback as a runtime overload); the
   * surface only learns how long the server asked it to wait.
   */
  | { status: "throttled"; retryAfterMs: number }
  /** Stopped by the Member or the Visitor leaving: not an error to report. */
  | { status: "aborted" }
  | { status: "failed"; error: Error };

export interface RunTurnOptions<B extends StreamingBot>
  extends Pick<ConsumeTurnOptions<B>, "update" | "onStart" | "onEvent" | "errorText"> {
  /**
   * Sends the message. Receives the signal to pass to `fetch` and the turn id
   * to put in the body; a fresh id per turn is what lets the server tell a
   * retry from a new message.
   */
  request: (signal: AbortSignal | undefined, turnId: string) => Promise<Response>;
  /** Aborts the turn (a Stop button). Optional: some surfaces cannot stop. */
  signal?: AbortSignal;
  /** Fires after the persisted id has been swapped into the bot bubble. */
  onDone?: (done: { conversationId: string; messageId: string | null }) => void;
  /** The failure text for a non-OK response. The default is a generic retry. */
  failure?: (status: number) => string;
}

/**
 * Runs one turn to its end and says how it ended. It never throws: an abort
 * and a failure are both outcomes, because every surface handled them
 * differently and one of them used to swallow both.
 */
export async function runTurn<B extends StreamingBot>(options: RunTurnOptions<B>): Promise<TurnOutcome> {
  const { request, signal, update, onStart, onEvent, onDone, errorText, failure } = options;
  try {
    const response = await request(signal, crypto.randomUUID());
    if (response.status === 429) {
      // Rendered through the stream consumer as an overload error of its own
      // code, so the bubble ends the way a runtime overload does and a
      // surface's `errorText` sees it as one.
      const retryAfterMs = await retryAfterOf(response);
      await consumeTurnStream<B>(eventBody({
        type: "error",
        message: "You've sent a lot of messages. Wait a moment, then try again.",
        code: "throttled",
        retryAfterMs,
      }), { update, errorText });
      return { status: "throttled", retryAfterMs };
    }
    if (!response.ok || !response.body) {
      throw new Error(failure ? failure(response.status) : "The reply didn't come through. Try again.");
    }
    await consumeTurnStream<B>(response.body, {
      update,
      onStart,
      onEvent,
      errorText,
      onDone: (done) => {
        update((bot) => ({ ...bot, id: done.messageId }));
        onDone?.(done);
      },
    });
    return { status: "done" };
  } catch (error) {
    if (signal?.aborted || (error instanceof DOMException && error.name === "AbortError")) {
      return { status: "aborted" };
    }
    return { status: "failed", error: error instanceof Error ? error : new Error(String(error)) };
  }
}

/** The wait a 429 asked for: the widget routes' JSON body, then `Retry-After`. */
async function retryAfterOf(response: Response): Promise<number> {
  try {
    const body = (await response.clone().json()) as { retryAfterMs?: unknown };
    if (typeof body.retryAfterMs === "number" && body.retryAfterMs > 0) {
      return body.retryAfterMs;
    }
  } catch {
    // Not JSON: fall through to the header.
  }
  const seconds = Number(response.headers.get("retry-after"));
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 5_000;
}

function eventBody(event: RuntimeEvent): ReadableStream<Uint8Array> {
  return new Response(`${JSON.stringify(event)}\n`).body!;
}
