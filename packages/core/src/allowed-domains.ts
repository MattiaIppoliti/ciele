/**
 * An Assistant's allowed domains: the websites that may embed its Widget.
 *
 * One rule, read by everything that writes the list (the Publish form, the
 * `assistants.update` operation behind `/api/v1`, the CLI and the MCP server)
 * and by everything that enforces it (the Widget page's `frame-ancestors`
 * policy and the Widget routes' origin check). The list holds bare host names.
 * A host name allows itself and its subdomains, on any port, over http or
 * https. An empty list allows every website, and a blank entry is no entry.
 *
 * The enforcing side normalises again on read. A Publication is an immutable
 * snapshot, so a list frozen before the write side normalised still holds
 * whatever was typed, and an entry spelled `https://Example.com/` has to mean
 * `example.com` there too, not "no website at all".
 */

const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
const HOST = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/;

/**
 * One entry as the host name it names, or null when it names none.
 *
 * A scheme, a path, a port, capital letters and a `*.` prefix are dropped,
 * because the comparison is on the host alone and a subdomain is always
 * included.
 */
export function allowedDomainHost(entry: string): string | null {
  const bare = entry.trim().replace(SCHEME, "").replace(/^\*\./, "");
  try {
    // The URL parser lower-cases, drops the port and path, and encodes an
    // internationalised name the way the browser sends it in `Origin`.
    const { hostname } = new URL(`https://${bare}`);
    return HOST.test(hostname) && !hostname.includes("..") ? hostname : null;
  } catch {
    return null;
  }
}

export interface AllowedDomains {
  /** Host names, in the order given, once each. */
  domains: string[];
  /** The entries that are not a host name, as given. */
  invalid: string[];
}

/** A list of entries, as an API caller sends it or as a row stores it. */
export function normalizeAllowedDomains(entries: readonly string[]): AllowedDomains {
  const domains: string[] = [];
  const invalid: string[] = [];
  for (const entry of entries) {
    if (!entry.trim()) continue;
    const host = allowedDomainHost(entry);
    if (!host) invalid.push(entry.trim());
    else if (!domains.includes(host)) domains.push(host);
  }
  return { domains, invalid };
}

/**
 * What a Member typed in Publish. Commas and line breaks separate entries. A
 * space does not: "my site.com" is one mistyped entry to point at, not the two
 * hosts "my" and "site.com".
 */
export function parseAllowedDomains(input: string): AllowedDomains {
  return normalizeAllowedDomains(input.split(/[,\n]+/));
}

/**
 * Whether the list allows every website: it is absent, empty, or holds only
 * blank entries. The write side drops a blank entry, so a Publication frozen
 * before it did must not read `[""]` as a list that no website is in.
 */
export function allowsEveryWebsite(allowedDomains: readonly string[] | undefined): boolean {
  return !allowedDomains || allowedDomains.every((entry) => !entry.trim());
}

/**
 * Whether a host name is covered by the list. An empty list covers every
 * host. An entry that is not a host name covers none, so a list that holds
 * only such entries covers no website.
 */
export function hostAllowed(
  host: string,
  allowedDomains: readonly string[] | undefined
): boolean {
  if (!allowedDomains || allowsEveryWebsite(allowedDomains)) return true;
  const name = host.toLowerCase();
  return allowedDomains.some((entry) => {
    const domain = allowedDomainHost(entry);
    return domain !== null && (name === domain || name.endsWith(`.${domain}`));
  });
}

/**
 * Whether the page at this address may embed the Widget. Takes an origin or
 * a full URL. With a list, an address that does not parse is refused.
 */
export function originAllowed(
  origin: string,
  allowedDomains: readonly string[] | undefined
): boolean {
  if (!allowedDomains || allowsEveryWebsite(allowedDomains)) return true;
  try {
    return hostAllowed(new URL(origin).hostname, allowedDomains);
  } catch {
    return false;
  }
}

/**
 * The longest `frame-ancestors` value a list may produce. The policy travels
 * in one response header, and a reverse proxy in front of a self-hosted
 * deployment can refuse a response whose headers do not fit its buffer.
 */
export const FRAME_ANCESTORS_MAX_CHARS = 4000;

/**
 * The `frame-ancestors` source list for the Widget page, or null when the
 * list is empty and every website may embed it.
 *
 * `'self'` is always there: the product's own pages may frame the Widget. Each
 * host gets both schemes and every port, the same breadth the origin check
 * has, so a site on plain http or on a development port is not refused by a
 * rule the Publish page never mentioned. A host that another entry already
 * covers as a subdomain is left out.
 */
export function widgetFrameAncestors(
  allowedDomains: readonly string[] | undefined
): string | null {
  if (!allowedDomains || allowsEveryWebsite(allowedDomains)) return null;
  const { domains } = normalizeAllowedDomains(allowedDomains);
  const sources = domains
    .filter((host) => !domains.some((other) => other !== host && host.endsWith(`.${other}`)))
    .flatMap((host) => [
      `http://${host}:*`,
      `https://${host}:*`,
      `http://*.${host}:*`,
      `https://*.${host}:*`,
    ]);
  return ["'self'", ...sources].join(" ");
}
