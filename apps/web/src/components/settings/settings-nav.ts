import { TRASH_CAPABILITY, type Capability } from "@agent-hub/core";
import { can, canManageMembers, type Access } from "@/lib/rbac";
import type { ApiV1Domain } from "@/lib/api-v1/meta";
import { ScanTextIcon } from "@/components/ui/icons/scan-text";
import {
  CalendarClock,
  ScrollText,
  Stamp,
  Building2,
  CreditCard,
  Fingerprint,
  Database,
  Gauge,
  Globe,
  KeyRound,
  Lock,
  MessageSquareText,
  PanelLeft,
  SlidersHorizontal,
  Sparkles,
  ShieldCheck,
  Trash2,
  Users,
  Webhook,
  Plug,
  type LucideIcon,
  BellDot,
} from "lucide-react";

/**
 * The Settings area's navigation.
 *
 * Settings is a full page area: on any `/settings/*` route its own list takes
 * the app sidebar's place (`settings-sidebar.tsx`). Every tab is a real route,
 * server-rendered and RLS-scoped. This module is the one list the sidebar, the
 * phone menu, Find and each page's guard read, kept in plain TS so ordering
 * and access are testable (vitest ignores `.tsx`).
 *
 * The groups are for reading; access is per tab, through `opens`.
 */
export type SettingsGroupId = "mine" | "admin" | "features";

/**
 * What opens a tab: the Capability of the operations behind it,
 * `administrator` (the Owner/Admin tier), or `member` for a Member's own. A
 * list opens the tab to whoever holds any one of them.
 */
export type SettingsTabRule = Capability | readonly Capability[] | "administrator" | "member";

export interface SettingsTab {
  label: string;
  slug: string;
  href: string;
  icon: LucideIcon;
  group: SettingsGroupId;
  opens: SettingsTabRule;
}

/** Types the list while keeping each slug and group a literal. */
function settingsTabs<const Tab extends Omit<SettingsTab, "href">>(tabs: readonly Tab[]) {
  return tabs.map((tab) => ({ ...tab, href: `/settings/${tab.slug}` }));
}

/**
 * Every tab, in the order the sidebar lists them. `opens` is the one rule for
 * who may open each: the list, Find and the page's own guard
 * (`settingsTabPage`) read it here, so none can offer a tab another refuses.
 */
export const SETTINGS_TABS = settingsTabs([
  { group: "mine", label: "Profile", slug: "profile", icon: Fingerprint, opens: "member" },
  // Sign-in is the person's own, so no Role can open anybody else's.
  { group: "mine", label: "Security", slug: "security", icon: Lock, opens: "member" },
  { group: "mine", label: "Preferences", slug: "preferences", icon: SlidersHorizontal, opens: "member" },
  { group: "mine", label: "Sidebar", slug: "sidebar", icon: PanelLeft, opens: "member" },
  { group: "mine", label: "Notifications", slug: "notifications", icon: BellDot, opens: "member" },
  // The document is the Member's own and no admin surface renders it (#771).
  { group: "mine", label: "Memory", slug: "memory", icon: ScanTextIcon, opens: "member" },

  { group: "admin", label: "General", slug: "general", icon: Building2, opens: "administrator" },
  { group: "admin", label: "Branding", slug: "branding", icon: Stamp, opens: "organization:edit" },
  { group: "admin", label: "Members", slug: "members", icon: Users, opens: "members:view" },
  { group: "admin", label: "Roles", slug: "roles", icon: ShieldCheck, opens: "members:view" },
  { group: "admin", label: "API Keys", slug: "api-keys", icon: KeyRound, opens: "apiKeys:manage" },
  { group: "admin", label: "Audit log", slug: "audit-log", icon: ScrollText, opens: "audit:view" },
  { group: "admin", label: "Data retention", slug: "data-retention", icon: Database, opens: "organization:edit" },
  // Its items each ask for the Capability that deletes their kind.
  { group: "admin", label: "Trash", slug: "trash", icon: Trash2, opens: [...new Set(Object.values(TRASH_CAPABILITY))] },
  { group: "admin", label: "Usage", slug: "usage", icon: Gauge, opens: "usage:view" },
  { group: "admin", label: "Billing", slug: "billing", icon: CreditCard, opens: "billing:manage" },

  { group: "features", label: "AI Provider", slug: "ai", icon: Sparkles, opens: "providers:manage" },
  { group: "features", label: "Crawling", slug: "crawling", icon: Globe, opens: "crawlers:manage" },
  { group: "features", label: "Business hours", slug: "business-hours", icon: CalendarClock, opens: "businessHours:edit" },
  { group: "features", label: "Quick Texts", slug: "quick-texts", icon: MessageSquareText, opens: "quickTexts:edit" },
  { group: "features", label: "Webhooks", slug: "webhooks", icon: Webhook, opens: "webhooks:manage" },
  { group: "features", label: "MCP servers", slug: "mcp-servers", icon: Plug, opens: "mcpServers:manage" },
]);

type AnyTab = (typeof SETTINGS_TABS)[number];
export type SettingsSlug = AnyTab["slug"];
export type OrgSettingsSlug = Exclude<AnyTab, { group: "mine" }>["slug"];

/** The tabs that configure the Organization, each behind its own rule. */
export const ORG_SETTINGS_TABS = SETTINGS_TABS.filter(
  (tab): tab is Exclude<AnyTab, { group: "mine" }> => tab.group !== "mine"
);

/** The signed-in person's own settings, open to every Role. */
export const PERSONAL_SETTINGS_TABS = SETTINGS_TABS.filter((tab) => tab.group === "mine");

export const SETTINGS_GROUP_LABELS: Record<SettingsGroupId, string> = {
  mine: "My settings",
  admin: "Admin",
  features: "Features",
};

/** Where every way into Settings lands, whatever the Role. */
export const SETTINGS_HOME = "/settings/preferences";

/**
 * Which /api/v1 domains each settings route can be driven through (#754).
 *
 * Declared here rather than on the sidebar's single Settings entry because
 * Settings is many tab routes, not one page: the claims belong with the tab
 * list, the same way an Assistant section claims on `SETUP_SECTIONS`. Tabs
 * absent from this map (Billing, Profile) deliberately have no Developer Panel.
 */
export const SETTINGS_API_DOMAINS: Record<string, ApiV1Domain[]> = {
  general: ["organization"],
  branding: ["organization"],
  members: ["members"],
  roles: ["roles"],
  "quick-texts": ["quick-texts"],
  webhooks: ["webhooks"],
  "audit-log": ["audit-log"],
  // The retention windows are fields of the Organization, written by the same
  // `organization update` as its name.
  "data-retention": ["organization"],
  "business-hours": ["business-hours"],
  ai: ["providers", "memories"],
  "api-keys": ["api-keys"],
  usage: ["usage"],
};

/** Whether a route is inside the Settings area. */
export function isSettingsPath(pathname: string): boolean {
  return pathname === "/settings" || pathname.startsWith("/settings/");
}

/** The tab a pathname is inside, or null when it is not a settings route. */
export function settingsTabFromPath(pathname: string): string | null {
  const match = pathname.match(/^\/settings\/([^/?#]+)/);
  return match ? match[1] : null;
}

/** The open tab's name, for the breadcrumb and the document title (#1073). */
export function settingsTabLabel(pathname: string): string | null {
  const slug = settingsTabFromPath(pathname);
  return SETTINGS_TABS.find((tab) => tab.slug === slug)?.label ?? null;
}

/** Whether this Member may open a tab. */
export function settingsTabOpens(slug: SettingsSlug, access: Access): boolean {
  const opens: SettingsTabRule = SETTINGS_TABS.find((tab) => tab.slug === slug)!.opens;
  if (opens === "member") return true;
  if (opens === "administrator") return canManageMembers(access.role);
  return typeof opens === "string" ? can(access, opens) : opens.some((capability) => can(access, capability));
}

/** The list as this Member sees it: a group with nothing to open is left out. */
export function settingsGroups(access: Access): { id: SettingsGroupId; label: string; tabs: AnyTab[] }[] {
  return (Object.keys(SETTINGS_GROUP_LABELS) as SettingsGroupId[])
    .map((id) => ({
      id,
      label: SETTINGS_GROUP_LABELS[id],
      tabs: SETTINGS_TABS.filter((tab) => tab.group === id && settingsTabOpens(tab.slug, access)),
    }))
    .filter((group) => group.tabs.length > 0);
}
