import type { ThreadPreference } from "@agent-hub/core";

/**
 * The signed-in Member's archived and flagged threads, as the console shell
 * reads them on the Inbox and Teammates pages.
 *
 * A request to a route handler, not a Server Action: the provider that asks is
 * in the shell, it asks on mount, and an action in flight while a page is
 * still streaming is what `lib/operator-presence.ts` describes.
 */
export const THREAD_PREFERENCES_PATH = "/api/thread-preferences";

const isPreference = (row: unknown): row is ThreadPreference => {
  if (!row || typeof row !== "object") return false;
  const { id, action, conversationId, channelId } = row as Record<string, unknown>;
  return (
    typeof id === "string" &&
    (action === "archive" || action === "flag") &&
    (typeof conversationId === "string" || conversationId === null) &&
    (typeof channelId === "string" || channelId === null)
  );
};

/** Throws when the read did not happen, so the caller can say so. */
export async function readThreadPreferences(
  signal?: AbortSignal,
  request: typeof fetch = fetch
): Promise<ThreadPreference[]> {
  const response = await request(THREAD_PREFERENCES_PATH, {
    credentials: "same-origin",
    cache: "no-store",
    redirect: "manual",
    signal,
  });
  if (!response.ok) throw new Error(`Thread preferences answered ${response.status}`);
  const body: unknown = await response.json();
  const rows = (body as { preferences?: unknown } | null)?.preferences;
  if (!Array.isArray(rows) || !rows.every(isPreference)) throw new Error("Thread preferences answered an unknown shape");
  return rows;
}
