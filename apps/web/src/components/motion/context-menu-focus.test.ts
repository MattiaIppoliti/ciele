import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { menuItemTabIndex, menuTabIndex, typeaheadAfter, typeaheadIndex } from "./context-menu-focus";

describe("the context menu's tab stop", () => {
  const stops = (ids: string[], activeId: string | null) =>
    [menuTabIndex(activeId), ...ids.map((id) => menuItemTabIndex(id, activeId))].filter((index) => index === 0).length;

  it("is the menu itself until an item holds focus", () => {
    expect(menuTabIndex(null)).toBe(0);
    expect(menuItemTabIndex("a", null)).toBe(-1);
  });

  it("is the item that holds focus, and only that one", () => {
    expect(menuTabIndex("b")).toBe(-1);
    expect(menuItemTabIndex("b", "b")).toBe(0);
    expect(menuItemTabIndex("a", "b")).toBe(-1);
  });

  it("is always exactly one, so a scrolling menu has keyboard access and the page gains one stop", () => {
    for (const activeId of [null, "a", "b", "c"]) expect(stops(["a", "b", "c"], activeId)).toBe(1);
  });

  it("is what the menu and its items render", () => {
    const source = readFileSync(new URL("./context-menu.tsx", import.meta.url), "utf8");
    expect(source).toContain("tabIndex={menuTabIndex(context.activeId)}");
    expect(source).toContain("tabIndex={menuItemTabIndex(id, context.activeId)}");
    expect(source).not.toContain("tabIndex={-1}");
  });
});

describe("typeaheadIndex", () => {
  const labels = ["Unassigned", "Marco Ashford", "Ash Bergman"];

  it("prefers the label that starts with the letters", () => {
    expect(typeaheadIndex(labels, "Ash")).toBe(2);
    expect(typeaheadIndex(labels, "marco a")).toBe(1);
  });

  it("falls back to a word inside a label, so a surname finds its person", () => {
    expect(typeaheadIndex(labels, "berg")).toBe(2);
    expect(typeaheadIndex(labels, "ford")).toBe(-1);
  });
});

describe("typeaheadAfter", () => {
  const press = (key: string, over = {}) => ({
    key, ctrlKey: false, metaKey: false, altKey: false, preventDefault: vi.fn(), ...over,
  });

  it("keeps a space inside a name from pressing the focused item", () => {
    const space = press(" ");
    expect(typeaheadAfter(space, "marco")).toBe("marco ");
    expect(space.preventDefault).toHaveBeenCalled();
  });

  it("leaves a space on its own to press the item, and shortcuts alone", () => {
    const space = press(" ");
    expect(typeaheadAfter(space, "")).toBeNull();
    expect(space.preventDefault).not.toHaveBeenCalled();
    expect(typeaheadAfter(press("Enter"), "marco")).toBeNull();
    expect(typeaheadAfter(press("c", { ctrlKey: true }), "")).toBeNull();
  });
});

describe("what a context menu holds", () => {
  it("is menu items, never a text field, which role=menu does not allow", () => {
    const root = new URL("../../", import.meta.url).pathname;
    const offenders = (readdirSync(root, { recursive: true }) as string[]).filter((file) => file.endsWith(".tsx") &&
      [...readFileSync(`${root}${file}`, "utf8").matchAll(/<ContextMenuContent[\s\S]*?<\/ContextMenuContent>/g)]
        .some(([menu]) => /<(input|Input|textarea|Textarea)\b/.test(menu))
    );
    expect(offenders).toEqual([]);
  });
});
