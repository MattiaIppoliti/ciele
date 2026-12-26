import type { Tone } from "@/lib/work/work-format";

/**
 * A finished Task's chip on the Calendar.
 *
 * It used to be the whole chip at 55% opacity. That faded the title to 4.1:1
 * on its tone, and the assignee's initials inside it to 2.3:1 (3.4:1 in the
 * dark theme), because an element's opacity fades everything in it. So the
 * fade is now two colours instead of one opacity: the fill keeps the 55%,
 * the title takes 65% of the ink, and the avatar and the status glyph are
 * left alone. The ratios are computed in `app/globals-contrast.test.ts`.
 *
 * The classes are spelt out whole so Tailwind sees them; the test holds them
 * to the two numbers.
 */
export const DONE_FILL_PERCENT = 55;
export const DONE_INK_PERCENT = 65;

export const DONE_CHIP_INK = "text-foreground/65";

export const DONE_CHIP_FILL: Record<Tone, string> = {
  gray: "bg-tone-gray/55",
  blue: "bg-tone-blue/55",
  green: "bg-tone-green/55",
  amber: "bg-tone-amber/55",
  red: "bg-tone-red/55",
  purple: "bg-tone-purple/55",
};
