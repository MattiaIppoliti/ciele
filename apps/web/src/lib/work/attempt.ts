import { isStaleBundleError } from "@/lib/stale-bundle";

/**
 * A work action that never answered. The work actions return `{ ok: false,
 * error }` for a refusal, but a dropped connection or a 500 is a throw, and a
 * throw inside a transition replaces the whole page with the root error
 * boundary: one failed checkbox cost the Member the view they were working in.
 * `attempt` turns that throw into the refusal every call site already shows as
 * a toast, so the optimistic change snaps back and the page stays.
 *
 * Two throws still travel: a server action's `redirect()` (the router has to
 * see it) and a stale bundle (the root boundary reloads the tab once for it).
 */
export const REQUEST_FAILED = "That request did not go through. Trying again usually works.";

export async function attempt<T extends { ok: boolean }>(
  run: () => Promise<T>
): Promise<T | { ok: false; error: string }> {
  try {
    return await run();
  } catch (error) {
    if (isNextSignal(error) || isStaleBundleError(error as { name?: string; message?: string })) throw error;
    return { ok: false, error: REQUEST_FAILED };
  }
}

/** Next's own control-flow throws (`NEXT_REDIRECT`, `NEXT_NOT_FOUND`, …). */
function isNextSignal(error: unknown): boolean {
  const digest = (error as { digest?: unknown } | null)?.digest;
  return typeof digest === "string" && digest.startsWith("NEXT_");
}
