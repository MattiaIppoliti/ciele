"use client";

/**
 * How far the page's sticky action bar (Save, Create flow) reaches up from the
 * bottom of the viewport, published as a CSS custom property on `<html>`, the
 * same seam `right-rail.ts` uses. The notification dock adds it to its bottom
 * inset, so an active Alert never covers the button that saves the page.
 *
 * `globals.css` declares the neutral default, so a page without a bar needs no
 * publisher. A page shows one bar, but Settings opens as a dialog over the
 * page and can mount a second one, so the bars are kept in mount order and the
 * newest one speaks; when it leaves, the one under it speaks again.
 */
export const BOTTOM_BAR_INSET_VAR = "--bottom-bar-inset";

/**
 * The inset for a bar whose top edge is at `barTop`. A sticky bar on a short
 * page rests higher up; past the middle of the viewport the dock fits under it
 * and stays in its corner.
 */
export function bottomBarInset(viewportHeight: number, barTop: number): number {
  const inset = Math.ceil(viewportHeight - barTop);
  return inset > 0 && inset <= viewportHeight / 2 ? inset : 0;
}

/**
 * Which mounted bar the inset is read from. `apply` receives the newest bar's
 * measurement, or `null` once no bar is left.
 */
export function createBottomBarRegistry(apply: (inset: number | null) => void) {
  const bars: Array<() => number> = [];
  const publish = () => {
    const newest = bars[bars.length - 1];
    apply(newest ? newest() : null);
  };
  return {
    publish,
    mount(measure: () => number) {
      bars.push(measure);
      publish();
      return () => {
        const at = bars.indexOf(measure);
        if (at >= 0) bars.splice(at, 1);
        publish();
      };
    },
  };
}

let registry: ReturnType<typeof createBottomBarRegistry> | null = null;

/** The `ref` of a sticky bottom action bar. Module-level, so it is stable. */
export function bottomBarRef(bar: HTMLElement | null) {
  if (!bar) return;
  registry ??= createBottomBarRegistry((inset) => {
    const root = document.documentElement;
    if (inset === null) root.style.removeProperty(BOTTOM_BAR_INSET_VAR);
    else root.style.setProperty(BOTTOM_BAR_INSET_VAR, `${inset}px`);
  });
  const { publish } = registry;
  // Measured rather than declared: the bar wraps on a narrow screen, and it
  // rises with the end of the page as the page scrolls to it.
  const unmount = registry.mount(() =>
    bottomBarInset(window.innerHeight, bar.getBoundingClientRect().top),
  );
  const observer = new ResizeObserver(publish);
  observer.observe(bar);
  if (bar.parentElement) observer.observe(bar.parentElement);
  // Capture: the page scrolls inside the shell's panel, not the document.
  window.addEventListener("scroll", publish, { capture: true, passive: true });
  window.addEventListener("resize", publish);
  return () => {
    observer.disconnect();
    window.removeEventListener("scroll", publish, { capture: true });
    window.removeEventListener("resize", publish);
    unmount();
  };
}
