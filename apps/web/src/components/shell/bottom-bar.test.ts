import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BOTTOM_BAR_INSET_VAR,
  bottomBarInset,
  bottomBarRef,
  createBottomBarRegistry,
} from "./bottom-bar";

afterEach(() => vi.unstubAllGlobals());

describe("bottomBarInset", () => {
  it("clears a bar at the bottom, including the space the page leaves under it", () => {
    expect(bottomBarInset(900, 805)).toBe(95);
    expect(bottomBarInset(900, 735.5)).toBe(165);
  });

  it("leaves the dock in its corner when the bar is out of view or high on a short page", () => {
    expect(bottomBarInset(900, 960)).toBe(0);
    expect(bottomBarInset(900, 300)).toBe(0);
  });
});

describe("bottomBarRef", () => {
  it("publishes the inset, follows a scroll, and clears it on unmount", () => {
    const vars = new Map<string, string>();
    vi.stubGlobal("document", {
      documentElement: {
        style: {
          setProperty: (name: string, value: string) => vars.set(name, value),
          removeProperty: (name: string) => vars.delete(name),
        },
      },
    });
    const view = Object.assign(new EventTarget(), { innerHeight: 900 });
    vi.stubGlobal("window", view);
    const disconnect = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private callback: () => void) {}
        observe() {
          this.callback();
        }
        disconnect = disconnect;
      },
    );
    let top = 832;
    const bar = { parentElement: null, getBoundingClientRect: () => ({ top }) };

    const cleanup = bottomBarRef(bar as unknown as HTMLElement);
    expect(vars.get(BOTTOM_BAR_INSET_VAR)).toBe("68px");

    top = 736;
    view.dispatchEvent(new Event("scroll"));
    expect(vars.get(BOTTOM_BAR_INSET_VAR)).toBe("164px");

    cleanup?.();
    view.dispatchEvent(new Event("scroll"));
    expect(vars.has(BOTTOM_BAR_INSET_VAR)).toBe(false);
    expect(disconnect).toHaveBeenCalledOnce();
  });
});

describe("createBottomBarRegistry", () => {
  it("reads the newest bar, and falls back to the one under it when that leaves", () => {
    const applied: Array<number | null> = [];
    const registry = createBottomBarRegistry((inset) => applied.push(inset));
    const leavePage = registry.mount(() => 69);
    const leaveDialog = registry.mount(() => 146);
    expect(applied.at(-1)).toBe(146);
    // Closing Settings over a dirty form: the page's bar must be cleared again.
    leaveDialog();
    expect(applied.at(-1)).toBe(69);
    leavePage();
    expect(applied.at(-1)).toBeNull();
  });
});
