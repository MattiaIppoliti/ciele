import type { ApplicationScopeOption } from "@agent-hub/core";
import type { ApplicationArtifact, ApplicationConnector } from "../application-connectors";
import {
  applicationJsonRequest,
  isApplicationHttpStatus,
  applicationValueArray,
  normalizedApplicationText,
  observeHttpClient,
  openApplicationToken,
  optionalTrustedUrl,
  PROVIDER_PAGE_BUDGET,
  selectedApplicationScopes,
  trustedUrl,
  type ApplicationHttpClient,
  type ApplicationTokenRefresh,
} from "../application-provider-http";

const HOSTS = ["zendesk.com"];
const MAX_SCOPES = 500;
/** Every translation body travels with its article, so a page stays well under the 10 MB cap. */
const ARTICLES_PER_PAGE = 20;
/** Changed translations after which a claim stops asking for more pages. */
const ARTIFACTS_PER_CLAIM = 100;

const TOKEN_REFRESH: ApplicationTokenRefresh = {
  tokenUrl: (current) => `${current.baseUrl}/oauth/tokens`,
  allowedHosts: HOSTS,
};

type Item = Record<string, unknown>;

async function listPage(
  client: ApplicationHttpClient,
  accessToken: string,
  url: string,
  key: string,
  params: Record<string, string>,
  cursor: string
): Promise<{ items: Item[]; next: string }> {
  const request = new URL(url);
  for (const [name, value] of Object.entries(params)) request.searchParams.set(name, value);
  if (cursor) request.searchParams.set("page[after]", cursor);
  const page = await applicationJsonRequest<Item>(client, request.toString(), accessToken, HOSTS);
  // An unexpected shape must not read as an empty list: that would delete content.
  if (!Array.isArray(page[key])) throw new Error(`Zendesk returned no ${key} list`);
  const meta = (page.meta ?? {}) as { has_more?: boolean; after_cursor?: string | null };
  return {
    items: applicationValueArray(page, key),
    next: meta.has_more ? (meta.after_cursor ?? "") : "",
  };
}

async function listAll(
  client: ApplicationHttpClient,
  accessToken: string,
  url: string,
  key: string,
  limit: number
): Promise<Item[]> {
  const items: Item[] = [];
  let cursor = "";
  do {
    const page = await listPage(client, accessToken, url, key, { "page[size]": "100" }, cursor);
    items.push(...page.items);
    cursor = page.next;
  } while (cursor && items.length < limit);
  return items.slice(0, limit);
}

/** Fails closed: an article that does not state its audience is not public. */
function openToEveryone(article: Item): boolean {
  const { user_segment_id: segment, user_segment_ids: segments } = article;
  if (segment === undefined && segments === undefined) return false;
  return (segment ?? null) === null && (!Array.isArray(segments) || segments.length === 0);
}

export function zendeskConnector(baseClient: ApplicationHttpClient): ApplicationConnector {
  return {
    provider: "zendesk",
    async discoverScopes({ connection, onCredentialsRefreshed }) {
      const client = observeHttpClient(baseClient).client;
      const token = await openApplicationToken(
        "zendesk",
        connection,
        client,
        onCredentialsRefreshed,
        TOKEN_REFRESH
      );
      const { accessToken, baseUrl } = token.active;
      // Each brand's help center answers only on that brand's own subdomain.
      const brands = (
        await listAll(client, accessToken, `${baseUrl}/api/v2/brands`, "brands", MAX_SCOPES)
      ).filter(
        (brand) =>
          brand.active === true &&
          brand.has_help_center === true &&
          brand.help_center_state === "enabled" &&
          /^[a-z0-9-]+$/i.test(String(brand.subdomain ?? ""))
      );
      const scopes: ApplicationScopeOption[] = [];
      for (const brand of brands) {
        if (scopes.length >= MAX_SCOPES) break;
        const brandUrl = `https://${brand.subdomain}.zendesk.com`;
        const list = (key: string) =>
          listAll(
            client,
            accessToken,
            `${brandUrl}/api/v2/help_center/${key}`,
            key,
            MAX_SCOPES - scopes.length
          );
        const prefix = brands.length > 1 ? `${String(brand.name ?? brand.subdomain)} / ` : "";
        const add = (id: string, label: string, parentId: string | null) =>
          scopes.push({
            id,
            label: prefix + label,
            kind: "category",
            parentId,
            metadata: { baseUrl: brandUrl },
          });

        const categories = new Map<string, string>();
        for (const category of await list("categories")) {
          const id = String(category.id);
          categories.set(id, String(category.name ?? id));
          add(`category:${id}`, categories.get(id)!, null);
        }
        if (scopes.length >= MAX_SCOPES) break;
        const sections = new Map(
          (await list("sections")).map((section) => [String(section.id), section])
        );
        const path = (section: Item): string => {
          const parent = sections.get(String(section.parent_section_id));
          const above = parent ? path(parent) : categories.get(String(section.category_id));
          const name = String(section.name ?? section.id);
          return above ? `${above} / ${name}` : name;
        };
        for (const [id, section] of sections) {
          add(
            `section:${id}`,
            path(section),
            section.parent_section_id
              ? `section:${section.parent_section_id}`
              : `category:${section.category_id}`
          );
        }
      }
      return { scopes, refreshedCredentials: token.refreshed };
    },

    /**
     * A full scan each run. The incremental endpoint lists changed articles
     * only: it never says that one was archived, deleted or moved away.
     */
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
        "zendesk",
        connection,
        client,
        onCredentialsRefreshed,
        TOKEN_REFRESH
      );
      const { accessToken } = token.active;
      const selected = selectedApplicationScopes(applicationImport);
      const { checkpoint } = applicationImport;
      const scanStartedAt = String(
        checkpoint.scanStartedAt ?? syncStartedAt ?? new Date().toISOString()
      );
      let scopeIndex = Number(checkpoint.scopeIndex ?? 0);
      let cursor = String(checkpoint.cursor ?? "");
      let resumed = cursor !== "";

      const artifacts: ApplicationArtifact[] = [];
      const unchangedRemoteIds: string[] = [];
      const skipped: Array<{ remoteId: string; reason: string }> = [];
      const seen = new Set<string>();
      const localesByBrand = new Map<string, Set<string>>();

      for (
        let pages = 0;
        pages < PROVIDER_PAGE_BUDGET &&
        artifacts.length < ARTIFACTS_PER_CLAIM &&
        scopeIndex < selected.length;
        pages += 1
      ) {
        const scope = selected[scopeIndex];
        const brandUrl = new URL(trustedUrl(String(scope.metadata.baseUrl), HOSTS)).origin;
        const [kind, scopeId] = scope.id.split(":");
        // Read before the list on purpose: it fails when the help center itself
        // is unreachable, so a 404 below can only mean the scope was deleted.
        let locales = localesByBrand.get(brandUrl);
        if (!locales) {
          const response = await applicationJsonRequest<{ locales: string[] }>(
            client,
            `${brandUrl}/api/v2/help_center/locales`,
            accessToken,
            HOSTS
          );
          if (!Array.isArray(response.locales)) throw new Error("Zendesk returned no locales list");
          locales = new Set(response.locales);
          localesByBrand.set(brandUrl, locales);
        }

        let page: { items: Item[]; next: string };
        try {
          page = await listPage(
            client,
            accessToken,
            `${brandUrl}/api/v2/help_center/${kind === "section" ? "sections" : "categories"}/${encodeURIComponent(scopeId)}/articles`,
            "articles",
            {
              include: "translations",
              // Creation order cannot change while the scan is under way.
              sort_by: "created_at",
              sort_order: "asc",
              "page[size]": String(ARTICLES_PER_PAGE),
            },
            cursor
          );
        } catch (error) {
          if (resumed && isApplicationHttpStatus(error, 400)) {
            cursor = "";
            resumed = false;
            continue;
          }
          if (!isApplicationHttpStatus(error, 404)) throw error;
          page = { items: [], next: "" };
        }
        resumed = false;

        for (const article of page.items) {
          const isPublic = openToEveryone(article);
          const translations = applicationValueArray(article, "translations");
          for (const translation of translations.length ? translations : [article]) {
            const locale = String(translation.locale);
            const remoteId = `article:${article.id}:${locale}`;
            if (seen.has(remoteId)) continue;
            seen.add(remoteId);
            const skip = (reason: string) => skipped.push({ remoteId, reason });
            if (!isPublic) {
              skip("restricted_audience");
              continue;
            }
            // `hidden` is undocumented but returned beside `draft`.
            if (translation.draft || translation.hidden) {
              skip("draft");
              continue;
            }
            if (!locales.has(locale)) {
              skip("locale_disabled");
              continue;
            }
            const revision = String(translation.updated_at ?? "") || null;
            if (revision && knownArtifacts[remoteId]?.revision === revision) {
              unchangedRemoteIds.push(remoteId);
              continue;
            }
            const text = await normalizedApplicationText(String(translation.body ?? ""));
            if (!text) {
              skip("empty_article_content");
              continue;
            }
            artifacts.push({
              remoteId,
              title: String(translation.title || article.title || `Article ${article.id}`),
              text,
              canonicalUrl:
                optionalTrustedUrl(String(translation.html_url ?? ""), HOSTS) ??
                `${brandUrl}/hc/${locale}/articles/${article.id}`,
              revision,
              updatedAt: revision,
              metadata: {
                articleId: String(article.id),
                locale,
                sectionId: String(article.section_id ?? ""),
              },
            });
          }
        }
        cursor = page.next;
        if (!cursor) scopeIndex += 1;
      }

      const continuationRequired = scopeIndex < selected.length;
      return {
        artifacts,
        unchangedRemoteIds,
        skipped,
        checkpoint: continuationRequired ? { scopeIndex, cursor, scanStartedAt } : {},
        continuationRequired,
        completeSnapshotStartedAt: continuationRequired ? undefined : scanStartedAt,
        refreshedCredentials: token.refreshed,
        metrics: observed.metrics(),
      };
    },

    async revoke({ connection }) {
      // Renewed first: an expired access token cannot revoke itself, and its
      // refresh token would stay usable for weeks.
      const token = await openApplicationToken(
        "zendesk",
        connection,
        baseClient,
        undefined,
        TOKEN_REFRESH
      );
      const response = await baseClient(
        trustedUrl(`${token.active.baseUrl}/api/v2/oauth/tokens/current`, HOSTS),
        {
          method: "DELETE",
          headers: { authorization: `Bearer ${token.active.accessToken}` },
        }
      );
      if (!response.ok && response.status !== 400 && response.status !== 404) {
        throw new Error(`Provider revocation returned HTTP ${response.status}`);
      }
    },
  };
}
