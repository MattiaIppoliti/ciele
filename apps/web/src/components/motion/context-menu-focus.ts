/**
 * The open context menu's one tab stop.
 *
 * Focus moves between the items by arrow key, and every item used to be
 * `tabIndex={-1}`, the menu as well. Nothing inside was then in the tab
 * order, and a menu long enough to scroll (the Task menu on a phone) was a
 * scrollable region with no keyboard access as an audit reads it (axe
 * scrollable-region-focusable).
 *
 * So the menu roves one tab stop, as a menu should: the item that holds
 * focus is `0` and the others `-1`. Until an item has focus (the frame
 * between opening and the first item taking it) the menu itself is the stop.
 * Tab still closes the menu and moves on, and a closed menu is inert, so
 * none of this adds a stop to the page.
 */
export function menuTabIndex(activeId: string | null): 0 | -1 {
  return activeId === null ? 0 : -1;
}

export function menuItemTabIndex(id: string, activeId: string | null): 0 | -1 {
  return id === activeId ? 0 : -1;
}

/**
 * The item typed letters move to, or -1: the first label that starts with
 * them, else the first with a word that does, so a person is found by surname
 * in a menu that holds no search field.
 */
export function typeaheadIndex(labels: readonly string[], typed: string): number {
  const needle = typed.toLocaleLowerCase();
  const names = labels.map((label) => label.trim().toLocaleLowerCase());
  const first = names.findIndex((name) => name.startsWith(needle));
  return first >= 0 ? first : names.findIndex((name) => name.includes(` ${needle}`));
}

/**
 * The letters typed so far with this key added, or null when the key is not
 * part of a name. A space inside one belongs to it, so it must not also press
 * the focused item: "marco b" chose the first Marco at the space.
 */
export function typeaheadAfter(
  event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "preventDefault">,
  typed: string,
): string | null {
  if (event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey) return null;
  if (event.key === " ") {
    if (!typed) return null;
    event.preventDefault();
  }
  return typed + event.key;
}
