/**
 * Which Conversation the Widget is in, and who may open one.
 *
 * Three things can open a Conversation: a message, a support request and a
 * proactive trigger. The server opens one for any request that names none, so
 * two of them sent before the first answered opened two, and while the Widget
 * was still asking whether to reopen the Conversation of the page before,
 * every request named none. So they take turns here, and each names the
 * Conversation as it is when it is sent, not when it was asked for:
 *
 * - Nothing is sent before the resume is decided (`widget-resume.ts`).
 * - Triggers go one at a time, and only while nothing of the Visitor's is on
 *   its way. The Visitor's request waits for the trigger already sent, never
 *   for the ones behind it.
 * - A trigger's Conversation becomes the Widget's only when the Widget has
 *   none. It never replaces the one the Visitor is in, and what it says is
 *   dropped when the Visitor moved to another one while it was asked.
 *
 * Framework-free, because vitest does not load the component that uses it.
 */
export interface ConversationLane {
  /** The Conversation the Widget is in, or null before there is one. */
  current(): string | null;
  /** Whether it is known which Conversation this load begins in. */
  settled(): boolean;
  /** This is the Conversation now. Any resume still loading comes too late. */
  enter(conversationId: string): void;
  /** New chat: no Conversation, and any resume still loading comes too late. */
  leave(): void;
  /** The resume is decided and there is nothing to reopen. */
  settle(): void;
  /** Answers later whether the Visitor is still where they are now. */
  here(): () => boolean;
  /** Something the Visitor does. Holds triggers back until it ends. */
  request<T>(run: (conversationId: string | null) => Promise<T>, signal?: AbortSignal): Promise<T>;
  /** A proactive trigger. `show` is called only when it still belongs here. */
  trigger<T extends { conversationId: string }>(
    run: (conversationId: string | null) => Promise<T | null>,
    show: (delivered: T) => void
  ): Promise<void>;
}

export function createConversationLane(): ConversationLane {
  let current: string | null = null;
  let settled = false;
  /** Moves with the Visitor, so a late answer can tell that they left. */
  let place = 0;
  let requests = 0;
  let triggering = false;
  let triggers: Promise<void> = Promise.resolve();
  let waiting: Array<() => void> = [];

  const changed = () => {
    const wake = waiting;
    waiting = [];
    for (const resume of wake) resume();
  };
  /** `ready` may also take what it waited for, in the same step. */
  const until = async (ready: () => boolean) => {
    while (!ready()) await new Promise<void>((resume) => waiting.push(resume));
  };
  const here = () => {
    const then = place;
    return () => place === then;
  };

  return {
    current: () => current,
    settled: () => settled,
    enter(conversationId) {
      if (conversationId !== current) place += 1;
      current = conversationId;
      settled = true;
      changed();
    },
    leave() {
      place += 1;
      current = null;
      settled = true;
      changed();
    },
    settle() {
      settled = true;
      changed();
    },
    here,
    async request(run, signal) {
      requests += 1;
      signal?.addEventListener("abort", changed, { once: true });
      try {
        // Stopped while it waits: `run` finds the aborted signal at once.
        await until(() => signal?.aborted === true || (settled && !triggering));
        return await run(current);
      } finally {
        signal?.removeEventListener("abort", changed);
        requests -= 1;
        changed();
      }
    },
    trigger(run, show) {
      triggers = triggers.then(async () => {
        await until(() => settled && requests === 0 && (triggering = true));
        const stillHere = here();
        try {
          const delivered = await run(current);
          if (delivered && stillHere()) {
            current ??= delivered.conversationId;
            show(delivered);
          }
        } catch {
          // A nudge is best effort by nature.
        } finally {
          triggering = false;
          changed();
        }
      });
      return triggers;
    },
  };
}

/**
 * Where a delivered notification goes in the transcript: at the end, or before
 * the message the Visitor wrote while it was asked for. That message waits for
 * it, so this is the order the server stored them in, and the answer that is
 * about to stream still finds its own bubble last.
 */
export function placeNotification<M extends { role: string }>(
  rows: readonly M[],
  notification: M,
  sending: boolean
): M[] {
  const at = sending ? rows.findLastIndex((row) => row.role === "user") : -1;
  return at === -1 ? [...rows, notification] : [...rows.slice(0, at), notification, ...rows.slice(at)];
}
