import { hostAllowed } from "@agent-hub/core";

/**
 * Which websites the Widget was recently loaded from, read off the page each
 * Conversation says it started on. It exists for one warning: Publish asks
 * before saving allowed domains that leave out a website still in use, because
 * the list is enforced and that website's Widget stops loading.
 *
 * A sample, not a census: the newest Conversations of the window. A website
 * nobody chatted from is not in it, so no warning never means "safe".
 */

/** How far back "recently" reaches. */
export const EMBED_SITES_WINDOW_DAYS = 30;
/** How many of the newest Conversations are read for it. */
export const EMBED_SITES_SAMPLE = 100;
const MAX_HOSTS = 20;

/** The first day of the window, as the Inbox `from` filter takes it. */
export function embedSitesFrom(now: Date): string {
  const from = new Date(now.getTime() - EMBED_SITES_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  return from.toISOString().slice(0, 10);
}

/** Distinct host names of the pages those Conversations started on, newest first. */
export function recentEmbedHosts(
  conversations: readonly { metadata?: { launchUrl?: string } | null }[]
): string[] {
  const hosts: string[] = [];
  for (const conversation of conversations) {
    const address = conversation.metadata?.launchUrl;
    if (!address || !URL.canParse(address)) continue;
    const url = new URL(address);
    if (url.protocol !== "http:" && url.protocol !== "https:") continue;
    const host = url.hostname.toLowerCase();
    if (host && !hosts.includes(host)) hosts.push(host);
    if (hosts.length === MAX_HOSTS) break;
  }
  return hosts;
}

/**
 * The recent hosts a list would shut out. An empty list shuts out nothing.
 * `ownHost` is the product itself: a Widget opened directly on it is never
 * subject to the list, so it is never a website to warn about.
 */
export function unlistedEmbedHosts(
  recentHosts: readonly string[],
  allowedDomains: readonly string[],
  ownHost: string | null
): string[] {
  if (allowedDomains.length === 0) return [];
  return recentHosts.filter((host) => host !== ownHost && !hostAllowed(host, allowedDomains));
}

/** "a.example", "a.example and b.example", "a.example, b.example and 3 more". */
export function listHosts(hosts: readonly string[]): string {
  if (hosts.length <= 2) return hosts.join(" and ");
  if (hosts.length === 3) return `${hosts[0]}, ${hosts[1]} and ${hosts[2]}`;
  return `${hosts[0]}, ${hosts[1]} and ${hosts.length - 2} more`;
}
