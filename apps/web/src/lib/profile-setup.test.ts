import { describe, expect, it } from "vitest";
import type { Profile } from "@agent-hub/core";
import { readFileSync } from "node:fs";
import { profileSetup, profileSetupSummary } from "./profile-setup";

const profile: Profile = {
  userId: "member-1",
  email: "member@example.com",
  firstName: "Lena",
  lastName: "Hartmann",
  username: "lena",
  avatarUrl: null,
};

describe("profile setup", () => {
  it("counts the signed-in email before a profile has been saved", () => {
    expect(profileSetup(null, profile.email, false)).toEqual({
      done: 1, total: 5, percent: 20, next: "Add your first name",
    });
  });

  it("asks for an uploaded photo even when an avatar can be generated", () => {
    expect(profileSetup(profile, profile.email, false)).toEqual({
      done: 4, total: 5, percent: 80, next: "Add a profile photo",
    });
  });

  it("returns complete when every field and a photo are saved", () => {
    expect(profileSetup({ ...profile, avatarUrl: "/photo.jpg" }, profile.email, false))
      .toEqual({ done: 5, total: 5, percent: 100, next: null });
  });

  it("does not count whitespace as a completed field", () => {
    expect(profileSetup({ ...profile, firstName: "  ", avatarUrl: " " }, profile.email, false))
      .toEqual({ done: 3, total: 5, percent: 60, next: "Add your first name" });
  });

  it("omits email in demo mode, where there is no authenticated account", () => {
    expect(profileSetup(profile, "demo", true)).toEqual({
      done: 3, total: 4, percent: 75, next: "Add a profile photo",
    });
  });

  it("says the count in words for the profile menu", () => {
    expect(profileSetupSummary(profileSetup(profile, profile.email, false))).toBe("Profile setup: 4 of 5 completed");
    expect(profileSetupSummary(profileSetup(null, "", true))).toBe("Profile setup: 0 of 4 completed");
  });
});

/**
 * A `role="menu"` may own menu items and groups, nothing else. The profile
 * menu once held a `progressbar` and two plain buttons (axe
 * aria-required-children), and the buttons were outside the arrow-key order.
 */
describe("the profile menu's structure", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

  it("holds no progressbar, and reads the count from the item it describes", () => {
    const menu = read("../components/shell/sidebar-chat-controls.tsx");
    expect(menu).not.toContain('role="progressbar"');
    expect(menu).toContain("aria-describedby={setupSummaryId}");
    expect(menu).toContain("<SoundSwitcher menuItem />");
  });

  it("draws Sounds as a menuitemcheckbox row inside a menu, with no button in it", () => {
    const source = read("../components/sound-switcher.tsx");
    const menuForm = source.slice(source.indexOf("if (menuItem) {"), source.indexOf("  return (\n", source.indexOf("if (menuItem) {") + 40));
    expect(menuForm).toContain("<DropdownMenuCheckboxItem");
    expect(menuForm).not.toMatch(/<button/);
  });
});
