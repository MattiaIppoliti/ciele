import { describe, expect, it } from "vitest";
import { shouldAnimate } from "./use-in-viewport";

describe("shouldAnimate", () => {
  it("runs only when visible and reduced-motion is off", () => {
    expect(shouldAnimate({ visible: true, reducedMotion: false })).toBe(true);
  });

  it("pauses when off screen", () => {
    expect(shouldAnimate({ visible: false, reducedMotion: false })).toBe(false);
  });

  it("pauses when reduced-motion is on, even if visible", () => {
    expect(shouldAnimate({ visible: true, reducedMotion: true })).toBe(false);
  });

  it("pauses when the Visitor pressed the pause control, even if visible", () => {
    expect(
      shouldAnimate({ visible: true, reducedMotion: false, paused: true }),
    ).toBe(false);
  });

  it("runs again once the Visitor presses play", () => {
    expect(
      shouldAnimate({ visible: true, reducedMotion: false, paused: false }),
    ).toBe(true);
  });

  it("stays still under reduced motion whatever the pause control says", () => {
    expect(
      shouldAnimate({ visible: true, reducedMotion: true, paused: false }),
    ).toBe(false);
  });

  it("pauses when both off screen and reduced-motion", () => {
    expect(shouldAnimate({ visible: false, reducedMotion: true })).toBe(false);
  });
});
