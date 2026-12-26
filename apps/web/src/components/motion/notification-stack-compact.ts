/**
 * The notification stack's resting form below `sm`: the count and its label,
 * with no card. On a phone the resting card covered the bottom third of every
 * page until it was dismissed.
 *
 * Every class here is a `max-sm:` variant, so the breakpoint is the
 * stylesheet's and the server render is already the right size. The component
 * applies them only while the stack is at rest, which is what makes a tap the
 * way back to the full stack.
 */

/** As wide as the count row, at the dock's right edge. */
export const COMPACT_ROOT = "max-sm:w-fit";

/**
 * The invisible first card that gives the full stack its footprint. Gone here,
 * because the count row is the footprint.
 */
export const COMPACT_FOOTPRINT = "max-sm:hidden";

/**
 * The shell normally hangs from the bottom of that footprint. With no
 * footprint it is in the flow, so the stack is exactly as wide as its label,
 * whatever the label rolls to.
 */
export const COMPACT_SHELL = "max-sm:relative max-sm:p-1.5";

/**
 * The cards themselves. Collapsed to no height rather than `display: none`:
 * they keep a real box, so they travel out of the count row when the stack
 * opens, where an undisplayed box would start from the page's corner. A zero
 * width that then fills its container keeps their text out of the stack's
 * own width.
 */
export const COMPACT_CARDS =
  "max-sm:invisible max-sm:h-0 max-sm:w-0 max-sm:min-w-full max-sm:overflow-hidden max-sm:pb-0";

/** The count row sits flush once no card is above it. */
export const COMPACT_FOOTER = "max-sm:mt-0 max-sm:pr-2.5";

/**
 * The dismiss control overhangs the stack's corner, and on a touch screen it
 * is as tall as the count row, so at rest it sat on the label. It comes back
 * with the open stack; a swipe to the right still dismisses from here.
 */
export const COMPACT_CLOSE = "max-sm:hidden";

/** Every compact class, for the test that holds them to the breakpoint. */
export const COMPACT_CLASSES = [
  COMPACT_ROOT,
  COMPACT_CLOSE,
  COMPACT_FOOTPRINT,
  COMPACT_SHELL,
  COMPACT_CARDS,
  COMPACT_FOOTER,
] as const;

/**
 * Whether a press outside the stack collapses it. Only where there is no
 * hover: with a mouse, leaving the stack already collapses it, and a click
 * elsewhere blurs it.
 */
export function collapsesOnOutsidePress({
  expanded,
  canHover,
}: {
  expanded: boolean;
  canHover: boolean;
}): boolean {
  return expanded && !canHover;
}

export type StackPress = "none" | "expand" | "view-all";

/**
 * What a press on the stack does. A tap focuses the button before it clicks
 * it, and focus opens the stack: read at the click alone, the first tap on a
 * resting stack is indistinguishable from a press on an open one, and it went
 * to "View all", which dismisses notifications nobody had seen. So the state
 * the stack was in when the pointer went down decides. A key press has no
 * pointer, and there the state at the click is the right one: the stack has
 * been open since focus reached it.
 */
export function stackPressTracker() {
  let openAtPointerDown: boolean | null = null;
  let dragged = false;
  return {
    pointerDown(expanded: boolean) {
      openAtPointerDown = expanded;
      dragged = false;
    },
    /** The press became a swipe: the click that ends it is not a press. */
    drag() {
      dragged = true;
    },
    keyDown() {
      openAtPointerDown = null;
    },
    /** True once for the click that ends a swipe. */
    endDrag(): boolean {
      const was = dragged;
      dragged = false;
      return was;
    },
    click(expanded: boolean): StackPress {
      const open = openAtPointerDown ?? expanded;
      openAtPointerDown = null;
      if (this.endDrag()) return "none";
      return open ? "view-all" : "expand";
    },
  };
}
