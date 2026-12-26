/**
 * Whether a website Source's address can be crawled at all, asked before the
 * Source exists. The crawler refuses anything that is not a plain HTTP(S)
 * address, but it refuses after the row is written: a typo used to leave a
 * Source in Error that cannot be repaired, because a Source's address is fixed
 * once it is created. Client- and server-safe.
 */
export function websiteUrlProblem(raw: string): string | null {
  const value = raw.trim();
  if (!value) return "Enter the website address";
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "Enter a full website address that starts with https://";
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return "Enter a website address that starts with https:// or http://";
  }
  if (url.username || url.password) {
    return "Remove the username and password from the website address";
  }
  return null;
}

/**
 * What the form says when an "Add website" did not start its crawl. A Source
 * that was taken back (the crawler refused the address) and one that stayed
 * (an allowance, a crawler that is not set up) are different outcomes, and the
 * Member has to know whether there is a row to retry or an address to correct.
 */
export function websiteNotStartedMessage(result: { created: boolean; reason: string }): string {
  return result.created
    ? `Website added, but the crawl did not start. ${result.reason}`
    : `Website not added. ${result.reason}`;
}
