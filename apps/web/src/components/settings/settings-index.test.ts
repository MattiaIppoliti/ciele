import { describe, expect, it } from "vitest";
import { NOTIFICATION_EVENTS, capabilitiesForLadderRole } from "@agent-hub/core";
import { SETTINGS_TABS } from "./settings-nav";
import { SETTINGS_INDEX, isSettingId, searchSettings } from "./settings-index";

const owner = { role: "owner" as const, capabilities: capabilitiesForLadderRole("owner") };
const viewer = { role: "viewer" as const, capabilities: capabilitiesForLadderRole("viewer") };

describe("settings search", () => {
  it("indexes only settings of tabs that exist, each id named after its tab", () => {
    const slugs = new Set<string>(SETTINGS_TABS.map((tab) => tab.slug));
    for (const [id, entry] of Object.entries(SETTINGS_INDEX)) {
      expect(slugs.has(entry.tab), id).toBe(true);
      expect(id.startsWith(`${entry.tab}.`), id).toBe(true);
    }
    expect(isSettingId("toString")).toBe(false);
  });

  it("has one entry per notification event, and one for how email arrives", () => {
    const ids = Object.keys(SETTINGS_INDEX).filter((id) => id.startsWith("notifications."));
    expect(ids).toEqual([...NOTIFICATION_EVENTS.map((event) => `notifications.${event.key}`), "notifications.delivery"]);
  });

  it("puts a label that starts with the words first", () => {
    const labels = searchSettings("mem", owner).map((result) => result.label);
    expect(labels.slice(0, 2)).toEqual(["Memory", "Members"].sort((a, b) => labels.indexOf(a) - labels.indexOf(b)));
    expect(searchSettings("", owner)).toEqual([]);
    expect(searchSettings("zzz", owner)).toEqual([]);
  });

  it("finds a setting by another word for it, and opens its row", () => {
    expect(searchSettings("surname", owner)).toEqual([
      { key: "profile.last-name", label: "Last name", tab: "Profile", href: "/settings/profile#profile.last-name" },
    ]);
  });

  it("never offers a Member a setting on a tab they cannot open", () => {
    expect(searchSettings("organization name", owner)).toHaveLength(1);
    expect(searchSettings("organization name", viewer)).toEqual([]);
    expect(searchSettings("billing", viewer)).toEqual([]);
  });
});
