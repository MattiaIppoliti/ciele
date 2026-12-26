import type { ApplicationScopeOption, SelectedApplicationScope } from "@agent-hub/core";
import type { ApplicationArtifact, ApplicationConnector } from "../application-connectors";
import {
  applicationCredentials,
  applicationJsonRequest,
  applicationValueArray,
  isApplicationHttpStatus,
  normalizedApplicationText,
  observeHttpClient,
  openApplicationToken,
  optionalTrustedUrl,
  PROVIDER_PAGE_BUDGET,
  selectedApplicationScopes,
  type ApplicationHttpClient,
  type ApplicationTokenRefresh,
} from "../application-provider-http";

const API = "https://api.hubapi.com";
const HOSTS = ["api.hubapi.com"];
const VERSION = "2026-09";
const BLOGS = `/cms/blog-settings/${VERSION}/settings`;
const MAX_SCOPES = 500;
/** Every body travels with its list row, so a page stays well under the 10 MB cap. */
const ITEMS_PER_PAGE = 20;

const TOKEN_REFRESH: ApplicationTokenRefresh = {
  tokenUrl: `${API}/oauth/${VERSION}/token`,
  allowedHosts: HOSTS,
};

/** The two page kinds, both selected by the domain that serves them. */
const PAGE_KINDS = {
  site: {
    label: "Website pages",
    path: `/cms/pages/${VERSION}/site-pages`,
    used: "isUsedForSitePage",
  },
  landing: {
    label: "Landing pages",
    path: `/cms/pages/${VERSION}/landing-pages`,
    used: "isUsedForLandingPage",
  },
} as const;

type Item = Record<string, unknown>;

async function listPage(
  client: ApplicationHttpClient,
  accessToken: string,
  path: string,
  params: Record<string, string>,
  cursor: string
): Promise<{ items: Item[]; next: string; total: number }> {
  const url = new URL(`${API}${path}`);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  if (cursor) url.searchParams.set("after", cursor);
  const page = await applicationJsonRequest<Item>(client, url.toString(), accessToken, HOSTS);
  // An unexpected shape must not read as an empty list: that would delete content.
  if (!Array.isArray(page.results)) throw new Error(`HubSpot returned no results list for ${path}`);
  const paging = page.paging as { next?: { after?: string } } | undefined;
  return {
    items: applicationValueArray(page, "results"),
    // Returned already percent-encoded ("Mg%3D%3D").
    next: decodeURIComponent(paging?.next?.after ?? ""),
    total: Number(page.total),
  };
}

async function listAll(
  client: ApplicationHttpClient,
  accessToken: string,
  path: string
): Promise<Item[]> {
  const items: Item[] = [];
  let cursor = "";
  do {
    const page = await listPage(client, accessToken, path, { limit: "100" }, cursor);
    items.push(...page.items);
    cursor = page.next;
  } while (cursor && items.length < MAX_SCOPES);
  return items;
}

function hostOf(url: unknown): string {
  try {
    return new URL(String(url)).hostname.toLowerCase();
  } catch {
    return "";
  }
}

/** One list to scan. Domains of one page kind share a list, so it is read once. */
interface Feed {
  path: string;
  params: Record<string, string>;
  blogId?: string;
  hosts: string[];
}

function feedsOf(selected: SelectedApplicationScope[]): Feed[] {
  const feeds = new Map<string, Feed>();
  for (const { id } of selected) {
    const separator = id.indexOf(":");
    const kind = id.slice(0, separator);
    const value = id.slice(separator + 1);
    if (kind === "blog") {
      feeds.set(id, {
        path: `/cms/blogs/${VERSION}/posts`,
        params: { contentGroupId__eq: value },
        blogId: value,
        hosts: [],
      });
    } else if (kind === "site" || kind === "landing") {
      const feed = feeds.get(kind) ?? { path: PAGE_KINDS[kind].path, params: {}, hosts: [] };
      feed.hosts.push(value);
      feeds.set(kind, feed);
    } else {
      throw new Error("Unknown HubSpot selection");
    }
  }
  return [...feeds.values()];
}

const LIVE_STATES = new Set(["PUBLISHED", "PUBLISHED_AB", "PUBLISHED_OR_SCHEDULED"]);

/** Why an item is not something every visitor can read right now, or null. */
function notPublicReason(item: Item, now: number): string | null {
  const state = String(item.currentState ?? item.state ?? "");
  // A test's B side answers on the A side's URL with other text.
  if (/variant/i.test(`${state} ${item.abStatus ?? ""}`)) return "ab_test_variant";
  if (item.archivedInDashboard === true) return "archived";
  if (state.startsWith("SCHEDULED")) return "scheduled";
  if (!LIVE_STATES.has(state) || item.currentlyPublished === false || item.published === false) {
    return "not_published";
  }
  // PUBLISHED_OR_SCHEDULED covers both: only the date tells them apart.
  if (!(Date.parse(String(item.publishDate ?? "")) <= now)) return "scheduled";
  if (
    item.pageRedirected === true ||
    (item.pageExpiryEnabled === true && Number(item.pageExpiryDate || Infinity) <= now)
  ) {
    return "expired";
  }
  if (item.password) return "password_protected";
  if (item.publicAccessRulesEnabled === true) return "restricted_audience";
  // Fails closed: the flag is in every documented schema.
  return item.publicAccessRulesEnabled === false ? null : "audience_not_stated";
}

/** Module settings that are never prose, or that not every visitor sees. */
const SKIPPED_KEYS =
  /(^|_)(css|styles?|img|image|icon|logo|link|button|placeholder|form|smart|schema|path)(_|$)/i;
const TEXT_KEYS =
  /(^|_)(html|value|content|body|text|title|subtitle|heading|header|subheader|subheading|description|summary|caption|quote|question|answer)$/i;
const HUBL = /\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}/g;

/** The visible strings of a page's modules, in layout order. */
function moduleStrings(value: unknown, key = ""): string[] {
  if (typeof value === "string") {
    return TEXT_KEYS.test(key) || /<[a-z][^>]*>/i.test(value) ? [value] : [];
  }
  if (Array.isArray(value)) return value.flatMap((entry) => moduleStrings(entry, key));
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([childKey, child]) =>
    SKIPPED_KEYS.test(childKey) ? [] : moduleStrings(child, childKey)
  );
}

async function itemText(item: Item): Promise<string> {
  const parts = item.postBody
    ? [String(item.postBody)]
    : moduleStrings([item.layoutSections, item.widgets, item.widgetContainers]);
  const texts = await Promise.all(
    parts.map((part) => normalizedApplicationText(part.replace(HUBL, "")))
  );
  return texts.filter(Boolean).join("\n\n");
}

/**
 * Published CMS content: blog posts and pages. Knowledge base articles are
 * left out on purpose. The REST API for them is a beta that asks for write or
 * publish scopes, and the documented GraphQL fields never say whether an
 * article is public.
 */
export function hubSpotConnector(baseClient: ApplicationHttpClient): ApplicationConnector {
  return {
    provider: "hubspot",
    async discoverScopes({ connection, onCredentialsRefreshed }) {
      const client = observeHttpClient(baseClient).client;
      const token = await openApplicationToken(
        "hubspot",
        connection,
        client,
        onCredentialsRefreshed,
        TOKEN_REFRESH
      );
      const { accessToken } = token.active;
      const scopes: ApplicationScopeOption[] = [];
      for (const blog of await listAll(client, accessToken, BLOGS)) {
        if (blog.publicAccessRulesEnabled === true) continue;
        const language = blog.language ? ` (${blog.language})` : "";
        scopes.push({
          id: `blog:${blog.id}`,
          label: `Blog / ${String(blog.name || blog.publicTitle || blog.id)}${language}`,
          kind: "category",
          parentId: null,
          metadata: {},
        });
      }
      const domains = await listAll(client, accessToken, `/cms/domains/${VERSION}`);
      for (const [kind, { label, used }] of Object.entries(PAGE_KINDS)) {
        for (const domain of domains) {
          const host = String(domain.domain ?? "").toLowerCase();
          if (!host || domain[used] !== true) continue;
          scopes.push({
            id: `${kind}:${host}`,
            label: `${label} / ${host}`,
            kind: "site",
            parentId: null,
            metadata: {},
          });
        }
      }
      return { scopes: scopes.slice(0, MAX_SCOPES), refreshedCredentials: token.refreshed };
    },

    /** A full scan each run: no HubSpot list reports what was deleted or unpublished. */
    async synchronize({
      connection,
      applicationImport,
      syncStartedAt,
      knownArtifacts,
      onCredentialsRefreshed,
      onProgress,
    }) {
      const observed = observeHttpClient(baseClient, onProgress);
      const client = observed.client;
      const token = await openApplicationToken(
        "hubspot",
        connection,
        client,
        onCredentialsRefreshed,
        TOKEN_REFRESH
      );
      const { accessToken } = token.active;
      const feeds = feedsOf(selectedApplicationScopes(applicationImport));
      const { checkpoint } = applicationImport;
      const scanStartedAt = String(
        checkpoint.scanStartedAt ?? syncStartedAt ?? new Date().toISOString()
      );
      let feedIndex = Number(checkpoint.feedIndex ?? 0);
      let cursor = String(checkpoint.cursor ?? "");
      let feedTotal = Number(checkpoint.feedTotal ?? 0);
      let shifted = checkpoint.shifted === true;

      const artifacts: ApplicationArtifact[] = [];
      const unchangedRemoteIds: string[] = [];
      const skipped: Array<{ remoteId: string; reason: string }> = [];
      const seen = new Set<string>();
      const blogs = new Map<string, Item | null>();

      for (let pages = 0; pages < PROVIDER_PAGE_BUDGET && feedIndex < feeds.length; pages += 1) {
        const feed = feeds[feedIndex];
        let { hosts } = feed;
        if (feed.blogId) {
          let blog = blogs.get(feed.blogId);
          if (blog === undefined) {
            blog = await applicationJsonRequest<Item>(
              client,
              `${API}${BLOGS}/${encodeURIComponent(feed.blogId)}`,
              accessToken,
              HOSTS
            ).catch((error: unknown) => {
              if (isApplicationHttpStatus(error, 404)) return null;
              throw error;
            });
            blogs.set(feed.blogId, blog);
          }
          // Deleted or made private: its posts go unreported, so they are removed.
          if (!blog || blog.publicAccessRulesEnabled === true) {
            skipped.push({ remoteId: `blog:${feed.blogId}`, reason: "blog_not_available" });
            feedIndex += 1;
            cursor = "";
            continue;
          }
          hosts = [hostOf(blog.absoluteUrl)].filter(Boolean);
        }

        const page = await listPage(
          client,
          accessToken,
          feed.path,
          // Creation order cannot change while the scan is under way.
          { ...feed.params, sort: "createdAt", limit: String(ITEMS_PER_PAGE) },
          cursor
        );
        // The cursor is an offset: a deletion behind it pulls unread items back
        // over it. They are not gone, so this scan may not declare them so.
        if (!cursor) feedTotal = page.total;
        else if (page.total < feedTotal) shifted = true;

        const now = Date.now();
        for (const item of page.items) {
          const belongs = feed.blogId
            ? String(item.contentGroupId) === feed.blogId
            : hosts.includes(hostOf(item.url));
          const remoteId = `${feed.blogId ? "post" : "page"}:${item.id}`;
          if (!belongs || seen.has(remoteId)) continue;
          seen.add(remoteId);
          const reason = notPublicReason(item, now);
          if (reason) {
            skipped.push({ remoteId, reason });
            continue;
          }
          const revision = String(item.updatedAt ?? item.updated ?? "") || null;
          if (revision && knownArtifacts[remoteId]?.revision === revision) {
            unchangedRemoteIds.push(remoteId);
            continue;
          }
          const text = await itemText(item);
          if (!text) {
            skipped.push({ remoteId, reason: "empty_content" });
            continue;
          }
          // A page's `name` is internal to HubSpot; a post's is its headline.
          const titles = feed.blogId ? [item.name, item.htmlTitle] : [item.htmlTitle, item.name];
          artifacts.push({
            remoteId,
            title: String(titles.find(Boolean) ?? item.slug ?? item.id),
            text,
            canonicalUrl: optionalTrustedUrl(String(item.url ?? ""), hosts),
            revision,
            updatedAt: revision,
            // `authorName` is the user who last pressed Publish: left out.
            metadata: {
              contentId: String(item.id),
              language: String(item.language ?? ""),
              ...(feed.blogId ? { blogId: feed.blogId } : {}),
            },
          });
        }
        cursor = page.next;
        if (!cursor) feedIndex += 1;
      }

      const continuationRequired = feedIndex < feeds.length;
      return {
        artifacts,
        unchangedRemoteIds,
        skipped,
        checkpoint: continuationRequired
          ? { feedIndex, cursor, feedTotal, shifted, scanStartedAt }
          : {},
        continuationRequired,
        completeSnapshotStartedAt: continuationRequired || shifted ? undefined : scanStartedAt,
        refreshedCredentials: token.refreshed,
        metrics: observed.metrics(),
      };
    },

    async revoke({ connection }) {
      const { refreshToken, clientId, clientSecret } = applicationCredentials(connection);
      if (!refreshToken) return;
      const response = await baseClient(`${TOKEN_REFRESH.tokenUrl}/revoke`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: clientId ?? "",
          client_secret: clientSecret ?? "",
          token: refreshToken,
          token_type_hint: "refresh_token",
        }).toString(),
      });
      if (!response.ok && response.status !== 400 && response.status !== 404) {
        throw new Error(`Provider revocation returned HTTP ${response.status}`);
      }
    },
  };
}
