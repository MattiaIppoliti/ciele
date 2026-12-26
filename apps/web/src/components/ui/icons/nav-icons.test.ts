import { describe, expect, it } from "vitest";
import { docsAreas } from "@/components/home/nav-menu";
import { ORG_SETTINGS_TABS, PERSONAL_SETTINGS_TABS } from "@/components/settings/settings-nav";
import { GLOBAL_NAV, SETUP_SECTIONS } from "@/components/shell/nav";
import { PROJECT_ICONS } from "@agent-hub/core";
import { projectIcon } from "@/components/work/work-icons";
import { pixilIconFor } from "./nav-icons";

describe("navigation icons", () => {
  // An entry without a drawing would sit still beside rows that move.
  it.each([
    ["console sidebar", GLOBAL_NAV.map((item) => [item.label, item.icon] as const)],
    ["Assistant sections", SETUP_SECTIONS.map((item) => [item.label, item.icon] as const)],
    ["organization settings", ORG_SETTINGS_TABS.map((item) => [item.label, item.icon] as const)],
    ["personal settings", PERSONAL_SETTINGS_TABS.map((item) => [item.label, item.icon] as const)],
    ["marketing docs tiles", docsAreas.map((item) => [item.name, item.Icon] as const)],
    ["starred projects", PROJECT_ICONS.map((name) => [name, projectIcon(name)] as const)],
  ])("draws every %s entry", (_, entries) => {
    expect(entries.filter(([, icon]) => !pixilIconFor(icon)).map(([label]) => label)).toEqual([]);
  });
});
