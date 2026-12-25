import type { LinkProps } from "next/link";

/**
 * How long a pointer or the focus rests on a link before its page is fetched.
 * Long enough that crossing a row does not ask for it, short enough to be over
 * well before a deliberate click (a hand takes 100 ms and up).
 */
export const INTENT_DWELL_MS = 40;

/**
 * The path worth fetching for a link, or null: not the page already open, not
 * a new tab (which cannot use this tab's cache), not another origin.
 * `current` is the open page's path and query. `aria-current` does not answer
 * that: the shell's Home tab carries it on every page of its half.
 */
export function warmHref(
  href: LinkProps["href"],
  current: string,
  target?: string
): string | null {
  if (typeof href !== "string" || !/^\/(?!\/)/.test(href)) return null;
  if (href === current || target === "_blank") return null;
  return href;
}
