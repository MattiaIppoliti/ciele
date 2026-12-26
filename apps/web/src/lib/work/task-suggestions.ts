import type { SuggestedTask } from "@ciele/ops";

/** What the Suggested tasks dialog asks the route to read. */
export type SuggestionSource =
  | { source: "conversation"; id: string }
  | { source: "project"; id: string }
  | { source: "improvement"; id: string }
  | { source: "meeting"; id: string }
  | { source: "text"; text: string; projectId?: string };

/** The operation's own limit on pasted text. */
export const MAX_SUGGESTION_TEXT = 20_000;

const FAILED = "Could not suggest tasks. Try again.";

export async function requestSuggestions(
  source: SuggestionSource,
  signal: AbortSignal
): Promise<{ ok: true; suggestions: SuggestedTask[] } | { ok: false; error: string }> {
  try {
    const response = await fetch("/api/work/suggestions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(source),
      signal,
    });
    // A gateway timeout answers HTML, not our JSON.
    const body = (await response.json().catch(() => null)) as { suggestions?: SuggestedTask[]; error?: string } | null;
    if (response.ok && body?.suggestions) return { ok: true, suggestions: body.suggestions };
    return { ok: false, error: body?.error ?? FAILED };
  } catch {
    return { ok: false, error: "Check your connection, then try again." };
  }
}
