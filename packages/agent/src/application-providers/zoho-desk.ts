import type { ApplicationScopeOption } from "@agent-hub/core";
import type {
  ApplicationArtifact,
  ApplicationConnector,
  ApplicationCredentials,
} from "../application-connectors";
import {
  ApplicationAccessDeniedError,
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
  type ApplicationTokenRefresh,
} from "../application-provider-http";

/** Data centers whose account server and Desk API both live on this domain. */
const DATA_CENTERS = [
  "zoho.com",
  "zoho.eu",
  "zoho.in",
  "zoho.com.au",
  "zoho.jp",
  "zohocloud.ca",
  "zoho.sa",
  "zoho.uk",
  "zoho.sg",
  "zoho.ae",
];
const MAX_SCOPES = 500;
const TRANSLATIONS_PER_PAGE = 50;
/** Bodies come one request each: past this many, a claim asks for no more pages. */
const BODIES_PER_CLAIM = 60;
const TOKEN_THROTTLE_SECONDS = "600";

type Item = Record<string, unknown>;

function dataCenter(credentials: ApplicationCredentials) {
  const host = credentials.baseUrl ? new URL(credentials.baseUrl).hostname : "";
  const domain = DATA_CENTERS.find((candidate) => host === `desk.${candidate}`);
  if (!domain) throw new Error("Connector refused an unknown Zoho data center");
  return { desk: `desk.${domain}`, accounts: `accounts.${domain}` };
}

const TOKEN_REFRESH: ApplicationTokenRefresh = {
  tokenUrl: (current) => `https://${dataCenter(current).accounts}/oauth/v2/token`,
  allowedHosts: (current) => [dataCenter(current).accounts],
};

/**
 * Zoho answers more than 10 token requests in 10 minutes with an "Access
 * Denied" body, which would otherwise read as a grant to authorize again.
 */
function throttleAware(client: ApplicationHttpClient): ApplicationHttpClient {
  return async (url, options) => {
    const response = await client(url, options);
    return url.endsWith("/oauth/v2/token") && /"error"\s*:\s*"Access Denied"/.test(response.text)
      ? {
          ...response,
          status: 429,
          ok: false,
          headers: new Headers({ "retry-after": TOKEN_THROTTLE_SECONDS }),
        }
      : response;
  };
}

function deskApi(client: ApplicationHttpClient, credentials: ApplicationCredentials) {
  const { desk } = dataCenter(credentials);
  // Zoho Desk answers an empty list with 204 and no body.
  const emptyAware: ApplicationHttpClient = async (url, options) => {
    const response = await client(url, options);
    return response.status === 204 ? { ...response, text: '{"data":[]}' } : response;
  };
  const get = (path: string, organizationId?: string) =>
    applicationJsonRequest<Item>(
      emptyAware,
      `https://${desk}/api/v1/${path}`,
      credentials.accessToken,
      [desk],
      organizationId ? { orgId: organizationId } : {}
    );
  return {
    desk,
    get,
    async list(path: string, organizationId?: string): Promise<Item[]> {
      const { data } = await get(path, organizationId);
      if (!Array.isArray(data)) throw new Error(`Zoho Desk returned no ${path.split("?")[0]} list`);
      return data as Item[];
    },
  };
}

type DeskApi = ReturnType<typeof deskApi>;

const isTrue = (value: unknown) => String(value) === "true";

/**
 * Whether help center readers can open this category. `NONE` means "no
 * restriction": each article then states its own audience.
 */
function openToReaders(category: Item): boolean {
  return (
    category.status === "SHOW_IN_HELPCENTER" &&
    (category.visibility === "ALL_USERS" || category.visibility === "NONE") &&
    !isTrue(category.isTrashed)
  );
}

/** Every open category as its path from the root; a closed one closes all below it. */
function openPaths(category: Item, above: Item[] = []): Item[][] {
  if (!openToReaders(category)) return [];
  if (!Array.isArray(category.children)) throw new Error("Zoho Desk returned no category children");
  const path = [...above, category];
  return [path, ...(category.children as Item[]).flatMap((child) => openPaths(child, path))];
}

const listRootCategories = (api: DeskApi, organizationId: string) =>
  api.list("kbRootCategories?from=1&limit=700", organizationId);

async function openCategories(
  api: DeskApi,
  organizationId: string,
  rootCategoryId: string
): Promise<Item[][]> {
  let tree: Item;
  try {
    tree = await api.get(
      `kbRootCategories/${encodeURIComponent(rootCategoryId)}/categoryTree`,
      organizationId
    );
  } catch (error) {
    // The root list was just read, so the refusal is about this category alone.
    if (error instanceof ApplicationAccessDeniedError || isApplicationHttpStatus(error, 404)) {
      return [];
    }
    throw error;
  }
  if (String(tree.id) !== rootCategoryId) throw new Error("Zoho Desk returned no category tree");
  return openPaths(tree);
}

export function zohoDeskConnector(baseClient: ApplicationHttpClient): ApplicationConnector {
  return {
    provider: "zoho_desk",
    async discoverScopes({ connection, onCredentialsRefreshed }) {
      const client = throttleAware(baseClient);
      const token = await openApplicationToken(
        "zoho_desk",
        connection,
        client,
        onCredentialsRefreshed,
        TOKEN_REFRESH
      );
      const api = deskApi(client, token.active);
      const organizations = await api.list("accessibleOrganizations");
      const scopes: ApplicationScopeOption[] = [];
      let refused = 0;
      for (const organization of organizations) {
        const organizationId = String(organization.id);
        let roots: Item[];
        try {
          roots = await listRootCategories(api, organizationId);
        } catch (error) {
          // One organization may refuse the token while the others accept it.
          refused += 1;
          if (!(error instanceof ApplicationAccessDeniedError) || refused === organizations.length) {
            throw error;
          }
          continue;
        }
        const departments = new Map(
          (await api.list("departments?limit=200", organizationId)).map((department) => [
            String(department.id),
            String(department.name),
          ])
        );
        for (const root of roots) {
          if (scopes.length >= MAX_SCOPES) break;
          if (!openToReaders(root)) continue;
          const rootCategoryId = String(root.id);
          const prefix = [
            organizations.length > 1 ? organization.companyName : null,
            departments.size > 1 ? departments.get(String(root.primaryDepartmentId)) : null,
          ].filter(Boolean);
          const optionId = (category: Item) => `category:${organizationId}:${category.id}`;
          for (const path of await openCategories(api, organizationId, rootCategoryId)) {
            const category = path.at(-1)!;
            const parent = path.at(-2);
            scopes.push({
              id: optionId(category),
              label: [...prefix, ...path.map((item) => item.name ?? item.id)].join(" / "),
              kind: "category",
              parentId: parent ? optionId(parent) : null,
              metadata: { organizationId, rootCategoryId, categoryId: String(category.id) },
            });
          }
        }
      }
      return { scopes: scopes.slice(0, MAX_SCOPES), refreshedCredentials: token.refreshed };
    },

    /**
     * A full scan each run: Zoho Desk has no feed of deleted articles. It walks
     * every translation and keeps those in a selected category, so an article
     * moved between categories mid-scan is still seen.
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
      const client = throttleAware(observed.client);
      const token = await openApplicationToken(
        "zoho_desk",
        connection,
        client,
        onCredentialsRefreshed,
        TOKEN_REFRESH
      );
      const api = deskApi(client, token.active);
      const selected = selectedApplicationScopes(applicationImport).map(({ metadata }) => ({
        organizationId: String(metadata.organizationId),
        rootCategoryId: String(metadata.rootCategoryId),
        categoryId: String(metadata.categoryId),
      }));
      const organizationIds = [...new Set(selected.map((scope) => scope.organizationId))];
      const { checkpoint } = applicationImport;
      const scanStartedAt = String(
        checkpoint.scanStartedAt ?? syncStartedAt ?? new Date().toISOString()
      );
      let organizationIndex = Number(checkpoint.organizationIndex ?? 0);
      let from = Number(checkpoint.from ?? 1);
      /** The row before `from`, read again to notice a list that moved. */
      let previous = String(checkpoint.previous ?? "");
      let shifted = checkpoint.shifted === true;
      let answered = checkpoint.answered === true;

      const artifacts: ApplicationArtifact[] = [];
      const unchangedRemoteIds: string[] = [];
      const skipped: Array<{ remoteId: string; reason: string }> = [];
      const seen = new Set<string>();
      let bodies = 0;

      /** Open categories at or below a selected one. */
      const selectedCategories = async (organizationId: string): Promise<Set<string>> => {
        const scopes = selected.filter((scope) => scope.organizationId === organizationId);
        const chosen = new Set(scopes.map((scope) => scope.categoryId));
        const existing = new Set(
          (await listRootCategories(api, organizationId)).map((root) => String(root.id))
        );
        const categories = new Set<string>();
        const available = new Set<string>();
        for (const rootId of new Set(scopes.map((scope) => scope.rootCategoryId))) {
          if (!existing.has(rootId)) continue;
          for (const path of await openCategories(api, organizationId, rootId)) {
            available.add(String(path.at(-1)!.id));
            if (path.some((category) => chosen.has(String(category.id)))) {
              categories.add(String(path.at(-1)!.id));
            }
          }
        }
        for (const { categoryId } of from === 1 ? scopes : []) {
          if (!available.has(categoryId)) {
            const remoteId = `category:${organizationId}:${categoryId}`;
            skipped.push({ remoteId, reason: "category_not_available" });
          }
        }
        return categories;
      };

      const importTranslation = async (row: Item, organizationId: string) => {
        const articleId = String(row.id);
        const locale = String(row.locale);
        const remoteId = `article:${articleId}:${locale}`;
        if (seen.has(remoteId)) return;
        seen.add(remoteId);
        const skip = (reason: string) => skipped.push({ remoteId, reason });
        if (row.permission !== "ALL" && row.permission !== "REGISTEREDUSERS") {
          return skip("restricted_audience");
        }
        if (isTrue(row.isTrashed)) return skip("trashed");
        if (isTrue(row.isTemplate)) return skip("template");
        const version = String(row.latestPublishedVersion ?? "");
        if (row.status !== "Published" || !version) return skip("not_published");
        const updatedAt = String(row.modifiedTime ?? "") || null;
        const revision = `${version}:${updatedAt ?? ""}`;
        if (updatedAt && knownArtifacts[remoteId]?.revision === revision) {
          unchangedRemoteIds.push(remoteId);
          return;
        }
        bodies += 1;
        let translation: Item;
        try {
          // The version is named because a newer draft may exist beside it.
          translation = await api.get(
            `articles/${encodeURIComponent(articleId)}/translations/${encodeURIComponent(locale)}?version=${encodeURIComponent(version)}`,
            organizationId
          );
        } catch (error) {
          if (error instanceof ApplicationAccessDeniedError) return skip("access_denied");
          if (isApplicationHttpStatus(error, 404)) return skip("not_found");
          throw error;
        }
        const text = await normalizedApplicationText(String(translation.answer ?? ""));
        if (!text) return skip("empty_article_content");
        artifacts.push({
          remoteId,
          title: String(translation.title || row.title || `Article ${articleId}`),
          text,
          canonicalUrl: optionalTrustedUrl(String(row.portalUrl ?? ""), [api.desk]),
          revision,
          updatedAt,
          metadata: { articleId, locale, categoryId: String(row.categoryId), organizationId },
        });
      };

      let categories: Set<string> | undefined;
      for (
        let pages = 0;
        pages < PROVIDER_PAGE_BUDGET &&
        bodies < BODIES_PER_CLAIM &&
        organizationIndex < organizationIds.length;
        pages += 1
      ) {
        const organizationId = organizationIds[organizationIndex];
        let rows: Item[];
        try {
          categories ??= await selectedCategories(organizationId);
          rows = await api.list(
            // Creation order cannot change while the scan is under way.
            `articleTranslations?from=${previous ? from - 1 : from}&limit=${TRANSLATIONS_PER_PAGE}&sortBy=createdTime`,
            organizationId
          );
          answered = true;
        } catch (error) {
          if (!(error instanceof ApplicationAccessDeniedError)) throw error;
          // The others may still answer. If none does, that is the grant.
          if (!answered && organizationIndex === organizationIds.length - 1) throw error;
          skipped.push({ remoteId: `organization:${organizationId}`, reason: "access_denied" });
          rows = [];
          previous = "";
        }
        const full = rows.length >= TRANSLATIONS_PER_PAGE;
        const rowKey = (row: Item) => `${row.id}:${row.locale}`;
        if (previous) {
          // A deletion behind the cursor pulls unread rows back over it. They
          // are not gone, so this scan may not declare them so.
          if (rows[0] && rowKey(rows[0]) === previous) rows = rows.slice(1);
          else shifted = true;
        }
        for (const row of rows) {
          if (categories?.has(String(row.categoryId))) await importTranslation(row, organizationId);
        }
        from += rows.length;
        if (rows.length) previous = rowKey(rows.at(-1)!);
        if (!full) {
          organizationIndex += 1;
          from = 1;
          previous = "";
          categories = undefined;
        }
      }

      const continuationRequired = organizationIndex < organizationIds.length;
      return {
        artifacts,
        unchangedRemoteIds,
        skipped,
        checkpoint: continuationRequired ? { organizationIndex, from, previous, shifted, answered, scanStartedAt } : {},
        continuationRequired,
        completeSnapshotStartedAt: continuationRequired || shifted ? undefined : scanStartedAt,
        refreshedCredentials: token.refreshed,
        metrics: observed.metrics(),
      };
    },

    async revoke({ connection }) {
      // Opened without renewing: the refresh token is what gets revoked, and
      // every access token made from it goes with it.
      const credentials = applicationCredentials(connection);
      const { accounts } = dataCenter(credentials);
      const response = await baseClient(
        trustedUrl(`https://${accounts}/oauth/v2/revoke/token`, [accounts]),
        {
          method: "POST",
          headers: {
            authorization: `Basic ${Buffer.from(
              `${credentials.clientId}:${credentials.clientSecret}`
            ).toString("base64")}`,
            "content-type": "application/x-www-form-urlencoded",
          },
          body: new URLSearchParams(
            credentials.refreshToken
              ? { token: credentials.refreshToken, token_type: "refresh_token" }
              : { token: credentials.accessToken, token_type: "access_token" }
          ).toString(),
        }
      );
      if (!response.ok && response.status !== 400 && response.status !== 404) {
        throw new Error(`Provider revocation returned HTTP ${response.status}`);
      }
    },
  };
}
