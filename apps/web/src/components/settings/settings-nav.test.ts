import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { capabilitiesForLadderRole, type Role } from "@agent-hub/core";
import {
  ORG_SETTINGS_TABS,
  PERSONAL_SETTINGS_TABS,
  SETTINGS_HOME,
  SETTINGS_TABS,
  isSettingsPath,
  settingsGroups,
  settingsTabFromPath,
  settingsTabLabel,
  settingsTabOpens,
} from "./settings-nav";

/**
 * Settings mixes a Member's own tabs with the Organization's, and that split
 * is a permission boundary: each Organization tab declares what opens it,
 * personal tabs are everyone's. Getting it wrong would either hide a person's
 * own profile or offer tenant configuration to a Role that cannot have it.
 */
const as = (role: Role) => ({ role, capabilities: capabilitiesForLadderRole(role) });
const slugs = (access: Parameters<typeof settingsGroups>[0]) =>
  settingsGroups(access).map((group) => [group.id, ...group.tabs.map((tab) => tab.slug)]);

describe("settings navigation", () => {
  it("knows its own routes", () => {
    expect(isSettingsPath("/settings")).toBe(true);
    expect(isSettingsPath("/settings/roles/new")).toBe(true);
    expect(isSettingsPath("/settingsx")).toBe(false);
    expect(settingsTabFromPath("/settings/billing?checkout=success")).toBe("billing");
    expect(settingsTabFromPath("/insights")).toBeNull();
  });

  it("splits into the Member's own tabs and the Organization's", () => {
    expect([...PERSONAL_SETTINGS_TABS, ...ORG_SETTINGS_TABS]).toEqual(SETTINGS_TABS);
    expect(PERSONAL_SETTINGS_TABS.every((tab) => tab.opens === "member")).toBe(true);
    expect(ORG_SETTINGS_TABS.some((tab) => (tab.opens as string) === "member")).toBe(false);
  });

  it("opens on a tab every Role has", () => {
    expect(PERSONAL_SETTINGS_TABS.map((tab) => tab.href)).toContain(SETTINGS_HOME);
  });

  it("names the open tab for the document title (#1073)", () => {
    expect(settingsTabLabel("/settings/members")).toBe("Members");
    expect(settingsTabLabel("/settings/preferences")).toBe("Preferences");
    expect(settingsTabLabel("/projects")).toBeNull();
    expect(settingsTabLabel("/settings/nope")).toBeNull();
  });
});

describe("settings groups by Role", () => {
  it("shows a built-in Owner and Admin every tab", () => {
    for (const role of ["owner", "admin"] as const) {
      expect(settingsGroups(as(role)).flatMap((group) => group.tabs)).toEqual(SETTINGS_TABS);
    }
  });

  it("shows Editors the tabs their Capabilities open", () => {
    expect(slugs(as("editor")).slice(1)).toEqual([
      ["admin", "members", "roles", "trash"],
      ["features", "business-hours", "quick-texts"],
    ]);
  });

  it("leaves a Viewer, and a Role not read yet, their own group alone", () => {
    const own = [["mine", ...PERSONAL_SETTINGS_TABS.map((tab) => tab.slug)]];
    expect(slugs(as("viewer"))).toEqual(own);
    expect(slugs({ role: null, capabilities: [] })).toEqual(own);
  });

  it("does not offer a custom admin-tier Role a tab its page refuses", () => {
    // Any one admin Capability lifts a Role to the admin tier.
    const billing = { role: "admin" as const, capabilities: ["billing:manage"] };
    expect(slugs(billing).slice(1)).toEqual([["admin", "general", "billing"]]);
    expect(settingsTabOpens("audit-log", billing)).toBe(false);
  });

  it("guards each tab's page with the rule the list reads", () => {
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
      expect(page, slug).toContain(own[slug] ?? `export default settingsTabPage("${slug}", `);
    }
  });
});
