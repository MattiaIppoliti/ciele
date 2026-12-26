/**
 * Was this request sent by one of our own pages?
 *
 * For a route handler that changes something on the strength of the session
 * cookie alone. A Server Action gets this check from the framework; a route
 * handler has to ask. The rule is the framework's own: a browser sends
 * `Origin` on every cross-origin request and on every same-origin POST, and a
 * page cannot forge it, nor `Host` or `X-Forwarded-Host`. So an `Origin` that
 * names another host is another site's page, and is refused. A request with
 * no `Origin` is not a browser's cross-site request, and carries no ambient
 * cookie to abuse, so it is let through to the session check.
 */
export function isSameOriginRequest(headers: Pick<Headers, "get">): boolean {
  if (headers.get("sec-fetch-site") === "cross-site") return false;
  const origin = headers.get("origin");
  if (!origin) return true;
  // Behind a proxy the public host is the forwarded one. A list is the first
  // hop's value followed by each proxy's.
  const host = (headers.get("x-forwarded-host")?.split(",")[0] ?? headers.get("host") ?? "").trim().toLowerCase();
  if (!host) return false;
  try {
    return new URL(origin).host.toLowerCase() === host;
  } catch {
    // "null" (a sandboxed frame, a file) and anything unparseable.
    return false;
  }
}
