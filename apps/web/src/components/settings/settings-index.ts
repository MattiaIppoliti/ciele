import type { Access } from "@/lib/rbac";
import { SETTINGS_TABS, settingsTabOpens, type SettingsSlug } from "@/components/settings/settings-nav";

/**
 * Every single setting that has a row, and the words Quick search finds it by.
 *
 * `SettingsRow` reads its label and helper text from here by id, so what a
 * person reads on the page and what the search matches are the same string.
 * Kept out of `settings-nav.ts` on purpose: the shell imports that module, and
 * this list belongs to the Settings chunk.
 */
export interface SettingEntry {
  tab: SettingsSlug;
  label: string;
  description?: string;
  /** Other words somebody might type for it. */
  keywords?: string;
}

function settingsIndex<const Id extends string>(entries: Record<Id, SettingEntry>): Record<Id, SettingEntry> {
  return entries;
}

export const SETTINGS_INDEX = settingsIndex({
  "profile.photo": { tab: "profile", label: "Photo", description: "Shown next to your name across the console.", keywords: "avatar picture image" },
  "profile.first-name": { tab: "profile", label: "First name", description: "Optional." },
  "profile.last-name": { tab: "profile", label: "Last name", description: "Optional.", keywords: "surname" },
  "profile.username": { tab: "profile", label: "Username", keywords: "handle nickname" },
  "profile.email": { tab: "profile", label: "Email", description: "The address you sign in with.", keywords: "address account" },

  "preferences.mode": { tab: "preferences", label: "Theme", description: "System follows this device's light or dark setting.", keywords: "dark light mode appearance night" },
  "preferences.color": { tab: "preferences", label: "Theme color", description: "Colors buttons, links, selected items, focus and charts.", keywords: "accent colour blue violet rose orange green teal" },
  "preferences.palette": { tab: "preferences", label: "Surface", description: "The tint of the background, panels and cards.", keywords: "color palette midnight mist blue background" },
  "preferences.font": { tab: "preferences", label: "Interface font", description: "Used across the console. Code and IDs keep their own font.", keywords: "typeface text inter mono serif" },
  "preferences.density": { tab: "preferences", label: "Density", description: "Compact tightens spacing to fit more rows. It applies with a mouse or trackpad on a wide window.", keywords: "compact comfortable spacing rows size" },
  "preferences.layout": { tab: "preferences", label: "Layout style", description: "Phones always use Classic.", keywords: "modern classic panel rounded frame" },
  "preferences.motion": { tab: "preferences", label: "Reduce motion", description: "Turns off sliding and fading in the console. Small icon animations stay.", keywords: "animation accessibility" },
  "preferences.date-format": { tab: "preferences", label: "Date format", description: "The order and separators of every date in the console.", keywords: "day month year iso calendar regional" },

  "sidebar.groups": { tab: "sidebar", label: "Sidebar groups", description: "Rename groups, move pages and hide the ones you do not use.", keywords: "navigation menu order reorder hide rename" },
  "sidebar.counts": { tab: "sidebar", label: "Show counts", description: "Numbers beside Inbox, My Tasks, Notifications, Teammates and Alerts.", keywords: "badge unread red number" },
  "sidebar.hints": { tab: "sidebar", label: "Shortcut hints", description: "Show the keys that open a page, such as G then I.", keywords: "keyboard keys" },

  "notifications.assigned": { tab: "notifications", label: "Email me when a task is assigned to me", description: "Someone else gives you a task in a project you can see.", keywords: "email alert" },
  "notifications.mentioned": { tab: "notifications", label: "Email me when I'm mentioned", description: "Someone names you in a comment or a task description.", keywords: "email alert" },

  "general.name": { tab: "general", label: "Organization name", keywords: "workspace company rename" },
  "branding.enabled": { tab: "branding", label: "Use branding outside the console", description: "Applies to emails Ciele sends to your members, invitation pages and link previews.", keywords: "white label brand" },
  "branding.logo": { tab: "branding", label: "Square logo", description: "Shown at 72 x 72, also in the sidebar and the organization switcher. PNG, JPEG, GIF or WebP, up to 2 MB.", keywords: "brand image icon logo" },
  "branding.fallback": { tab: "branding", label: "When there is no logo", keywords: "initial letter avatar" },
  "branding.wide": { tab: "branding", label: "Wide logo", description: "Shown at up to 232 x 48. PNG or JPEG, up to 2 MB.", keywords: "brand image email header" },
  "branding.social": { tab: "branding", label: "Social image", description: "Shown when someone shares a link. At least 500 x 260; 1200 x 624 looks sharper. PNG or JPEG, up to 2 MB.", keywords: "open graph link preview share" },
  "branding.color": { tab: "branding", label: "Brand color", description: "New assistants start with this color. Assistants you already have do not change.", keywords: "colour hex accent" },
  "general.traces": { tab: "general", label: "Reasoning trace retention", description: "How long the Thinking panel is kept. Messages stay after it is removed.", keywords: "delete history privacy" },
});

export type SettingId = keyof typeof SETTINGS_INDEX;

export function isSettingId(value: string): value is SettingId {
  return Object.hasOwn(SETTINGS_INDEX, value);
}

/** The tab, with the row to reveal in the hash. */
export function settingHref(id: SettingId): string {
  return `/settings/${SETTINGS_INDEX[id].tab}#${id}`;
}

export interface SettingsResult {
  key: string;
  label: string;
  /** The tab it is on; absent when the result is the tab itself. */
  tab?: string;
  href: string;
}

/**
 * What Quick search lists: whole tabs and single settings the Member may open,
 * best match first (label starts with it, label contains it, then any other
 * word about it). Every word typed has to match somewhere.
 */
export function searchSettings(query: string, access: Access): SettingsResult[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const needle = words.join(" ");
  const tabs = SETTINGS_TABS.filter((tab) => settingsTabOpens(tab.slug, access));
  const candidates = [
    ...tabs.map((tab) => ({ result: { key: tab.slug, label: tab.label, href: tab.href } as SettingsResult, about: "" })),
    ...(Object.keys(SETTINGS_INDEX) as SettingId[]).flatMap((id) => {
      const entry = SETTINGS_INDEX[id];
      const tab = tabs.find((candidate) => candidate.slug === entry.tab);
      if (!tab) return [];
      return [{
        result: { key: id, label: entry.label, tab: tab.label, href: settingHref(id) } as SettingsResult,
        about: `${tab.label} ${entry.description ?? ""} ${entry.keywords ?? ""}`.toLowerCase(),
      }];
    }),
  ];
  return candidates
    .flatMap(({ result, about }) => {
      const label = result.label.toLowerCase();
      if (!words.every((word) => label.includes(word) || about.includes(word))) return [];
      const rank = label.startsWith(needle) ? 0 : label.includes(needle) ? 1 : 2;
      return [{ result, rank }];
    })
    .sort((a, b) => a.rank - b.rank)
    .map(({ result }) => result);
}
