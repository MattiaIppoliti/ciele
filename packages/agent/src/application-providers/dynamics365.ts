import type { ApplicationScopeOption, SelectedApplicationScope } from "@agent-hub/core";
import type {
  ApplicationArtifact,
  ApplicationConnector,
  ApplicationCredentials,
} from "../application-connectors";
import {
  ApplicationAccessDeniedError,
  MICROSOFT_TOKEN_REFRESH,
  PROVIDER_PAGE_BUDGET,
  applicationJsonRequest,
  applicationValueArray,
  normalizedApplicationText,
  observeHttpClient,
  openApplicationToken,
  optionalTrustedUrl,
  selectedApplicationScopes,
  type ApplicationHttpClient,
} from "../application-provider-http";

const ALL_ARTICLES = "all:published";
const MAX_OPTIONS = 500;
const PAGE_SIZE = 100;
/** No further list page is opened in a claim that has downloaded this many bodies. */
const BODY_TARGET = 50;

/**
 * State 3 is Published, whatever its status reason. Dataverse keeps one
 * version published at a time and marks a newer draft as `islatestversion`,
 * so filtering on that flag would drop the live article while its successor is
 * being written. Root articles are containers that duplicate the first version.
 */
const PUBLISHED = (prefix = "") =>
  `${prefix}statecode eq 3 and ${prefix}isinternal eq false and ${prefix}isrootarticle eq false`;

function dataverse(client: ApplicationHttpClient, credentials: ApplicationCredentials) {
  if (!credentials.baseUrl) throw new Error("Dynamics 365 environment URL is missing");
  const baseUrl = new URL(credentials.baseUrl).origin;
  const host = new URL(baseUrl).hostname;
  return {
    baseUrl,
    host,
    /** `%20` and not `+`: a plus sign is literal in an OData expression. */
    url: (path: string, query: Record<string, string>) =>
      `${baseUrl}/api/data/v9.2/${path}?${Object.entries(query)
        .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
        .join("&")}`,
    get: (url: string, pageSize?: number) =>
      applicationJsonRequest<Record<string, unknown>>(client, url, credentials.accessToken, [host], {
        "odata-version": "4.0",
        "odata-maxversion": "4.0",
        ...(pageSize ? { prefer: `odata.maxpagesize=${pageSize}` } : {}),
      }),
  };
}

function nextLink(page: Record<string, unknown>): string | null {
  return page["@odata.nextLink"] ? String(page["@odata.nextLink"]) : null;
}

function categoryOptions(rows: Array<Record<string, unknown>>): ApplicationScopeOption[] {
  const byId = new Map(rows.map((row) => [String(row.categoryid), row]));
  return rows.map((row) => {
    const path: string[] = [];
    const visited = new Set<string>();
    let id: string | null = String(row.categoryid);
    while (id && byId.has(id) && !visited.has(id)) {
      visited.add(id);
      const current: Record<string, unknown> = byId.get(id)!;
      path.unshift(String(current.title ?? id));
      id = current._parentcategoryid_value ? String(current._parentcategoryid_value) : null;
    }
    const parent = String(row._parentcategoryid_value ?? "");
    return {
      id: `category:${String(row.categoryid)}`,
      label: `Category: ${path.join(" / ")}`,
      kind: "category",
      parentId: byId.has(parent) ? `category:${parent}` : null,
      metadata: { categoryId: String(row.categoryid) },
    };
  });
}

/**
 * The scans that together read the selection. Languages and categories are
 * separate scans, and the second excludes what the first covers, so an article
 * in both is read once.
 */
function scanFilters(scopes: SelectedApplicationScope[], scanStartedAt: string): string[] {
  const base =
    `${PUBLISHED()} and (expirationdate eq null or expirationdate gt ${scanStartedAt})`;
  if (scopes.some((scope) => scope.id === ALL_ARTICLES)) return [base];
  const ids = (key: string) =>
    scopes.flatMap((scope) => (scope.metadata[key] ? [String(scope.metadata[key])] : []));
  const languages = ids("languageId");
  const categories = ids("categoryId");
  const filters: string[] = [];
  if (languages.length > 0) {
    filters.push(
      `${base} and (${languages.map((id) => `_languagelocaleid_value eq ${id}`).join(" or ")})`
    );
  }
  if (categories.length > 0) {
    filters.push(
      [
        base,
        ...languages.map((id) => `_languagelocaleid_value ne ${id}`),
        `knowledgearticle_category/any(c:${categories
          .map((id) => `c/categoryid eq ${id}`)
          .join(" or ")})`,
      ].join(" and ")
    );
  }
  return filters;
}

export function dynamics365Connector(baseClient: ApplicationHttpClient): ApplicationConnector {
  return {
    provider: "dynamics365",
    async discoverScopes({ connection, onCredentialsRefreshed }) {
      const client = observeHttpClient(baseClient).client;
      const token = await openApplicationToken(
        "dynamics365",
        connection,
        client,
        onCredentialsRefreshed,
        MICROSOFT_TOKEN_REFRESH
      );
      const api = dataverse(client, token.active);
      const list = async (url: string, limit: number) => {
        const rows: Array<Record<string, unknown>> = [];
        let next: string | null = url;
        while (next && rows.length < limit) {
          const page: Record<string, unknown> = await api.get(next, limit);
          rows.push(...applicationValueArray(page, "value"));
          next = nextLink(page);
        }
        return rows.slice(0, limit);
      };
      const languages = await list(
        api.url("languagelocale", {
          $select: "languagelocaleid,name",
          $filter: `knowledgearticle_languagelocaleid/any(a:${PUBLISHED("a/")})`,
          $orderby: "name,languagelocaleid",
        }),
        MAX_OPTIONS
      );
      const categories = await list(
        api.url("categories", {
          $select: "categoryid,title,_parentcategoryid_value",
          $orderby: "title,categoryid",
        }),
        MAX_OPTIONS
      );
      const scopes: ApplicationScopeOption[] = [
        {
          id: ALL_ARTICLES,
          label: "All published articles",
          kind: "knowledge_base",
          parentId: null,
          metadata: {},
        },
        ...languages.map((row): ApplicationScopeOption => {
          const id = String(row.languagelocaleid);
          return {
            id: `language:${id}`,
            label: `Language: ${String(row.name ?? id)}`,
            kind: "language",
            parentId: null,
            metadata: { languageId: id },
          };
        }),
        ...categoryOptions(categories),
      ];
      return { scopes: scopes.slice(0, MAX_OPTIONS), refreshedCredentials: token.refreshed };
    },
    async synchronize({
      connection,
      applicationImport,
      syncStartedAt,
      knownArtifacts,
      onCredentialsRefreshed,
      onProgress,
    }) {
      const observed = observeHttpClient(baseClient, onProgress);
      const token = await openApplicationToken(
        "dynamics365",
        connection,
        observed.client,
        onCredentialsRefreshed,
        MICROSOFT_TOKEN_REFRESH
      );
      const api = dataverse(observed.client, token.active);
      const { checkpoint } = applicationImport;
      const scanStartedAt = String(
        checkpoint.scanStartedAt ?? syncStartedAt ?? new Date().toISOString()
      );
      const filters = scanFilters(selectedApplicationScopes(applicationImport), scanStartedAt);
      let scan = Number(checkpoint.scan ?? 0);
      let nextUrl = checkpoint.nextUrl ? String(checkpoint.nextUrl) : null;
      const artifacts: ApplicationArtifact[] = [];
      const unchangedRemoteIds: string[] = [];
      const skipped: Array<{ remoteId: string | null; reason: string }> = [];
      let bodies = 0;
      for (
        let pages = 0;
        scan < filters.length && pages < PROVIDER_PAGE_BUDGET && bodies < BODY_TARGET;
        pages += 1
      ) {
        // Bodies are read one by one: they embed images, and a page of them
        // could exceed the response limit.
        const page = await api.get(
          nextUrl ??
            api.url("knowledgearticles", {
              $select: "knowledgearticleid,title,articlepublicnumber,modifiedon",
              $filter: filters[scan],
              $orderby: "knowledgearticleid",
            }),
          PAGE_SIZE
        );
        for (const item of applicationValueArray(page, "value")) {
          const remoteId = String(item.knowledgearticleid ?? "");
          if (!remoteId) continue;
          // Not `versionnumber`: view and rating counters live on the same row.
          const revision = String(item.modifiedon ?? "") || null;
          if (revision && knownArtifacts[remoteId]?.revision === revision) {
            unchangedRemoteIds.push(remoteId);
            continue;
          }
          bodies += 1;
          let content: string;
          try {
            const detail = await api.get(
              api.url(`knowledgearticles(${encodeURIComponent(remoteId)})`, { $select: "content" })
            );
            content = String(detail.content ?? "");
          } catch (error) {
            if (!(error instanceof ApplicationAccessDeniedError)) throw error;
            skipped.push({ remoteId, reason: "access_denied" });
            continue;
          }
          const text = await normalizedApplicationText(content);
          if (!text) {
            skipped.push({ remoteId, reason: "empty_article_content" });
            continue;
          }
          const number = String(item.articlepublicnumber ?? "");
          artifacts.push({
            remoteId,
            title: String(item.title ?? "").trim() || number || remoteId,
            text,
            canonicalUrl: optionalTrustedUrl(
              `${api.baseUrl}/main.aspx?etn=knowledgearticle&pagetype=entityrecord&id=%7B${encodeURIComponent(remoteId)}%7D`,
              [api.host]
            ),
            revision,
            updatedAt: revision,
            metadata: { number },
          });
        }
        nextUrl = nextLink(page);
        if (!nextUrl) scan += 1;
      }
      const continuationRequired = scan < filters.length;
      return {
        artifacts,
        unchangedRemoteIds,
        skipped,
        checkpoint: continuationRequired
          ? { scan, nextUrl, scanStartedAt }
          : { syncedAt: new Date().toISOString() },
        continuationRequired,
        completeSnapshotStartedAt: continuationRequired ? undefined : scanStartedAt,
        refreshedCredentials: token.refreshed,
        metrics: observed.metrics(),
      };
    },
  };
}
