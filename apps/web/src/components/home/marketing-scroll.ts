/* Marketing pages scroll inside `.home-scene`, so the browser and Next, which
   only restore window scroll, bring a visitor who presses Back to the top.
   This remembers where each page was left and gives it back on Back/Forward
   only: a followed link still opens at the top.

   One position per path, not per history entry: the last visit to a page wins. */
export function createScrollMemory() {
  const saved = new Map<string, number>();
  let popped: string | null = null;

  return {
    save(path: string, top: number) {
      saved.set(path, top);
    },
    /** Back or Forward just landed on `path`. */
    markPopped(path: string) {
      popped = path;
    },
    /** The position to restore now that `path` is on screen, if there is one. */
    take(path: string): number | null {
      const wasPopped = popped === path;
      popped = null;
      return wasPopped ? (saved.get(path) || null) : null;
    },
  };
}

type Scroller = Pick<HTMLElement, "scrollTop" | "scrollHeight" | "clientHeight">;

/* How long to wait for a page that is still showing its `loading.tsx`. */
const GIVE_UP_FRAMES = 120;

/**
 * Scroll to `top` as soon as the page is tall enough to reach it. Returns a
 * cancel function, so a visitor who scrolls first is not pulled away.
 */
export function restoreScroll(scroller: Scroller, top: number): () => void {
  let raf = 0;
  let frames = 0;
  const attempt = () => {
    if (scroller.scrollHeight - scroller.clientHeight >= top) {
      scroller.scrollTop = top;
    } else if (frames++ < GIVE_UP_FRAMES) {
      raf = requestAnimationFrame(attempt);
    }
  };
  attempt();
  return () => cancelAnimationFrame(raf);
}
