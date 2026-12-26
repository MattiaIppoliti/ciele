import { afterEach, describe, expect, it, vi } from "vitest";
import { prefersReducedMotion, subscribeReducedMotion } from "./reduced-motion";

const view = (device: boolean, motion?: string) =>
  ({ matchMedia: () => ({ matches: device }), document: { documentElement: { dataset: { motion } } } }) as unknown as Window;

describe("reduced motion", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is on for the device setting or the page's switch, and off on the server", () => {
    expect(prefersReducedMotion(view(false))).toBe(false);
    expect(prefersReducedMotion(view(true))).toBe(true);
    expect(prefersReducedMotion(view(false, "reduce"))).toBe(true);
    expect(prefersReducedMotion()).toBe(false);
  });

  it("shares one listener and one observer, and releases both", () => {
    const media = { addEventListener: vi.fn(), removeEventListener: vi.fn() };
    const observe = vi.fn();
    const disconnect = vi.fn();
    vi.stubGlobal("window", { matchMedia: () => media });
    vi.stubGlobal("document", { documentElement: {} });
    vi.stubGlobal("MutationObserver", class { observe = observe; disconnect = disconnect; });
    const stop = [subscribeReducedMotion(() => {}), subscribeReducedMotion(() => {})];
    expect(media.addEventListener).toHaveBeenCalledOnce();
    expect(observe).toHaveBeenCalledOnce();
    stop[0]!();
    expect(disconnect).not.toHaveBeenCalled();
    stop[1]!();
    expect(disconnect).toHaveBeenCalledOnce();
    expect(media.removeEventListener).toHaveBeenCalledOnce();
  });
});
