"use client";

import { useCallback, useEffect, useRef, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { ConfirmDeleteRequest } from "@/components/ui/confirm-delete-modal";
import { isPlainClick } from "@/lib/plain-click";

/**
 * The guard a form with unsaved edits puts on every way out.
 *
 * Three parts, because the browser and the app offer different hooks. A reload
 * or a closed tab gets the browser's own "Leave site?" prompt, which is all a
 * page may show there. Cancel, Escape, a backdrop click or a breadcrumb gets
 * the in-app "Discard your changes?" confirm through `leave(go)`. A link the
 * form does not own (the sidebar, the top bar, the SETUP rail) gets the same
 * confirm: the App Router exposes no navigation-blocking hook, so while the
 * form is dirty a capture-phase listener takes a click on an in-app link that
 * would leave the page before `next/link` sees it. Navigation from code asks
 * through {@link guardNavigation}, and a way out that is not a URL (switching
 * Organization) through {@link guardLeave}. The browser's Back and Forward
 * buttons are not intercepted, on purpose: the App Router has no hook for
 * them, and holding one back means planting history entries, which changes
 * what Back does on every page.
 */
export function useUnsavedChanges(options: {
  /** True while anything differs from what was loaded. */
  dirty: boolean;
  /**
   * The form's `confirmDelete` (`useConfirmDelete`), for the in-app confirm.
   * Without it `leave` goes straight away, no link is held back, and only the
   * browser prompt guards.
   */
  confirmDelete?: (request: ConfirmDeleteRequest) => void;
  /** What the confirm says is unsaved: "The edits to this channel are not saved yet." */
  description?: ReactNode;
  /**
   * While a save is in flight, leaving does not ask: the edits are on their
   * way. A surface that must not close mid-save at all, because closing would
   * hide whether the save landed, checks its pending flag before `leave`
   * instead.
   */
  saving?: boolean;
}): { leave: (go: () => void) => void } {
  const { dirty, confirmDelete, description, saving = false } = options;

  useEffect(() => {
    if (!dirty) return;
    return warnBeforeUnload(window);
  }, [dirty]);

  const leave = useCallback(
    (go: () => void) => {
      if (!dirty || saving || !confirmDelete) {
        go();
        return;
      }
      confirmDelete(discardChangesRequest(description, go));
    },
    [dirty, saving, confirmDelete, description],
  );

  // Links and code outside the form read the newest `leave` at click time, so
  // a keystroke that changes `description` does not re-register anything.
  const router = useRouter();
  const leaveRef = useRef(leave);
  useEffect(() => {
    leaveRef.current = leave;
  });
  const guarding = dirty && !saving && Boolean(confirmDelete);
  useEffect(() => {
    if (!guarding) return;
    const guard: NavigationGuard = (go) => leaveRef.current(go);
    const onClick = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      const href = leavingHref(event, target?.closest<HTMLAnchorElement>("a[href]") ?? null, window.location);
      if (!href) return;
      // Before `next/link` and any handler on the link: the confirm decides.
      event.preventDefault();
      event.stopPropagation();
      guard(() => router.push(href));
    };
    const release = registerNavigationGuard(guard);
    document.addEventListener("click", onClick, true);
    return () => {
      release();
      document.removeEventListener("click", onClick, true);
    };
  }, [guarding, router]);

  return { leave };
}

type NavigationGuard = (go: () => void) => void;

/** The dirty forms on screen that can ask, oldest first. */
const navigationGuards = new Set<NavigationGuard>();

/**
 * Puts a dirty form's guard where code outside it can ask, until the returned
 * function is called. The hook is the one caller; exported so the registry's
 * rule (the newest form asks) is tested without a component.
 */
export function registerNavigationGuard(guard: NavigationGuard): () => void {
  navigationGuards.add(guard);
  return () => {
    navigationGuards.delete(guard);
  };
}

/**
 * Leave the page from code when leaving is not a URL: switching Organization
 * reloads every page's data under the form. A form with unsaved edits asks
 * first, otherwise `go` runs now.
 */
export function guardLeave(go: () => void): void {
  const guard = Array.from(navigationGuards).pop();
  if (guard) guard(go);
  else go();
}

/**
 * Navigate to `href` from code (the Find palette, a keyboard shortcut, a
 * command that opens another page) the way a link click does: a form with
 * unsaved edits asks first, otherwise `go` runs now. Moving within the page
 * (a query, a hash) unmounts nothing, so it never asks.
 */
export function guardNavigation(href: string, go: () => void): void {
  if (new URL(href, window.location.href).pathname === window.location.pathname) go();
  else guardLeave(go);
}

/** What {@link leavingHref} reads from a click. */
type LinkClick = Parameters<typeof isPlainClick>[0] & { defaultPrevented: boolean };
/** What it reads from the link under it; `href` is the resolved URL. */
type LinkLike = { href: unknown; target?: string | null; hasAttribute(name: string): boolean };

/**
 * Where a click would take the app, as a path to push, when it is a plain
 * click on an in-app link that leaves the current page; otherwise null. A
 * modified click, a new tab, a download, another origin and an API route are
 * the browser's, and a link that stays on the same path (a query or a hash)
 * does not unmount the form.
 */
export function leavingHref(
  click: LinkClick,
  link: LinkLike | null,
  here: { origin: string; pathname: string },
): string | null {
  if (click.defaultPrevented || !isPlainClick(click)) return null;
  if (!link || typeof link.href !== "string" || link.hasAttribute("download")) return null;
  if (link.target && link.target !== "_self") return null;
  let url: URL;
  try {
    url = new URL(link.href, here.origin);
  } catch {
    return null;
  }
  if (url.origin !== here.origin || url.pathname === here.pathname) return null;
  if (url.pathname.startsWith("/api/")) return null;
  return url.pathname + url.search + url.hash;
}

/**
 * Ask the browser to prompt before the page unloads, until the returned
 * function is called. `preventDefault` is the whole modern contract; a custom
 * message has not been shown by any browser for years.
 */
export function warnBeforeUnload(target: Pick<EventTarget, "addEventListener" | "removeEventListener">): () => void {
  const warn = (event: Event) => event.preventDefault();
  target.addEventListener("beforeunload", warn);
  return () => target.removeEventListener("beforeunload", warn);
}

/** The one wording every form's discard confirm uses. */
export function discardChangesRequest(
  description: ReactNode,
  go: () => void,
): ConfirmDeleteRequest {
  return {
    title: "Discard your changes?",
    description: description ?? "Your edits are not saved yet.",
    confirmLabel: "Discard changes",
    onConfirm: go,
  };
}
