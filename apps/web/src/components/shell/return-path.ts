import { isSettingsPath } from "@/components/settings/settings-nav";

/**
 * Where "Back to app" goes: the console page open before Settings, kept for
 * the tab's life in session storage.
 */
const RETURN_KEY = "ciele-return-path";

/** A stored path is only used when it is a console path outside Settings. */
export function safeReturnPath(value: string | null): string | null {
  if (!value || !value.startsWith("/") || /^\/[/\\]/.test(value)) return null;
  const url = new URL(value, "https://console.invalid");
  if (isSettingsPath(url.pathname)) return null;
  // The phone menu's own state, not a page.
  if (url.searchParams.get("navigation") === "home") url.searchParams.delete("navigation");
  return url.pathname + url.search;
}

export function rememberReturnPath(path: string): void {
  const safe = safeReturnPath(path);
  if (!safe) return;
  try {
    window.sessionStorage.setItem(RETURN_KEY, safe);
  } catch {
    /* storage blocked: Back to app falls back to the first page */
  }
}

export function readReturnPath(): string | null {
  try {
    return safeReturnPath(window.sessionStorage.getItem(RETURN_KEY));
  } catch {
    return null;
  }
}

export function forgetReturnPath(): void {
  try {
    window.sessionStorage.removeItem(RETURN_KEY);
  } catch {
    /* storage blocked: nothing was kept */
  }
}
