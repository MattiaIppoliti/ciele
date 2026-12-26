/**
 * The page the console opens on, chosen per person in Settings, Preferences.
 * `/`, Home and `G H` all follow it. A cookie, because the middleware answers `/`
 * before any page runs.
 */
export const START_PAGES = {
  assistants: { label: "Assistants", path: "/assistants" },
  dashboard: { label: "Dashboard", path: "/dashboard" },
} as const;
export type StartPage = keyof typeof START_PAGES;

export const START_PAGE_COOKIE = "ciele.start-page";

export function parseStartPage(raw: string | null | undefined): StartPage {
  return raw === "dashboard" ? "dashboard" : "assistants";
}
