import { afterEach, describe, expect, it, vi } from "vitest";
import { filterHref, filtersFromSearchParams, replaceFilterParams, whenFiltersSettle, withFilterParams } from "./url-state";

const DEFAULTS = { from: "2026-08-27", to: "2026-09-26", feedback: "", q: "" };

describe("withFilterParams", () => {
  it("writes only the values that differ from the defaults", () => {
    const params = withFilterParams(
      new URLSearchParams(),
      { ...DEFAULTS, feedback: "down", q: "refund" },
      DEFAULTS,
    );
    expect(params.toString()).toBe("feedback=down&q=refund");
  });

  it("drops a filter that went back to its default", () => {
    const params = withFilterParams(
      new URLSearchParams("feedback=down"),
      DEFAULTS,
      DEFAULTS,
    );
    expect(params.toString()).toBe("");
  });

  it("keeps parameters that are not filters", () => {
    const params = withFilterParams(
      new URLSearchParams("conversation=c1"),
      { ...DEFAULTS, feedback: "up" },
      DEFAULTS,
    );
    expect(params.get("conversation")).toBe("c1");
    expect(params.get("feedback")).toBe("up");
  });
});

describe("filtersFromSearchParams", () => {
  it("overlays the URL on the defaults", () => {
    const filters = filtersFromSearchParams(
      new URLSearchParams("feedback=down&from=2026-01-01"),
      DEFAULTS,
    );
    expect(filters).toEqual({ ...DEFAULTS, feedback: "down", from: "2026-01-01" });
  });

  it("ignores unknown keys", () => {
    const filters = filtersFromSearchParams(
      new URLSearchParams("evil=1"),
      DEFAULTS,
    );
    expect(filters).toEqual(DEFAULTS);
  });

  it("falls back to the default for a value outside the allowed set", () => {
    const filters = filtersFromSearchParams(
      new URLSearchParams("feedback=sideways"),
      DEFAULTS,
      { feedback: ["", "up", "down"] },
    );
    expect(filters.feedback).toBe("");
  });

  it("accepts a Next.js searchParams record, taking the first of a repeated key", () => {
    const filters = filtersFromSearchParams(
      { feedback: ["down", "up"], q: "refund" },
      DEFAULTS,
    );
    expect(filters.feedback).toBe("down");
    expect(filters.q).toBe("refund");
  });

  it("round-trips through withFilterParams", () => {
    const chosen = { ...DEFAULTS, feedback: "up", q: "late order" };
    const params = withFilterParams(new URLSearchParams(), chosen, DEFAULTS);
    expect(filtersFromSearchParams(params, DEFAULTS)).toEqual(chosen);
  });
});

describe("filterHref", () => {
  it("is the current address with the filters in it, to navigate to", () => {
    const here = { pathname: "/improvements", search: "?open=i1&feedback=up", hash: "#top" };
    expect(filterHref(here, { ...DEFAULTS, q: "refund" }, DEFAULTS)).toBe("/improvements?open=i1&q=refund#top");
    expect(filterHref({ ...here, search: "?q=x" }, DEFAULTS, DEFAULTS)).toBe("/improvements#top");
  });
});

describe("replaceFilterParams", () => {
  afterEach(() => vi.unstubAllGlobals());

  function page(search: string) {
    // The router's own entry: the marker is what makes Next skip a history call.
    const state = { __NA: true };
    const replaceState = vi.fn();
    vi.stubGlobal("window", {
      location: { pathname: "/inbox", search, hash: "#top" },
      history: { state, replaceState },
    });
    return { state, replaceState };
  }

  it("writes the changed filters and keeps the other parameters and the hash", () => {
    const { replaceState } = page("?conversation=c1");
    replaceFilterParams({ ...DEFAULTS, feedback: "down" }, DEFAULTS);
    expect(replaceState).toHaveBeenCalledOnce();
    expect(replaceState.mock.calls[0][2]).toBe("/inbox?conversation=c1&feedback=down#top");
  });

  it("hands the router's own state back, so the router does not follow the write", () => {
    // Pinned because callers are built on it: they keep the value in their own
    // state, and Inbox and Assistants write on every keystroke of a search. A
    // null state would make each write a router transition and a second
    // history call. Change it together with those callers, not alone.
    const { state, replaceState } = page("");
    replaceFilterParams({ ...DEFAULTS, q: "refund" }, DEFAULTS);
    expect(replaceState.mock.calls[0][0]).toBe(state);
  });

  it("makes no history call when the address already says it", () => {
    const { replaceState } = page("?q=refund");
    replaceFilterParams({ ...DEFAULTS, q: "refund" }, DEFAULTS);
    expect(replaceState).not.toHaveBeenCalled();
  });
});

describe("whenFiltersSettle", () => {
  afterEach(() => vi.useRealTimers());

  it("writes once the filters are still, and never after the cancel", () => {
    vi.useFakeTimers();
    const write = vi.fn();
    whenFiltersSettle(write, new EventTarget())();
    vi.advanceTimersByTime(300);
    expect(write).not.toHaveBeenCalled();
    whenFiltersSettle(write, new EventTarget());
    vi.advanceTimersByTime(300);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("writes before a click, so the navigation the click starts is the last one", () => {
    vi.useFakeTimers();
    const page = new EventTarget();
    const order: string[] = [];
    whenFiltersSettle(() => order.push("filters"), page);
    page.addEventListener("click", () => order.push("link"));
    page.dispatchEvent(new Event("click"));
    page.dispatchEvent(new Event("click"));
    vi.advanceTimersByTime(300);
    expect(order).toEqual(["filters", "link", "link"]);
  });
});
