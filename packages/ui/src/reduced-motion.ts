import { useSyncExternalStore } from "react";

/**
 * Whether to reduce motion: the device asks for it, or the page carries
 * `<html data-motion="reduce">`, the console's own switch. Where that choice
 * is stored is the app's business; an app that never sets the attribute gets
 * the device setting alone.
 *
 * `useReducedMotion` from `motion/react` is not a substitute: it reads the
 * device once, at mount.
 */
const QUERY = "(prefers-reduced-motion: reduce)";

export function prefersReducedMotion(
  view: Window | undefined = typeof window === "undefined" ? undefined : window
): boolean {
  if (!view) return false;
  return view.document?.documentElement?.dataset?.motion === "reduce" || Boolean(view.matchMedia?.(QUERY).matches);
}

const listeners = new Set<() => void>();
let release: (() => void) | null = null;

/** One media listener and one observer, however many components ask. */
export function subscribeReducedMotion(listener: () => void): () => void {
  listeners.add(listener);
  if (!release && typeof window !== "undefined") {
    const notify = () => listeners.forEach((each) => each());
    const media = window.matchMedia(QUERY);
    media.addEventListener("change", notify);
    const observer = new MutationObserver(notify);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-motion"] });
    release = () => {
      media.removeEventListener("change", notify);
      observer.disconnect();
      release = null;
    };
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) release?.();
  };
}

const snapshot = () => prefersReducedMotion();
const serverSnapshot = () => false;

/**
 * The live answer for a component. False on the server and on the hydrating
 * render: code that starts an animation from a first layout effect asks
 * `prefersReducedMotion()` instead.
 */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReducedMotion, snapshot, serverSnapshot);
}
