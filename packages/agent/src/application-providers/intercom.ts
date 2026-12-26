import { createHash } from "node:crypto";
import type { ApplicationScopeOption } from "@agent-hub/core";
import type { ApplicationArtifact, ApplicationConnector } from "../application-connectors";
import {
  applicationCredentials,
  applicationJsonRequest,
  isApplicationHttpStatus,
  normalizedApplicationText,
  observeHttpClient,
  openApplicationToken,
  optionalTrustedUrl,
  PROVIDER_PAGE_BUDGET,
  selectedApplicationScopes,
  trustedUrl,
  type ApplicationHttpClient,
} from "../application-provider-http";

const DEFAULT_BASE_URL = "https://api.intercom.io";
const HOSTS = ["api.intercom.io", "api.eu.intercom.io", "api.au.intercom.io"];
/** Pinned: before 2.16 an article does not state who may view it. */
const VERSION = "2.19";
const MAX_SCOPES = 500;
const COLLECTIONS_PER_PAGE = 150;
/** Every translation body travels with its article, so a page stays well under the 10 MB cap. */
const ARTICLES_PER_PAGE = 25;

type Item = Record<string, unknown>;
type Request = (path: string, params?: Record<string, number>) => Promise<Item>;

function requester(client: ApplicationHttpClient, accessToken: string, baseUrl?: string): Request {
  return (path, params = {}) => {
    const url = new URL(path, baseUrl ?? DEFAULT_BASE_URL);
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, String(value));
    return applicationJsonRequest<Item>(client, url.toString(), accessToken, HOSTS, {
      "intercom-version": VERSION,
    });
  };
}

/** An unexpected shape must not read as an empty list: that would delete content. */
function listOf(response: Item, what: string): Item[] {
  if (!Array.isArray(response.data)) throw new Error(`Intercom returned no ${what} list`);
  return response.data as Item[];
}

async function numberedPage(request: Request, path: string, page: number, perPage: number) {
  const response = await request(path, { page, per_page: perPage });
  const items = listOf(response, path);
  const totalPages = (response.pages as Item | undefined)?.total_pages;
  const total = response.total_count;
  if (typeof totalPages !== "number" || typeof total !== "number") {
    throw new Error(`Intercom returned no page count for ${path}`);
  }
  return { items, totalPages, total };
}

interface Collection {
  id: string;
  parentId: string | null;
  /** This collection and every one above it, outermost first. */
  path: string[];
  label: string;
  helpCenter: Item;
}

/** Every collection of a help center that is switched on, by id. */
async function openCollections(request: Request): Promise<Map<string, Collection>> {
  const helpCenters = new Map(
    listOf(await request("/help_center/help_centers"), "help centers")
      .filter((helpCenter) => helpCenter.website_turned_on === true)
      .map((helpCenter) => [String(helpCenter.id), helpCenter])
  );
  const raw = new Map<string, Item>();
  let expected: number | null = null;
  for (let page = 1, last = 1; page <= last; page += 1) {
    const { items, totalPages, total } = await numberedPage(
      request,
      "/help_center/collections",
      page,
      COLLECTIONS_PER_PAGE
    );
    // A shifted page would hide a collection, and its articles would be removed.
    if (expected !== null && total !== expected) {
      throw new Error("Intercom collections changed while they were being read");
    }
    expected = total;
    last = totalPages;
    for (const item of items) raw.set(String(item.id), item);
  }
  const collections = new Map<string, Collection>();
  for (const id of raw.keys()) {
    const chain: Item[] = [];
    for (
      let item = raw.get(id);
      item && !chain.includes(item);
      item = raw.get(String(item.parent_id))
    ) {
      chain.unshift(item);
    }
    // Only the outermost collection is sure to name its help center.
    const helpCenter = helpCenters.get(String(chain[0].help_center_id));
    if (!helpCenter) continue;
    const names = chain.map((item) => String(item.name || `Collection ${item.id}`));
    if (helpCenters.size > 1) {
      names.unshift(String(helpCenter.display_name || helpCenter.identifier || helpCenter.id));
    }
    collections.set(id, {
      id,
      parentId: chain.length > 1 ? String(chain.at(-2)!.id) : null,
      path: chain.map((item) => String(item.id)),
      label: names.join(" / "),
      helpCenter,
    });
  }
  return collections;
}

/** The article once per language; a single-language help center names no locale. */
function translationsOf(article: Item): Array<{ locale: string; content: Item }> {
  const contents = new Map<string, Item>([[String(article.default_locale ?? ""), article]]);
  for (const [locale, content] of Object.entries((article.translated_content ?? {}) as Item)) {
    if (content && typeof content === "object") contents.set(locale, content as Item);
  }
  if (contents.size > 1) contents.delete("");
  return [...contents].map(([locale, content]) => ({ locale, content }));
}

/**
 * Null is documented as "no audience configured", which a published article
 * shows to everyone. A missing field states nothing, so it is not public.
 */
function openToEveryone(article: Item, content: Item): boolean {
  const audience = article.help_center_audience;
  if (audience !== null && audience !== "everyone") return false;
  // The audience an AI answer may go to, which Ciele cannot check either.
  const targeted = content.audience_ids ?? [];
  return Array.isArray(targeted) && targeted.length === 0;
}

function hostOf(url: unknown): string[] {
  try {
    return [new URL(String(url)).hostname];
  } catch {
    return [];
  }
}

type Outcome = { artifact: ApplicationArtifact } | { skip: string } | "unchanged";

async function readTranslation(
  article: Item,
  { locale, content }: { locale: string; content: Item },
  helpCenters: Item[],
  remoteId: string,
  knownRevision: string | null | undefined
): Promise<Outcome> {
  if (!openToEveryone(article, content)) return { skip: "restricted_audience" };
  if (content.state !== "published") return { skip: "draft" };
  const enabled = helpCenters.some(
    ({ locales }) => !locale || !Array.isArray(locales) || locales.includes(locale)
  );
  if (!enabled) return { skip: "locale_disabled" };
  const text = await normalizedApplicationText(String(content.body ?? ""));
  if (!text) return { skip: "empty_article_content" };
  const title = String(content.title || article.title || `Article ${article.id}`);
  const canonicalUrl = optionalTrustedUrl(String(content.url ?? ""), [
    "intercom.help",
    ...helpCenters.flatMap((helpCenter) => hostOf(helpCenter.url)),
  ]);
  // Not updated_at: shared dynamic content changes the body without moving it.
  const revision = createHash("sha256")
    .update(JSON.stringify([title, text, canonicalUrl]))
    .digest("hex");
  if (revision === knownRevision) return "unchanged";
  const updatedAt = Number(content.updated_at);
  return {
    artifact: {
      remoteId,
      title,
      text,
      canonicalUrl,
      revision,
      updatedAt: updatedAt ? new Date(updatedAt * 1000).toISOString() : null,
      metadata: { articleId: String(article.id), locale: locale || null },
    },
  };
}

export function intercomConnector(baseClient: ApplicationHttpClient): ApplicationConnector {
  return {
    provider: "intercom",
    async discoverScopes({ connection }) {
      // Intercom tokens never expire and have no refresh token.
      const { active } = await openApplicationToken("intercom", connection, baseClient);
      const collections = await openCollections(
        requester(baseClient, active.accessToken, active.baseUrl)
      );
      const scopes: ApplicationScopeOption[] = [...collections.values()]
        .slice(0, MAX_SCOPES)
        .map(({ id, label, parentId }) => ({
          id: `collection:${id}`,
          label,
          kind: "category",
          parentId: parentId && `collection:${parentId}`,
          metadata: {},
        }));
      return { scopes };
    },

    /**
     * A full scan each run: Intercom has no delta feed, and its article list
     * takes no collection filter, so the whole workspace is read and filtered
     * here. The list is numbered pages, last updated first, which move while
     * they are read. Two rules keep an article from slipping between pages and
     * being removed as unseen: a total that shrank sends the scan back over the
     * pages that moved up, and the scan ends by reading again what was updated
     * since it began.
     */
    async synchronize({
      connection,
      applicationImport,
      syncStartedAt,
      knownArtifacts,
      onProgress,
    }) {
      const observed = observeHttpClient(baseClient, onProgress);
      const { active } = await openApplicationToken("intercom", connection, observed.client);
      const request = requester(observed.client, active.accessToken, active.baseUrl);
      const selected = new Set(
        selectedApplicationScopes(applicationImport).map((scope) => scope.id.split(":")[1])
      );
      const { checkpoint } = applicationImport;
      const scanStartedAt = String(
        checkpoint.scanStartedAt ?? syncStartedAt ?? new Date().toISOString()
      );
      let page = Number(checkpoint.page ?? 1);
      let total = Number(checkpoint.total ?? 0);
      let newest = Number(checkpoint.newest ?? 0);
      let rechecking = checkpoint.rechecking === true;
      let done = false;

      const collections = await openCollections(request);
      // Keyed so that a second reading in the same claim, the newer one, wins.
      const outcomes = new Map<string, Outcome>();

      for (let pages = 0; pages < PROVIDER_PAGE_BUDGET && !done; pages += 1) {
        let list: Awaited<ReturnType<typeof numberedPage>>;
        try {
          list = await numberedPage(request, "/articles", page, ARTICLES_PER_PAGE);
        } catch (error) {
          // The page a claim resumes from may no longer exist.
          if (pages > 0 || page === 1 || !isApplicationHttpStatus(error, 400)) throw error;
          page = 1;
          continue;
        }
        for (const article of list.items) {
          const parents = (Array.isArray(article.parent_ids) ? article.parent_ids : [])
            .map((id) => collections.get(String(id)))
            .filter((parent) => parent !== undefined)
            .filter((parent) => parent.path.some((id) => selected.has(id)));
          if (parents.length === 0) continue;
          const helpCenters = parents.map((parent) => parent.helpCenter);
          for (const translation of translationsOf(article)) {
            const remoteId = ["article", article.id, translation.locale].filter(Boolean).join(":");
            outcomes.set(
              remoteId,
              await readTranslation(
                article,
                translation,
                helpCenters,
                remoteId,
                knownArtifacts[remoteId]?.revision
              )
            );
          }
        }

        newest ||= Number(list.items[0]?.updated_at ?? 0);
        const removed = Math.max(0, total - list.total);
        total = list.total;
        const oldestHere = Number(list.items.at(-1)?.updated_at ?? 0);
        if (removed > 0 && page > 1) {
          page = Math.max(1, page - Math.ceil(removed / ARTICLES_PER_PAGE));
        } else if (page < list.totalPages && !(rechecking && oldestHere < newest)) {
          page += 1;
        } else if (!rechecking && list.totalPages > 1) {
          rechecking = true;
          page = 1;
        } else {
          done = true;
        }
      }

      const artifacts: ApplicationArtifact[] = [];
      const unchangedRemoteIds: string[] = [];
      const skipped = [...selected]
        .filter((id) => done && !collections.has(id))
        .map((id) => ({ remoteId: `collection:${id}`, reason: "collection_not_available" }));
      for (const [remoteId, outcome] of outcomes) {
        if (outcome === "unchanged") unchangedRemoteIds.push(remoteId);
        else if ("skip" in outcome) skipped.push({ remoteId, reason: outcome.skip });
        else artifacts.push(outcome.artifact);
      }
      return {
        artifacts,
        unchangedRemoteIds,
        skipped,
        checkpoint: done ? {} : { page, total, newest, rechecking, scanStartedAt },
        continuationRequired: !done,
        completeSnapshotStartedAt: done ? scanStartedAt : undefined,
        metrics: observed.metrics(),
      };
    },

    /** Uninstalls the app from the workspace, the only revocation Intercom offers. */
    async revoke({ connection }) {
      const { accessToken } = applicationCredentials(connection);
      const response = await baseClient(trustedUrl(`${DEFAULT_BASE_URL}/auth/uninstall`, HOSTS), {
        method: "POST",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${accessToken}`,
          "content-type": "application/json",
        },
      });
      // 401 is a token that is already revoked.
      if (!response.ok && ![400, 401, 404].includes(response.status)) {
        throw new Error(`Provider revocation returned HTTP ${response.status}`);
      }
    },
  };
}
