/* The public site's pause switch for motion that starts by itself and keeps
   going: the looping product demos, the hero's view cycling and rotating word,
   the drifting clouds, birds and stars, the mascot's idle face (WCAG 2.2.2,
   Pause, Stop, Hide).

   One store, read from three places: the shell stamps `data-motion-paused` on
   the scroll surface so the stylesheet can hold every CSS loop where it is, the
   activation seam in use-in-viewport.ts folds it into "should this island run",
   and the control flips it. Plain TypeScript with the storage handed in, so the
   rule is testable without a browser.

   Remembered for the visit, not for ever: session storage keeps it across a
   reload and across pages in the same tab, and a new visit starts with the
   site as designed. Someone who never wants the motion sets that once in their
   system, and `prefers-reduced-motion` is honoured apart from this switch. */

/** The session-storage key. Declared in the cookie notice (lib/cookie-consent.ts). */
export const MOTION_PAUSE_KEY = "ciele-motion-paused";

type SessionStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export interface MotionPauseStore {
  isPaused(): boolean;
  setPaused(paused: boolean): void;
  subscribe(listener: () => void): () => void;
}

/**
 * `storage` is a getter because reaching for `window.sessionStorage` can throw
 * (a sandboxed frame, a browser with storage blocked). The choice then lives in
 * memory for the page, which still stops the motion that was asked to stop.
 */
export function createMotionPauseStore(
  storage: () => SessionStore | null,
): MotionPauseStore {
  let paused: boolean | null = null;
  const listeners = new Set<() => void>();

  const open = (): SessionStore | null => {
    try {
      return storage();
    } catch {
      return null;
    }
  };

  const isPaused = (): boolean => {
    if (paused === null) {
      try {
        paused = open()?.getItem(MOTION_PAUSE_KEY) === "1";
      } catch {
        paused = false;
      }
    }
    return paused;
  };

  return {
    isPaused,
    setPaused(next) {
      if (isPaused() === next) return;
      paused = next;
      try {
        // Playing is the default, so it leaves nothing behind.
        if (next) open()?.setItem(MOTION_PAUSE_KEY, "1");
        else open()?.removeItem(MOTION_PAUSE_KEY);
      } catch {
        /* The switch still works for this page when storage refuses the write. */
      }
      for (const notify of listeners) notify();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** What the control is called, which is also what it will do when pressed. */
export function motionControlLabel(paused: boolean): string {
  return paused ? "Play animations" : "Pause animations";
}

/** The page's one store. Module scope, so it survives navigation between pages. */
export const motionPause = createMotionPauseStore(() =>
  typeof window === "undefined" ? null : window.sessionStorage,
);
