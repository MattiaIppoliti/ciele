import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AISidebar, type SidebarResource } from "./ai-sidebar";

const ITEMS: SidebarResource[] = [
  {
    id: "today",
    label: "Today",
    kind: "folder",
    children: [
      { id: "c1", label: "Refund policy", kind: "file" },
      { id: "c2", label: "Exam dates", kind: "file" },
    ],
  },
];

/** What a swipe row adds around a row: a labelled group, a button, a live region. */
const swipeLike = (item: SidebarResource, row: ReactNode) =>
  item.kind === "file"
    ? createElement(
        "div",
        { role: "group", "aria-label": item.label, "data-wrap": item.id },
        row,
        createElement("button", { type: "button", "aria-label": `Actions for ${item.label}` }, "…"),
        createElement("span", { "aria-live": "polite" }),
      )
    : row;

const render = (wrapRow?: (item: SidebarResource, row: ReactNode) => ReactNode) =>
  renderToStaticMarkup(
    createElement(AISidebar, {
      items: ITEMS,
      activeId: "c1",
      onActiveChange: () => {},
      defaultExpandedIds: ["today"],
      wrapRow,
    }),
  );

/**
 * The roles a tree owns: every element with a role, a global ARIA attribute
 * or a tab stop that is inside the tree and not inside one of its tree items.
 * A `group` is looked through, as the tree looks through it. This is the walk
 * axe's aria-required-children makes.
 */
function ownedByTree(html: string): string[] {
  const owned: string[] = [];
  const stack: boolean[] = [];
  let inTree = false;
  for (const [tag] of html.matchAll(/<\/?[a-z][^>]*>/g)) {
    if (tag.startsWith("</")) {
      stack.pop();
      continue;
    }
    const role = /\srole="([^"]+)"/.exec(tag)?.[1];
    const insideItem = stack.includes(true);
    if (inTree && !insideItem && role !== "group") {
      const focusable = /^<(?:button|a|input|select|textarea)\b/.test(tag) || /\stabindex="/.test(tag);
      const globalAria = /\saria-(?:live|label|describedby|hidden)=/.test(tag) && !/\saria-hidden="true"/.test(tag);
      if (role || focusable || globalAria) owned.push(role ?? tag.slice(1, tag.search(/[\s>]/)));
    }
    if (role === "tree") inTree = true;
    if (!tag.endsWith("/>")) stack.push(role === "treeitem");
  }
  return owned;
}

describe("AISidebar", () => {
  it("is checked by a walk that sees what a wrapper outside the tree item adds", () => {
    // The structure this component had: the wrapper around the tree item.
    const before =
      '<div role="tree"><div role="group" aria-label="Refund policy"><div role="treeitem" tabindex="0">Refund policy</div>' +
      '<button type="button" aria-label="Actions">…</button><span aria-live="polite"></span></div></div>';
    expect(ownedByTree(before)).toEqual(["treeitem", "button", "span"]);
  });

  it("owns only tree items when its rows are not wrapped", () => {
    expect(ownedByTree(render())).toEqual(["treeitem", "treeitem", "treeitem"]);
  });

  it("puts the tree item around a wrapper, so what the wrapper adds is not the tree's", () => {
    const html = render(swipeLike);
    // Without this, the wrapper's button and live region are children of the
    // tree that are not tree items (axe aria-required-children, critical).
    expect(ownedByTree(html)).toEqual(["treeitem", "treeitem", "treeitem"]);
    expect(html).toMatch(/role="treeitem"[^>]*><div role="group" aria-label="Refund policy" data-wrap="c1">/);
    // The item is named by its row, not by the wrapper's controls as well.
    expect(html).toMatch(/role="treeitem"[^>]*aria-label="Refund policy"/);
  });

  it("keeps one tab stop, on the open conversation, and its level and selection", () => {
    const html = render(swipeLike);
    const items = [...html.matchAll(/<div[^>]*role="treeitem"[^>]*>/g)].map(([tag]) => tag);
    expect(items).toHaveLength(3);
    expect(items.filter((tag) => tag.includes('tabindex="0"'))).toHaveLength(1);
    expect(items[0]).toContain('aria-level="1"');
    expect(items[0]).toContain('aria-expanded="true"');
    expect(items[1]).toContain('aria-level="2"');
    expect(items[1]).toContain('aria-selected="true"');
    expect(items[1]).toContain('tabindex="0"');
    expect(items[2]).toContain('aria-selected="false"');
  });

  it("leaves a row its wrapper hands back untouched as it was", () => {
    // The folder row: one element that is both the drawing and the tree item.
    const html = render(swipeLike);
    expect(html).toMatch(/<div[^>]*role="treeitem"[^>]*aria-expanded="true"[^>]*class="[^"]*group\/resource/);
  });
});
