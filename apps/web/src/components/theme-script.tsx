// Renders a blocking inline script that sets the theme class on <html> before
// first paint, avoiding a flash of the wrong theme.
//
// Mounted in the ROOT layout only. The root layout is above every client
// navigation boundary, so React never re-renders it on the client, that
// matters because a <script> element created during a client render is never
// executed and React 19 warns ("Encountered a script tag while rendering React
// component"). Mounting it in a nested layout, the (marketing) group's, say,
// triggers that warning on any client nav into it, and next/script's
// `beforeInteractive` strategy is likewise only supported in the root layout.
//
// Because it is global, the script itself scopes theming: auth pages and the
// published widget must stay light. What it reads is `lib/appearance/preferences`.

import { themeInitScript } from "@/lib/appearance/preferences";
import { MARKETING_PATH_PREFIXES } from "@/lib/console-routes";

const UNTHEMED = ["/login", "/signup", "/onboarding", "/join", "/widget"];

const THEME_INIT = themeInitScript(UNTHEMED, MARKETING_PATH_PREFIXES);

export function ThemeScript() {
  return <script id="theme-init" dangerouslySetInnerHTML={{ __html: THEME_INIT }} />;
}
