import type { SidebarPreferences } from "@agent-hub/core";
import { navItem, navVisibleTo, type NavAccess, type NavId } from "@/components/shell/nav";

/**
 * What a person's sidebar shows, and in which order.
 *
 * `SIDEBAR_GROUPS` is the default; a stored preference holds only what differs
 * from it, so a page added later appears on its own. The sidebar, the phone's
 * Home wheel, the settings form and its preview all read this module.
 */
export type SidebarItemId = NavId | "support";
export type SidebarGroupId = "workspace" | "observability" | "work" | "options";

export const SIDEBAR_GROUPS: readonly { id: SidebarGroupId; label: string; items: readonly SidebarItemId[] }[] = [
  { id: "workspace", label: "Workspace", items: ["dashboard", "assistants", "help-desks", "inbox", "contacts", "teammates", "library"] },
  // What watches the Assistants rather than configures them.
  { id: "observability", label: "Observability", items: ["improvements", "insights", "eval"] },
  { id: "work", label: "Work", items: ["my-tasks", "notifications", "projects", "tasks"] },
  // What is not a daily destination.
  { id: "options", label: "Options", items: ["alerts", "support", "settings"] },
];

/** Movable, never hidden: Assistants carries the editor's own sections. */
const LOCKED: ReadonlySet<string> = new Set<SidebarItemId>(["assistants", "settings"]);

export const GROUP_NAME_LIMIT = 24;
const MAX_IDS = 64;

export const sidebarItemLabel = (id: SidebarItemId): string => (id === "support" ? "Support" : navItem(id).label);

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

function ids(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((id): id is string => typeof id === "string" && id.length <= 64))].slice(0, MAX_IDS);
}

/** Reads whatever is stored. Never throws: a bad shape is the default sidebar. */
export function parseSidebarPreferences(raw: unknown): SidebarPreferences {
  const source = record(raw);
  const stored = record(source.groups);
  const groups: SidebarPreferences["groups"] = {};
  for (const { id } of SIDEBAR_GROUPS) {
    const group = record(stored[id]);
    const label = typeof group.label === "string" ? group.label.trim().slice(0, GROUP_NAME_LIMIT).trim() : "";
    const order = ids(group.order);
    if (label || order.length) groups[id] = { ...(label ? { label } : {}), ...(order.length ? { order } : {}) };
  }
  return {
    groups,
    hidden: ids(source.hidden).filter((id) => !LOCKED.has(id)),
    ...(source.showCounts === false ? { showCounts: false } : {}),
    ...(source.shortcutHints === true ? { shortcutHints: true } : {}),
  };
}

/**
 * The saved order with every default item in it: one the save never knew goes
 * right after its nearest default neighbour. Unknown ids stay in place.
 */
export function mergeOrder(saved: readonly string[], defaults: readonly string[]): string[] {
  const order = [...saved];
  defaults.forEach((id, index) => {
    if (order.includes(id)) return;
    const before = defaults.slice(0, index).findLast((previous) => order.includes(previous));
    order.splice(before === undefined ? 0 : order.indexOf(before) + 1, 0, id);
  });
  return order;
}

/** Writes a new sequence of the shown ids into the slots they already hold. */
export function applyVisibleOrder(full: readonly string[], next: readonly string[]): string[] {
  const shown = new Set(next);
  const queue = [...next];
  return full.map((id) => (shown.has(id) ? queue.shift()! : id));
}

const groupOrder = (prefs: SidebarPreferences, group: (typeof SIDEBAR_GROUPS)[number]) =>
  mergeOrder(prefs.groups[group.id]?.order ?? [], group.items);

export interface SidebarItem {
  id: SidebarItemId;
  label: string;
  hidden: boolean;
  locked: boolean;
}
export interface SidebarGroup {
  id: SidebarGroupId;
  label: string;
  defaultLabel: string;
  items: SidebarItem[];
}

/** Every item this person's Role can open, hidden ones included. */
export function resolveSidebar(prefs: SidebarPreferences, access: NavAccess): SidebarGroup[] {
  return SIDEBAR_GROUPS.map((group) => ({
    id: group.id,
    label: prefs.groups[group.id]?.label ?? group.label,
    defaultLabel: group.label,
    items: groupOrder(prefs, group)
      .filter((id): id is SidebarItemId => (group.items as readonly string[]).includes(id))
      .filter((id) => id === "support" || navVisibleTo(access, navItem(id)))
      .map((id) => ({ id, label: sidebarItemLabel(id), hidden: prefs.hidden.includes(id), locked: LOCKED.has(id) })),
  }));
}

/** What the sidebar draws: no hidden items, and no caption over nothing. */
export function visibleGroups(prefs: SidebarPreferences, access: NavAccess): SidebarGroup[] {
  return resolveSidebar(prefs, access)
    .map((group) => ({ ...group, items: group.items.filter((item) => !item.hidden) }))
    .filter((group) => group.items.length > 0);
}

export const DEFAULT_SIDEBAR: SidebarPreferences = { groups: {}, hidden: [] };

export type SidebarAction =
  | { type: "toggle"; id: SidebarItemId; shown: boolean }
  | { type: "reorder"; group: SidebarGroupId; order: readonly string[] }
  | { type: "rename"; group: SidebarGroupId; label: string }
  | { type: "counts"; on: boolean }
  | { type: "hints"; on: boolean }
  | { type: "set"; prefs: SidebarPreferences };

/** Draft edits. The draft may hold a half-typed name; `tidySidebar` is what is saved. */
export function sidebarReducer(prefs: SidebarPreferences, action: SidebarAction): SidebarPreferences {
  switch (action.type) {
    case "toggle": {
      const hidden = prefs.hidden.filter((id) => id !== action.id);
      return { ...prefs, hidden: action.shown || LOCKED.has(action.id) ? hidden : [...hidden, action.id] };
    }
    case "reorder": {
      const group = SIDEBAR_GROUPS.find((candidate) => candidate.id === action.group)!;
      const order = applyVisibleOrder(groupOrder(prefs, group), action.order);
      return { ...prefs, groups: { ...prefs.groups, [group.id]: { ...prefs.groups[group.id], order } } };
    }
    case "rename":
      return {
        ...prefs,
        groups: { ...prefs.groups, [action.group]: { ...prefs.groups[action.group], label: action.label } },
      };
    case "counts":
      return { ...prefs, showCounts: action.on };
    case "hints":
      return { ...prefs, shortcutHints: action.on };
    case "set":
      return action.prefs;
  }
}

/** Only what differs from the default, in one canonical shape two drafts compare by. */
export function tidySidebar(draft: SidebarPreferences): SidebarPreferences {
  const prefs = parseSidebarPreferences(draft);
  const groups: SidebarPreferences["groups"] = {};
  for (const group of SIDEBAR_GROUPS) {
    const { label, order } = prefs.groups[group.id] ?? {};
    const named = label && label !== group.label ? { label } : {};
    const moved = order && order.join() !== group.items.join() ? { order } : {};
    if ("label" in named || "order" in moved) groups[group.id] = { ...named, ...moved };
  }
  return { ...prefs, groups, hidden: [...prefs.hidden].sort() };
}

export const sameSidebar = (a: SidebarPreferences, b: SidebarPreferences): boolean =>
  JSON.stringify(tidySidebar(a)) === JSON.stringify(tidySidebar(b));

/** The phone's Home wheel: the same pages, in one list. Support is a menu, and Settings has its own dock button. */
export function wheelItems(prefs: SidebarPreferences, access: NavAccess) {
  return visibleGroups(prefs, access)
    .flatMap((group) => group.items)
    .flatMap((item) => (item.id === "support" || item.id === "settings" ? [] : [navItem(item.id)]));
}

