import { describe, expect, it } from "vitest";
import { builtinRoleDefaults, capabilitiesForLadderRole } from "@agent-hub/core";
import { GLOBAL_NAV, type NavAccess } from "./nav";
import {
  DEFAULT_SIDEBAR,
  SIDEBAR_GROUPS,
  applyVisibleOrder,
  mergeOrder,
  parseSidebarPreferences,
  resolveSidebar,
  sameSidebar,
  sidebarReducer,
  tidySidebar,
  visibleGroups,
  wheelItems,
} from "./sidebar-preferences";

const owner: NavAccess = { role: "owner", capabilities: capabilitiesForLadderRole("owner") };
const drawn = (raw: unknown, access = owner) =>
  visibleGroups(parseSidebarPreferences(raw), access).map((group) => [group.label, ...group.items.map((item) => item.id)]);

const DEFAULT = [
  ["Workspace", "dashboard", "assistants", "help-desks", "inbox", "contacts", "teammates", "library"],
  ["Observability", "improvements", "insights", "eval"],
  ["Work", "my-tasks", "notifications", "projects", "tasks"],
  ["Options", "alerts", "support", "settings"],
];

describe("the sidebar's defaults", () => {
  it("puts every page in exactly one group", () => {
    const grouped = SIDEBAR_GROUPS.flatMap((group) => group.items).filter((id) => id !== "support");
    expect([...grouped].sort()).toEqual(GLOBAL_NAV.map((item) => item.id).sort());
  });

  it.each([null, undefined, "x", [], { groups: 3, hidden: "inbox" }, { groups: { work: { label: 4, order: {} } } }])(
    "draws the default for %j",
    (raw) => expect(drawn(raw)).toEqual(DEFAULT)
  );
});

describe("a stored sidebar", () => {
  it("renames, reorders and hides, and drops the caption of an empty group", () => {
    expect(
      drawn({
        groups: { work: { label: "  My team  ", order: ["tasks", "projects", "notifications", "my-tasks"] } },
        hidden: ["improvements", "insights", "eval", "inbox"],
      })
    ).toEqual([
      ["Workspace", "dashboard", "assistants", "help-desks", "contacts", "teammates", "library"],
      ["My team", "tasks", "projects", "notifications", "my-tasks"],
      ["Options", "alerts", "support", "settings"],
    ]);
  });

  it("never hides Assistants or Settings, even from hand-written data", () => {
    expect(drawn({ hidden: ["assistants", "settings"] })).toEqual(DEFAULT);
    expect(sidebarReducer(DEFAULT_SIDEBAR, { type: "toggle", id: "settings", shown: false }).hidden).toEqual([]);
  });

  it("shows a page it has never seen beside its default neighbour", () => {
    expect(mergeOrder(["c", "a"], ["a", "b", "c"])).toEqual(["c", "a", "b"]);
    expect(mergeOrder(["b"], ["a", "b"])).toEqual(["a", "b"]);
  });

  it("ignores a page that no longer exists, and keeps it through a save", () => {
    const stored = { groups: { work: { order: ["tasks", "gone", "my-tasks", "notifications", "projects"] } }, hidden: ["old"] };
    expect(drawn(stored)[2]).toEqual(["Work", "tasks", "my-tasks", "notifications", "projects"]);
    const saved = tidySidebar(parseSidebarPreferences(stored));
    expect(saved.groups.work?.order).toContain("gone");
    expect(saved.hidden).toEqual(["old"]);
  });

  it("does not move the pages a Role cannot see", () => {
    expect(applyVisibleOrder(["a", "secret", "b", "c"], ["c", "a", "b"])).toEqual(["c", "secret", "a", "b"]);
  });

  it("offers a Support Agent and a Data Viewer only their pages", () => {
    const agent = resolveSidebar(DEFAULT_SIDEBAR, { role: "support_agent", capabilities: capabilitiesForLadderRole("support_agent") });
    expect(agent.flatMap((group) => group.items.map((item) => item.id))).not.toContain("assistants");
    const viewer = visibleGroups(DEFAULT_SIDEBAR, { role: "viewer", capabilities: builtinRoleDefaults("data_viewer") });
    expect(viewer.flatMap((group) => group.items.map((item) => item.id))).not.toContain("inbox");
  });
});

describe("editing", () => {
  it("stores nothing for a choice put back to its default", () => {
    let draft = sidebarReducer(DEFAULT_SIDEBAR, { type: "rename", group: "work", label: "Team" });
    draft = sidebarReducer(draft, { type: "toggle", id: "inbox", shown: false });
    draft = sidebarReducer(draft, { type: "counts", on: false });
    expect(sameSidebar(draft, DEFAULT_SIDEBAR)).toBe(false);
    draft = sidebarReducer(draft, { type: "rename", group: "work", label: " " });
    draft = sidebarReducer(draft, { type: "toggle", id: "inbox", shown: true });
    draft = sidebarReducer(draft, { type: "counts", on: true });
    draft = sidebarReducer(draft, { type: "reorder", group: "work", order: SIDEBAR_GROUPS[2]!.items });
    expect(tidySidebar(draft)).toEqual(DEFAULT_SIDEBAR);
  });
});

it("gives the phone the same pages in one list", () => {
  const items = wheelItems(parseSidebarPreferences({ hidden: ["library"] }), owner).map((item) => item.id);
  expect(items.slice(0, 5)).toEqual(["dashboard", "assistants", "help-desks", "inbox", "contacts"]);
  expect(items).not.toContain("settings");
});
