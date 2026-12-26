import { describe, expect, it } from "vitest";
import { builtinRoleDefaults } from "@agent-hub/core";
import { GLOBAL_NAV, type NavAccess } from "@/components/shell/nav";
import {
  DASHBOARD_CARDS,
  dashboardDraft,
  dashboardReducer,
  parseDashboard,
  resolveDashboard,
  sameDashboard,
  tidyDashboard,
} from "./dashboard-cards";

const access = (key: Parameters<typeof builtinRoleDefaults>[0], tier: string = key): NavAccess => ({
  role: tier as NavAccess["role"],
  capabilities: builtinRoleDefaults(key),
});
const owner = access("owner");
const support = access("support_agent");
const ids = (prefs: Parameters<typeof resolveDashboard>[0], who: NavAccess) =>
  resolveDashboard(prefs, who).map(({ card }) => card.id);
const card = (id: string, size: "small" | "medium" | "large" = "small") => ({ id, size });

describe("reading a stored Dashboard", () => {
  it("answers the default for anything that is not a list of cards", () => {
    for (const raw of [null, undefined, "x", 3, [], {}, { cards: "alerts" }, { cards: null }]) {
      expect(parseDashboard(raw)).toBeNull();
    }
  });

  it("keeps an empty list, which is a choice", () => {
    expect(parseDashboard({ cards: [] })).toEqual({ cards: [] });
    expect(ids({ cards: [] }, owner)).toEqual([]);
    expect(ids(null, owner)).toHaveLength(DASHBOARD_CARDS.length);
  });

  it("drops garbage and duplicates, mends a size, keeps an unknown id", () => {
    const raw = { cards: [null, 4, { id: "" }, { id: "alerts", size: "huge" }, card("alerts", "large"), { id: "insights" }, card("from-later", "medium"), { id: "x".repeat(65) }] };
    expect(parseDashboard(raw)).toEqual({ cards: [card("alerts"), card("insights", "large"), card("from-later", "medium")] });
    expect(ids(parseDashboard(raw), owner)).toEqual(["alerts", "insights"]);
  });

  it("stops at 32 cards", () => {
    expect(parseDashboard({ cards: Array.from({ length: 33 }, (_, n) => card(`c${n}`)) })?.cards).toHaveLength(32);
  });
});

it("gives each card one id and a page of the sidebar", () => {
  expect(new Set(DASHBOARD_CARDS.map((entry) => entry.id)).size).toBe(DASHBOARD_CARDS.length);
  const pages = new Set(GLOBAL_NAV.map((item) => item.id));
  expect(DASHBOARD_CARDS.filter((entry) => !pages.has(entry.page))).toEqual([]);
});

it("shows each Role the cards of the pages it opens", () => {
  expect(ids(null, support)).toEqual(["waiting", "open", "late", "my-tasks"]);
  expect(ids(null, access("data_viewer", "viewer"))).toEqual(["insights", "satisfaction", "spend"]);
});

describe("arranging", () => {
  const start = dashboardDraft({ cards: [card("alerts"), card("spend", "medium"), card("open")] }, owner);

  it("turns a card on last, at its default size, and off", () => {
    const on = dashboardReducer(start, { type: "toggle", id: "insights", on: true });
    expect(on.shown.at(-1)).toEqual(card("insights", "large"));
    expect(dashboardReducer(on, { type: "toggle", id: "insights", on: false })).toEqual(start);
  });

  it("moves by one and stops at both ends", () => {
    const order = (id: string, delta: -1 | 1) => dashboardReducer(start, { type: "move", id, delta }).shown.map((entry) => entry.id);
    expect(order("spend", -1)).toEqual(["spend", "alerts", "open"]);
    expect(order("alerts", -1)).toEqual(["alerts", "spend", "open"]);
    expect(order("open", 1)).toEqual(["alerts", "spend", "open"]);
  });

  it("reorders by drag and resizes", () => {
    const next = dashboardReducer(start, { type: "reorder", order: ["open", "alerts", "spend"] });
    expect(dashboardReducer(next, { type: "size", id: "open", size: "large" }).shown).toEqual([card("open", "large"), card("alerts"), card("spend", "medium")]);
  });

  it("saves null after a reset, and for a layout put back to the default", () => {
    expect(tidyDashboard(dashboardReducer(start, { type: "reset", access: owner }), owner)).toBeNull();
    const twice = [1, -1].reduce(
      (draft, delta) => dashboardReducer(draft, { type: "move", id: "waiting", delta: delta as -1 | 1 }),
      dashboardDraft(null, owner)
    );
    expect(tidyDashboard(twice, owner)).toBeNull();
    expect(sameDashboard(twice, dashboardDraft(null, owner), owner)).toBe(true);
  });

  it("keeps the slot of a card this person cannot see, and an unknown one", () => {
    const stored = { cards: [card("spend", "large"), card("open"), card("from-later"), card("waiting")] };
    const draft = dashboardDraft(stored, support);
    expect(draft.shown.map((entry) => entry.id)).toEqual(["open", "waiting"]);
    const moved = dashboardReducer(draft, { type: "move", id: "waiting", delta: -1 });
    expect(tidyDashboard(moved, support)).toEqual({ cards: [card("spend", "large"), card("waiting"), card("from-later"), card("open")] });
    const off = dashboardReducer(draft, { type: "toggle", id: "open", on: false });
    expect(tidyDashboard(off, support)).toEqual({ cards: [card("spend", "large"), card("waiting"), card("from-later")] });
  });

  it("tells an emptied Dashboard from the default", () => {
    const empty = dashboardReducer(dashboardDraft({ cards: [card("alerts")] }, owner), { type: "toggle", id: "alerts", on: false });
    expect(tidyDashboard(empty, owner)).toEqual({ cards: [] });
  });
});
