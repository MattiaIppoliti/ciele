const BASE = "https://internal.invalid";

/**
 * Never redirect a session flow to a different origin or protocol.
 *
 * The value is resolved the way the browser will resolve it, not matched as a
 * string: a URL parser reads `\` as `/` and drops tabs and newlines, so
 * `/\host` passes a "starts with one slash" check and still leaves the site.
 */
export function internalPath(value: string, fallback: string): string {
  if (!value.startsWith("/") || !URL.canParse(value, BASE)) return fallback;
  const url = new URL(value, BASE);
  // Dot segments collapse while parsing: `/.//host` comes out as `//host`.
  if (url.origin !== BASE || url.pathname.startsWith("//")) return fallback;
  return url.pathname + url.search + url.hash;
}
