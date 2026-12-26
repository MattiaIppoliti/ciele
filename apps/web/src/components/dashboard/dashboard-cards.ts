import type { DashboardCardSize, DashboardPreferences } from "@agent-hub/core";
import { navItem, navVisibleTo, type NavAccess, type NavId } from "@/components/shell/nav";

/**
 * The cards a person's Dashboard can show, and the rules for arranging them.
 *
 * `DASHBOARD_CARDS` in its order is the default Dashboard. A stored layout is
 * the whole list instead, so a card added later waits in Customize for
 * somebody who arranged theirs. The page and the dialog both read this module.
 */
interface DashboardCard {
  id: string;
  title: string;
  description: string;
  /** The card is there when this page is in the person's sidebar rules. */
  page: NavId;
  defaultSize: DashboardCardSize;
  /** Where the card's one link goes. */
  href: string;
  linkLabel: string;
}

const cards = <const Id extends string>(list: readonly (DashboardCard & { id: Id })[]) => list;

export const DASHBOARD_CARDS = cards([
  { id: "waiting", title: "Waiting for a person", description: "Visitors who asked for a person, longest wait first.", page: "inbox", defaultSize: "small", href: "/inbox", linkLabel: "Open Inbox" },
  { id: "open", title: "Open conversations", description: "The newest open conversations and their priority.", page: "inbox", defaultSize: "small", href: "/inbox?status=open", linkLabel: "View all" },
  { id: "late", title: "Late conversations", description: "Conversations past a response target.", page: "inbox", defaultSize: "small", href: "/inbox?target=late", linkLabel: "View late" },
  { id: "my-tasks", title: "My Tasks", description: "Your next tasks by due date.", page: "my-tasks", defaultSize: "small", href: "/my-tasks", linkLabel: "Open My Tasks" },
  { id: "alerts", title: "Alerts", description: "The newest problems that need attention.", page: "alerts", defaultSize: "small", href: "/alerts", linkLabel: "Open Alerts" },
  { id: "improvements", title: "Improvements", description: "How many wait for triage, a fix and a check.", page: "improvements", defaultSize: "small", href: "/improvements", linkLabel: "Open Improvements" },
  { id: "insights", title: "Insights", description: "Conversations, resolution, rating and escalations.", page: "insights", defaultSize: "large", href: "/insights", linkLabel: "Open Insights" },
  { id: "satisfaction", title: "Customer satisfaction", description: "The share of chat ratings that are 4 or 5.", page: "insights", defaultSize: "small", href: "/insights", linkLabel: "Open Insights" },
  { id: "spend", title: "Spend", description: "Estimated model spend, day by day.", page: "insights", defaultSize: "medium", href: "/insights/costs", linkLabel: "Open Costs" },
  { id: "activity", title: "Recent activity", description: "The latest changes to projects and tasks.", page: "projects", defaultSize: "large", href: "/projects", linkLabel: "Open Projects" },
]);

export type DashboardCardId = (typeof DASHBOARD_CARDS)[number]["id"];
export type DashboardCardSpec = (typeof DASHBOARD_CARDS)[number];

type Choice = DashboardPreferences["cards"][number];

export const DASHBOARD_SIZES: readonly { value: DashboardCardSize; label: string }[] = [
  { value: "small", label: "Small" },
  { value: "medium", label: "Medium" },
  { value: "large", label: "Large" },
];

/** How many rows a list card shows at each size. */
export const CARD_ROWS: Record<DashboardCardSize, number> = { small: 3, medium: 5, large: 8 };

const MAX_CARDS = 32;

const SPECS = new Map<string, DashboardCardSpec>(DASHBOARD_CARDS.map((card) => [card.id, card]));

const DEFAULT_CARDS: readonly Choice[] = DASHBOARD_CARDS.map(({ id, defaultSize }) => ({ id, size: defaultSize }));

/** Reads whatever is stored. Never throws: a bad shape is the default (null), unknown ids stay. */
export function parseDashboard(raw: unknown): DashboardPreferences | null {
  const list = raw !== null && typeof raw === "object" ? (raw as { cards?: unknown }).cards : null;
  if (!Array.isArray(list)) return null;
  const found = new Map<string, Choice>();
  for (const entry of list) {
    if (found.size === MAX_CARDS) break;
    const { id, size } = (entry ?? {}) as { id?: unknown; size?: unknown };
    if (typeof id !== "string" || !id || id.length > 64 || found.has(id)) continue;
    const known = DASHBOARD_SIZES.find((option) => option.value === size)?.value;
    found.set(id, { id, size: known ?? SPECS.get(id)?.defaultSize ?? "small" });
  }
  return { cards: [...found.values()] };
}

/** The cards this person's Role lists, in the default order. */
export function allowedCards(access: NavAccess): DashboardCardSpec[] {
  return DASHBOARD_CARDS.filter((card) => navVisibleTo(access, navItem(card.page)));
}

/** What the page draws: the known cards this person may see, in their order. */
export function resolveDashboard(
  prefs: DashboardPreferences | null,
  access: NavAccess
): { card: DashboardCardSpec; size: DashboardCardSize }[] {
  const allowed = new Set<DashboardCardSpec>(allowedCards(access));
  return (prefs?.cards ?? DEFAULT_CARDS).flatMap(({ id, size }) => {
    const card = SPECS.get(id);
    return card && allowed.has(card) ? [{ card, size }] : [];
  });
}

/** The dialog's edit: the layout it started from, and the visible cards that are on. */
export interface DashboardDraft {
  base: DashboardPreferences | null;
  shown: Choice[];
}

export function dashboardDraft(base: DashboardPreferences | null, access: NavAccess): DashboardDraft {
  return { base, shown: resolveDashboard(base, access).map(({ card, size }) => ({ id: card.id, size })) };
}

export type DashboardAction =
  | { type: "toggle"; id: DashboardCardId; on: boolean }
  | { type: "move"; id: string; delta: -1 | 1 }
  | { type: "reorder"; order: readonly string[] }
  | { type: "size"; id: string; size: DashboardCardSize }
  | { type: "reset"; access: NavAccess };

export function dashboardReducer(draft: DashboardDraft, action: DashboardAction): DashboardDraft {
  const { shown } = draft;
  switch (action.type) {
    case "toggle": {
      const rest = shown.filter((card) => card.id !== action.id);
      return { ...draft, shown: action.on ? [...rest, { id: action.id, size: SPECS.get(action.id)!.defaultSize }] : rest };
    }
    case "move": {
      const index = shown.findIndex((card) => card.id === action.id);
      const target = index + action.delta;
      if (index < 0 || target < 0 || target >= shown.length) return draft;
      const next = [...shown];
      next.splice(target, 0, ...next.splice(index, 1));
      return { ...draft, shown: next };
    }
    case "reorder":
      return { ...draft, shown: action.order.flatMap((id) => shown.find((card) => card.id === id) ?? []) };
    case "size":
      return { ...draft, shown: shown.map((card) => (card.id === action.id ? { ...card, size: action.size } : card)) };
    case "reset":
      return dashboardDraft(null, action.access);
  }
}

/**
 * What is saved: null when it equals the default. A card this person cannot
 * see (their Role, or a newer build) keeps the slot it had, so it comes back
 * where it was.
 */
export function tidyDashboard({ base, shown }: DashboardDraft, access: NavAccess): DashboardPreferences | null {
  const allowed = new Set<string>(allowedCards(access).map((card) => card.id));
  const queue = [...shown];
  const next = (base?.cards ?? DEFAULT_CARDS).flatMap((card) => {
    if (!allowed.has(card.id)) return [card];
    const following = queue.shift();
    return following ? [following] : [];
  });
  const cards = [...next, ...queue].map(({ id, size }) => ({ id, size }));
  return JSON.stringify(cards) === JSON.stringify(DEFAULT_CARDS) ? null : { cards };
}

export const sameDashboard = (a: DashboardDraft, b: DashboardDraft, access: NavAccess): boolean =>
  JSON.stringify(tidyDashboard(a, access)) === JSON.stringify(tidyDashboard(b, access));
