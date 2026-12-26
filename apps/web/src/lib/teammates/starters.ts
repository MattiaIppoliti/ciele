/** What gets saved of the Starter rows: the ones with something in them, in order. */
export function filledStarters(rows: readonly string[]): string[] {
  return rows.map((row) => row.trim()).filter(Boolean);
}
