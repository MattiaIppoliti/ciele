import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { capabilitiesForLadderRole, type Role } from "@agent-hub/core";
import {
  ORG_SETTINGS_TABS,
  PERSONAL_SETTINGS_HOME,
  PERSONAL_SETTINGS_TABS,
  SETTINGS_HOME,
  crossScopeLink,
  settingsScopeFromPath,
  settingsTabFromPath,
  settingsTabLabel,
  settingsTabOpens,
  sidebarSettingsActiveIndex,
  sidebarSettingsItems,
  tabsForScope,
} from "./settings-nav";

/**
 * The Settings dialog has two scopes and the split is a permission boundary:
 * each Organization tab declares what opens it, personal tabs are everyone's. These
 * tests pin the classification and the cross-links, because getting the scope
 * wrong would either hide a person's own profile or offer tenant configuration
 * to a role that cannot have it.
 */
const as = (role: Role) => ({ role, capabilities: capabilitiesForLadderRole(role) });

describe("settings navigation", () => {
  it("reads the active tab from a settings route", () => {
    expect(settingsTabFromPath("/settings/usage")).toBe("usage");
    expect(settingsTabFromPath("/settings/billing?checkout=success")).toBe(
      "billing"
    );
    expect(settingsTabFromPath("/insights")).toBeNull();
  });

  it("classifies personal routes as personal and everything else as org", () => {
    expect(settingsScopeFromPath("/settings/profile")).toBe("personal");
    for (const tab of ORG_SETTINGS_TABS) {
      expect(settingsScopeFromPath(tab.href)).toBe("organization");
    }
    // An unknown slug falls to the gated scope, never the open one.
    expect(settingsScopeFromPath("/settings/whatever")).toBe("organization");
  });

  it("each scope lists its own tabs", () => {
    expect(tabsForScope("personal")).toEqual(PERSONAL_SETTINGS_TABS);
    expect(tabsForScope("organization")).toEqual(ORG_SETTINGS_TABS);
  });

  it("each rail's footer links into the other scope", () => {
    expect(crossScopeLink("organization").href).toBe(PERSONAL_SETTINGS_HOME);
    expect(crossScopeLink("personal").href).toBe(SETTINGS_HOME);
  });

  it("both entry points land on a tab that exists", () => {
    expect(ORG_SETTINGS_TABS.map((t) => t.href)).toContain(SETTINGS_HOME);
    expect(PERSONAL_SETTINGS_TABS.map((t) => t.href)).toContain(
      PERSONAL_SETTINGS_HOME
    );
  });

  const items = sidebarSettingsItems(as("owner"));

  it("the sidebar group ends with a row into personal settings", () => {
    const last = items[items.length - 1]!;
    expect(last.label).toBe("Personal settings");
    expect(last.href).toBe(PERSONAL_SETTINGS_HOME);
    expect(items.slice(0, -1)).toEqual(ORG_SETTINGS_TABS);
  });

  it("lights the org tab, the personal row for any personal tab, and nothing elsewhere", () => {
    expect(sidebarSettingsActiveIndex("/settings/billing", items)).toBe(
      ORG_SETTINGS_TABS.findIndex((tab) => tab.slug === "billing")
    );
    for (const tab of PERSONAL_SETTINGS_TABS) {
      expect(sidebarSettingsActiveIndex(tab.href, items)).toBe(
        items.length - 1
      );
    }
    expect(sidebarSettingsActiveIndex("/insights", items)).toBe(-1);
    expect(sidebarSettingsActiveIndex("/settings/whatever", items)).toBe(-1);
  });
});

describe("settingsTabLabel (#1073)", () => {
  it("names the open tab in either scope, for the document title", () => {
    expect(settingsTabLabel("/settings/members")).toBe("Members");
    expect(settingsTabLabel("/settings/theme")).toBe("Theme");
  });

  it("is null outside Settings and for a tab that does not exist", () => {
    expect(settingsTabLabel("/projects")).toBeNull();
    expect(settingsTabLabel("/settings/nope")).toBeNull();
  });
});


describe("Organization tabs by role", () => {
  it("lists every tab while the role is still unknown", () => {
    // The dialog's first render, before the layout's read lands. Reading an
    // unknown role as no access emptied the rail and crashed /settings/members.
    expect(tabsForScope("organization", null)).toEqual(ORG_SETTINGS_TABS);
    expect(tabsForScope("organization", undefined)).toEqual(ORG_SETTINGS_TABS);
    expect(crossScopeLink("personal", null).href).toBe(SETTINGS_HOME);
  });

  it("lists every tab for a built-in Owner or Admin", () => {
    for (const role of ["owner", "admin"] as const) {
      expect(tabsForScope("organization", as(role))).toEqual(ORG_SETTINGS_TABS);
      expect(crossScopeLink("personal", as(role)).href).toBe(SETTINGS_HOME);
    }
  });

  it("offers Editors the tabs their Capabilities open", () => {
    expect(tabsForScope("organization", as("editor")).map((tab) => tab.slug)).toEqual([
      "members",
      "roles",
      "business-hours",
      "quick-texts",
    ]);
    expect(crossScopeLink("personal", as("editor")).href).toBe("/settings/members");
  });

  it("leaves a Viewer an empty Organization scope, and the personal one whole", () => {
    expect(tabsForScope("organization", as("viewer"))).toEqual([]);
    expect(tabsForScope("personal", as("viewer"))).toEqual(PERSONAL_SETTINGS_TABS);
    // No Organization tab to land on, so the link falls back to the scope's
    // home; the dialog hides it for this role.
    expect(crossScopeLink("personal", as("viewer")).href).toBe(SETTINGS_HOME);
  });

  it("does not offer a custom admin-tier Role a tab its page refuses", () => {
    // Any one admin Capability lifts a Role to the admin tier. The rail used to
    // list every tab on that tier, and each link bounced to Profile.
    const billing = { role: "admin" as const, capabilities: ["billing:manage"] };
    expect(tabsForScope("organization", billing).map((tab) => tab.slug)).toEqual([
      "general",
      "billing",
    ]);
    expect(sidebarSettingsItems(billing).map((tab) => tab.slug)).toEqual([
      "general",
      "billing",
      "personal-scope",
    ]);
    expect(settingsTabOpens("audit-log", billing)).toBe(false);
  });

  it("guards each tab's page with the rule the rail reads", () => {
    // General renders on the client from the layout's session, AI also opens
    // for the platform owner, and Quick Texts is readable by every Member.
    const own: Record<string, string> = {
      general: 'settingsTabOpens("general"',
      ai: 'settingsTabOpens("ai"',
      "quick-texts": "requirePageMember()",
    };
    for (const { slug } of ORG_SETTINGS_TABS) {
      const page = readFileSync(
        new URL(`../../app/(admin)/settings/${slug}/page.tsx`, import.meta.url),
        "utf8"
      );
      expect(page, slug).toContain(own[slug] ?? `requireSettingsTab("${slug}")`);
    }
  });
});
