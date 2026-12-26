/**
 * The Tasks stacked on one day of the Calendar, as pointer targets.
 *
 * A chip is `h-5.5`: 22px by the scale, 20.2px at the console's 92% density.
 * That is under the 24px a pointer target needs (WCAG 2.5.8), so the chips
 * have to keep their distance instead: the rule lets a smaller target pass
 * when a 24px circle on its centre touches no other target's circle, which
 * for two stacked chips means their centres are 24px apart.
 *
 * `gap-0.75` in the month grid left the centres 23px apart, and `gap-1` in
 * the day's "more" list 23.9px. `gap-1.25` is 24.8px. The classes are spelt
 * out whole so Tailwind sees them.
 */
export const DAY_CHIP_HEIGHT = "h-5.5";
export const DAY_STACK_GAP = "gap-1.25";

/**
 * The Calendar's week: a list of days until its box is 48rem wide, then seven
 * columns. A phone's seven columns are 56px each, less than a card's own
 * content, so a Task spilled over the next day.
 */
export const WEEK_GRID = "grid-cols-1 auto-rows-max @3xl:grid-cols-7 @3xl:auto-rows-auto";

/** The console's root font size: 92% of the browser's 16px (`globals.css`). */
const CONSOLE_REM_PX = 16 * 0.92;

/** A spacing utility's length in pixels at the console's density (`gap-1.25` is 1.25 × 0.25rem). */
export function spacingPx(utility: string): number {
  const steps = Number(utility.slice(utility.lastIndexOf("-") + 1));
  if (!Number.isFinite(steps)) throw new Error(`Not a spacing utility: ${utility}`);
  return steps * 0.25 * CONSOLE_REM_PX;
}

/** How far apart the centres of two chips stacked with `gap` are. */
export function stackedCentreDistancePx(height: string, gap: string): number {
  return spacingPx(height) + spacingPx(gap);
}
