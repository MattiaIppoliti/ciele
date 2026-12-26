import { describe, expect, it } from "vitest";
import { SETUP_SECTIONS } from "@/components/shell/nav";
import { SIDEBAR_GROUPS, sidebarItemLabel } from "@/components/shell/sidebar-preferences";
import {
  PREVIEW_NAV_GROUPS,
  PREVIEW_SETUP_SECTIONS,
} from "@/components/home/preview-nav";
import { GLOBAL_VIEWS } from "@/components/home/preview-model";

/**
 * The marketing hero's app mock advertises the console, so what it draws has to
 * be what the console has. It no longer *imports* the console's navigation
 * config, that dragged admin routing into the marketing module graph, so this
 * is what keeps the claim true: rename a nav item or add a SETUP section without
 * updating the mock and the build fails here.
 *
 * Labels, slugs and order are pinned. Icons deliberately are not: they are the
 * same lucide glyphs today, but which icon fronts a section is a presentation
 * choice each side may legitimately make differently.
 */
describe("marketing app mock navigation", () => {
  // Rows the console has and the mock leaves out on purpose.
  const NOT_DRAWN = ["Dashboard"];

  it("draws the console's sidebar groups, in order", () => {
    expect(
      PREVIEW_NAV_GROUPS.map((group) => ({ label: group.label, items: group.items.map((item) => item.label) }))
    ).toEqual(
      SIDEBAR_GROUPS.map((group) => ({
        label: group.label,
        items: group.items.map(sidebarItemLabel).filter((label) => !NOT_DRAWN.includes(label)),
      }))
    );
  });

  it("has a pane behind every nav row that is not decorative", () => {
    // The sidebar casts a clicked label straight to GlobalView, and the pane
    // registry is a Record over that type. A label drawn in the nav but
    // missing from GLOBAL_VIEWS therefore renders `undefined` when clicked
    // (React #130), and the idle showcase skips it. Teammates and Library
    // shipped exactly that way once; this pins the two lists together.
    expect(GLOBAL_VIEWS).toEqual(
      PREVIEW_NAV_GROUPS.flatMap((group) => group.items)
        .filter((item) => !item.decorative)
        .map((item) => item.label)
    );
  });

  it("draws every SETUP section, in order, with the real slugs", () => {
    // Slugs matter as well as labels: the mock keys its faked panes off them,
    // so a renamed slug silently drops a pane rather than failing loudly.
    expect(PREVIEW_SETUP_SECTIONS.map((section) => section.slug)).toEqual(
      SETUP_SECTIONS.map((section) => section.slug)
    );
    expect(PREVIEW_SETUP_SECTIONS.map((section) => section.label)).toEqual(
      SETUP_SECTIONS.map((section) => section.label)
    );
  });

  it("carries no routing, the mock never navigates", () => {
    // If an href ever appears here, the mock has started duplicating the
    // console's routing instead of illustrating it.
    for (const item of [...PREVIEW_NAV_GROUPS.flatMap((group) => group.items), ...PREVIEW_SETUP_SECTIONS]) {
      expect(item).not.toHaveProperty("href");
    }
  });
});
