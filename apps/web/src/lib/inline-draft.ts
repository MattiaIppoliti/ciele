/**
 * Whether an inline draft (a Guardrail or a Goal being typed in its row) holds
 * anything its starting point does not, which is what the unsaved changes
 * guard asks before a link takes the page away. The starting point is the
 * stored item for an edit, and the empty form for a new one, so a row opened
 * and left untouched never asks.
 */
export function draftChanged<T>(draft: T, original: T): boolean {
  return JSON.stringify(draft) !== JSON.stringify(original);
}
