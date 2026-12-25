/**
 * When each block of a page starts its entrance. The gap shrinks as the count
 * grows so a long page never takes longer than `MAX_SPAN_MS` to finish
 * arriving: past that, the last block reads as late rather than as part of
 * one entrance.
 *
 * Short on purpose. The page is already in the document when the entrance
 * starts, so every millisecond here is added to the navigation: at 700 ms per
 * block over an 800 ms span a page was whole more than a second after a click
 * the router had answered in 70 ms.
 */
export const REVEAL_DURATION_MS = 200;
export const MAX_BLOCKS = 12;
const STEP_MS = 20;
const MAX_SPAN_MS = 80;

export function revealDelays(count: number, reduce: boolean): number[] {
  const n = Math.max(0, Math.min(count, MAX_BLOCKS));
  if (n === 0) return [];
  // Reduced motion keeps the order but compresses it: a fade, not a cascade.
  const step = reduce ? 10 : Math.min(STEP_MS, MAX_SPAN_MS / Math.max(1, n - 1));
  return Array.from({ length: n }, (_, i) => Math.round(i * step));
}
