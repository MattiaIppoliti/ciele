import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  COMPACT_CARDS,
  COMPACT_CLASSES,
  COMPACT_FOOTPRINT,
  collapsesOnOutsidePress,
  stackPressTracker,
} from "./notification-stack-compact";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

describe("the notification stack's compact form", () => {
  it("only ever changes the stack below sm", () => {
    for (const classes of COMPACT_CLASSES) {
      for (const name of classes.split(/\s+/)) {
        expect(name, name).toMatch(/^max-sm:/);
      }
    }
  });

  it("drops the resting card's footprint, and keeps the cards a box to travel from", () => {
    expect(COMPACT_FOOTPRINT).toBe("max-sm:hidden");
    expect(COMPACT_CARDS.split(/\s+/)).toContain("max-sm:h-0");
    // An undisplayed card has no box, so it would fly in from the page corner.
    expect(COMPACT_CARDS.split(/\s+/)).not.toContain("max-sm:hidden");
  });

  it("is applied only while the stack is at rest, so a tap opens the full stack", () => {
    const stack = read("./notification-stack.tsx");
    expect(stack).toContain("const compact = compactBelowSm && !isExpanded;");
    // Every compact class rides that one condition.
    const uses = stack.match(/COMPACT_[A-Z]+/g) ?? [];
    const applied = stack.match(/compact && COMPACT_[A-Z]+/g) ?? [];
    // Each constant is named once in the import and once where it is applied.
    expect(applied.length).toBe(COMPACT_CLASSES.length);
    expect(uses.length).toBe(applied.length * 2);
  });

  it("is what the console's corner banner asks for", () => {
    expect(read("../notifications/notification-center.tsx")).toMatch(
      /<NotificationStack[\s\S]*?compactBelowSm[\s\S]*?\/>/,
    );
  });

  it("leaves the dock's insets alone", () => {
    const dock = read("../notifications/notification-dock.tsx");
    expect(dock).toContain("var(--bottom-bar-inset)");
    expect(dock).toContain("md:[transform:translateX(calc(var(--right-rail-width)*-1))]");
    expect(dock).not.toContain("max-sm:");
  });
});

describe("collapsing on a press outside the stack", () => {
  it("collapses an open stack where there is no hover", () => {
    expect(collapsesOnOutsidePress({ expanded: true, canHover: false })).toBe(true);
  });

  it("leaves a mouse to hover and blur", () => {
    expect(collapsesOnOutsidePress({ expanded: true, canHover: true })).toBe(false);
  });

  it("has nothing to do while the stack is at rest", () => {
    expect(collapsesOnOutsidePress({ expanded: false, canHover: false })).toBe(false);
  });
});

describe("a press on the stack", () => {
  it("opens a resting stack on the first tap, though focus opened it before the click", () => {
    const press = stackPressTracker();
    // One tap: pointer down on the resting count, focus expands it, click.
    press.pointerDown(false);
    expect(press.click(true)).toBe("expand");
    // The second tap lands on the open stack.
    press.pointerDown(true);
    expect(press.click(true)).toBe("view-all");
  });

  it("answers the keyboard, which opened the stack by reaching it", () => {
    const press = stackPressTracker();
    expect(press.click(true)).toBe("view-all");
    // A touch that scrolled the page left no click behind it.
    press.pointerDown(false);
    press.keyDown();
    expect(press.click(true)).toBe("view-all");
    expect(press.click(false)).toBe("expand");
  });

  it("does nothing on the click that ends a swipe", () => {
    const press = stackPressTracker();
    press.pointerDown(true);
    press.drag();
    expect(press.click(true)).toBe("none");
    press.pointerDown(true);
    expect(press.click(true)).toBe("view-all");
  });

  it("is what the stack reports its own events to", () => {
    const stack = read("./notification-stack.tsx");
    expect(stack).toContain("onPointerDown={() => press.pointerDown(isExpanded)}");
    expect(stack).toContain("press.click(isExpanded)");
    expect(stack).toContain("press.keyDown()");
  });
});
