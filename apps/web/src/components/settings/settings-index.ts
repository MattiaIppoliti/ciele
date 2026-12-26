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
  "profile.presence": { tab: "profile", label: "Show when I am here", description: "Colleagues see when you have the same conversation open. If you turn this off, you do not see them either. Taking over a conversation always shows your name.", keywords: "presence online visibility hide privacy" },

  "security.app": { tab: "security", label: "Authenticator app", description: "Ask for a code from your phone after your password.", keywords: "two-factor 2fa mfa totp two-step verification sign-in" },
  "security.codes": { tab: "security", label: "Recovery codes", description: "Sign in without your phone. Each code works once.", keywords: "two-factor 2fa backup lost phone" },
  "security.sessions": { tab: "security", label: "Sign out all other devices", description: "This device stays signed in.", keywords: "sessions active devices browsers log out" },

  "preferences.mode": { tab: "preferences", label: "Theme", description: "System follows this device's light or dark setting.", keywords: "dark light mode appearance night" },
  "preferences.color": { tab: "preferences", label: "Theme color", description: "Colors buttons, links, selected items, focus and charts.", keywords: "accent colour blue violet rose orange green teal" },
  "preferences.palette": { tab: "preferences", label: "Surface", description: "The tint of the background, panels and cards.", keywords: "color palette midnight mist blue background" },
  "preferences.font": { tab: "preferences", label: "Interface font", description: "Used across the console. Code and IDs keep their own font.", keywords: "typeface text inter mono serif" },
  "preferences.density": { tab: "preferences", label: "Density", description: "Compact tightens spacing to fit more rows. It applies with a mouse or trackpad on a wide window.", keywords: "compact comfortable spacing rows size" },
  "preferences.layout": { tab: "preferences", label: "Layout style", description: "Phones always use Classic.", keywords: "modern classic panel rounded frame" },
  "preferences.motion": { tab: "preferences", label: "Reduce motion", description: "Turns off sliding and fading in the console. Small icon animations stay.", keywords: "animation accessibility" },
  "preferences.start-page": { tab: "preferences", label: "Open the console on", description: "Used when you sign in, open the console address or select Home. Saved in this browser.", keywords: "start page home landing first dashboard assistants" },
  "preferences.date-format": { tab: "preferences", label: "Date format", description: "The order and separators of every date in the console.", keywords: "day month year iso calendar regional" },

  "sidebar.groups": { tab: "sidebar", label: "Sidebar groups", description: "Rename groups, move pages and hide the ones you do not use.", keywords: "navigation menu order reorder hide rename" },
  "sidebar.counts": { tab: "sidebar", label: "Show counts", description: "Numbers beside Inbox, My Tasks, Notifications, Teammates and Alerts.", keywords: "badge unread red number" },
  "sidebar.hints": { tab: "sidebar", label: "Shortcut hints", description: "Show the keys that open a page, such as G then I.", keywords: "keyboard keys" },

  // One per event of core's NOTIFICATION_EVENTS; settings-index.test.ts holds the two together.
  "notifications.visitor_waiting": { tab: "notifications", label: "A Visitor is waiting for me", description: "Set yourself to Away to stop these.", keywords: "email alert live operator help desk" },
  "notifications.conversation_given": { tab: "notifications", label: "A conversation is assigned to me", description: "Someone else gives you a conversation in the Inbox.", keywords: "email alert inbox" },
  "notifications.target_warning": { tab: "notifications", label: "A conversation is close to or past its response target", description: "It goes to whoever answers for the conversation.", keywords: "email alert sla first reply solve time" },
  "notifications.mentioned": { tab: "notifications", label: "Someone mentions me", description: "In a comment, a task description or an internal note.", keywords: "email alert" },
  "notifications.task_assigned": { tab: "notifications", label: "A task is assigned to me", description: "Someone else gives you a task in a project you can see.", keywords: "email alert" },
  "notifications.task_commented": { tab: "notifications", label: "Someone comments on my task", description: "A task you created or work on.", keywords: "email alert" },
  "notifications.task_updated": { tab: "notifications", label: "The status of my task changes", description: "A task you created or work on.", keywords: "email alert" },
  "notifications.improvement_assigned": { tab: "notifications", label: "An improvement is assigned to me", keywords: "email alert" },
  "notifications.improvement_closed": { tab: "notifications", label: "An improvement I reported is done", keywords: "email alert" },
  "notifications.approval_waiting": { tab: "notifications", label: "An AI teammate needs my approval", description: "The email waits 10 minutes, in case you decide before.", keywords: "email alert approve routine" },
  "notifications.alerts": { tab: "notifications", label: "An alert needs attention", description: "At most once a day for the same problem.", keywords: "email health integration failure" },
  "notifications.routine_failed": { tab: "notifications", label: "My routine failed", keywords: "email alert teammate" },
  "notifications.export_ready": { tab: "notifications", label: "My export is ready", description: "Scheduled exports always email the people chosen in the schedule.", keywords: "email alert insights download" },
  "notifications.delivery": { tab: "notifications", label: "Email delivery", description: "Approvals and response targets are always sent as they happen.", keywords: "daily summary digest once a day" },

  "general.name": { tab: "general", label: "Organization name", keywords: "workspace company rename" },
  "branding.enabled": { tab: "branding", label: "Use branding outside the console", description: "Applies to emails Ciele sends to your members, invitation pages and link previews.", keywords: "white label brand" },
  "branding.logo": { tab: "branding", label: "Square logo", description: "Shown at 72 x 72, also in the sidebar and the organization switcher. PNG, JPEG, GIF or WebP, up to 2 MB.", keywords: "brand image icon logo" },
  "branding.fallback": { tab: "branding", label: "When there is no logo", keywords: "initial letter avatar" },
  "branding.wide": { tab: "branding", label: "Wide logo", description: "Shown at up to 232 x 48. PNG or JPEG, up to 2 MB.", keywords: "brand image email header" },
  "branding.social": { tab: "branding", label: "Social image", description: "Shown when someone shares a link. At least 500 x 260; 1200 x 624 looks sharper. PNG or JPEG, up to 2 MB.", keywords: "open graph link preview share" },
  "branding.color": { tab: "branding", label: "Brand color", description: "New assistants start with this color. Assistants you already have do not change.", keywords: "colour hex accent" },
  "general.require-two-factor": { tab: "general", label: "Require two-factor sign-in", description: "Everyone in this organization must use it. People without it are asked to set it up before they can continue. API keys keep working.", keywords: "2fa mfa security authenticator enforce policy" },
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
