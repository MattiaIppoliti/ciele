/**
 * Supabase Auth records the user agent of whoever signs in or refreshes, and
 * that is always our own server. Passing the browser's on is what lets the
 * sessions list name the device.
 */
export function deviceHeaders(requestHeaders: Pick<Headers, "get">): Record<string, string> {
  const userAgent = requestHeaders.get("user-agent");
  return userAgent ? { "User-Agent": userAgent.slice(0, 400) } : {};
}

/** First match wins: Edge and Opera also say Chrome, and Chrome also says Safari. */
const BROWSERS: [RegExp, string][] = [
  [/Edg(?:e|A|iOS)?\//, "Edge"],
  [/OPR\/|Opera/, "Opera"],
  [/SamsungBrowser\//, "Samsung Internet"],
  [/Electron\//, "Ciele Desktop"],
  [/Firefox\/|FxiOS\//, "Firefox"],
  [/Chrome\/|CriOS\//, "Chrome"],
  [/Version\/.*Safari\//, "Safari"],
];

/** iPhone and iPad say "like Mac OS X", Android says "Linux". */
const SYSTEMS: [RegExp, string][] = [
  [/iPhone/, "iPhone"],
  [/iPad/, "iPad"],
  [/Android/, "Android"],
  [/Windows/, "Windows"],
  [/CrOS/, "ChromeOS"],
  [/Mac OS X|Macintosh/, "macOS"],
  [/Linux/, "Linux"],
];

/** "Chrome on macOS", or "Unknown device" for anything it does not know. */
export function deviceLabel(userAgent: string | null | undefined): string {
  const find = (table: [RegExp, string][]) => table.find(([pattern]) => pattern.test(userAgent ?? ""))?.[1];
  const browser = find(BROWSERS);
  const system = find(SYSTEMS);
  if (browser && system) return `${browser} on ${system}`;
  return browser ?? system ?? "Unknown device";
}
