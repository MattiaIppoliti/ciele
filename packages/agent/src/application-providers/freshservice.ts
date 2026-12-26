import type { ApplicationScopeOption } from "@agent-hub/core";
import type {
  ApplicationArtifact,
  ApplicationConnector,
  ApplicationConnectorResult,
  ApplicationCredentials,
} from "../application-connectors";
import {
  applicationJsonRequest,
  applicationValueArray,
  normalizedApplicationText,
  observeHttpClient,
  openApplicationToken,
  optionalTrustedUrl,
  PROVIDER_PAGE_BUDGET,
  selectedApplicationScopes,
  type ApplicationHttpClient,
  type ApplicationHttpResponse,
} from "../application-provider-http";

const MAX_SCOPE_OPTIONS = 500;
const FOLDERS_PER_PAGE = 100;
/** A list page carries every article's body, so pages are small: 100 articles a claim. */
const ARTICLES_PER_PAGE = 20;
const PUBLISHED = 2;
const VISIBLE_TO_ALL = 1;
const VISIBLE_TO_LOGGED_IN = 2;
/** `applicable_to_workspace_ids` value for "All Clients" (Freshservice for MSPs). */
const ALL_CLIENTS = 1;

type Json = Record<string, unknown>;

function freshserviceApi(client: ApplicationHttpClient, credentials: ApplicationCredentials) {
  if (!credentials.baseUrl) throw new Error("Freshservice site address is missing");
  const { origin, hostname } = new URL(credentials.baseUrl);
  // The key is the username; Freshservice ignores the password.
  const authorization = `Basic ${Buffer.from(`${credentials.accessToken}:X`).toString("base64")}`;

  /** `body` is null when the answer was one of the `tolerated` refusals. */
  async function get(path: string, params: Record<string, string> = {}, tolerated: number[] = []) {
    const url = new URL(`${origin}/api/v2/solutions/${path}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    let response: ApplicationHttpResponse | undefined;
    try {
      const body = await applicationJsonRequest<Json>(
        async (target, options) => (response = await client(target, options)),
        url.toString(),
        credentials.accessToken,
        [hostname],
        { authorization }
      );
      return { body, linksNext: /rel="?next/.test(response?.headers.get("link") ?? "") };
    } catch (error) {
      if (response && tolerated.includes(response.status)) return { body: null, linksNext: false };
      throw error;
    }
  }

  async function listPage(
    path: string,
    key: string,
    page: number,
    params: Record<string, string> = {},
    tolerated: number[] = []
  ) {
    const { body, linksNext } = await get(
      path,
      page > 1 || params.per_page ? { ...params, page: String(page) } : params,
      tolerated
    );
    // The MSP edition names the folder list `folder`.
    const items = applicationValueArray(body, key, key.replace(/s$/, ""));
    const full = params.per_page !== undefined && items.length >= Number(params.per_page);
    return { items, refused: body === null, hasNext: items.length > 0 && (linksNext || full) };
  }

  /** Null when the first page was one of the `tolerated` refusals. */
  async function listAll(
    path: string,
    key: string,
    params?: Record<string, string>,
    tolerated?: number[]
  ) {
    const items: Json[] = [];
    for (let page = 1; ; page += 1) {
      const result = await listPage(path, key, page, params, tolerated);
      if (result.refused && page === 1) return null;
      items.push(...result.items);
      if (!result.hasNext) return items;
    }
  }

  return { origin, hostname, get, listPage, listAll };
}

/**
 * Agents-only, department and group folders are refused, and so is a value
 * this does not know: answers do not recheck who may read an article.
 */
function readableByEveryRequester(folder: Json, inheritedVisibility?: unknown): boolean {
  const visibility = Number(folder.visibility ?? inheritedVisibility);
  const clients = folder.applicable_to_workspace_ids;
  return (
    !folder.deleted &&
    (visibility === VISIBLE_TO_ALL || visibility === VISIBLE_TO_LOGGED_IN) &&
    (!Array.isArray(clients) || clients.length === 0 || clients.includes(ALL_CLIENTS))
  );
}

/**
 * A selected folder's sub-folders in id order, which is what a checkpoint
 * resumes by. One that is selected itself, or sits below one that is, is left
 * to that scope so no article is read twice.
 */
function ownSubFolderIds(subFolders: Json[], rootId: string, selected: Set<string>): string[] {
  return subFolders
    .flatMap((folder) => {
      const id = String(folder.id);
      const ancestors = String(folder.ancestry ?? "").split("/");
      const path = [...ancestors.slice(ancestors.indexOf(rootId) + 1), id];
      return path.some((step) => selected.has(step)) ? [] : [id];
    })
    .sort((a, b) => Number(a) - Number(b));
}

export function freshserviceConnector(baseClient: ApplicationHttpClient): ApplicationConnector {
  return {
    provider: "freshservice",
    async discoverScopes({ connection, onCredentialsRefreshed }) {
      const token = await openApplicationToken(
        "freshservice",
        connection,
        baseClient,
        onCredentialsRefreshed
      );
      const api = freshserviceApi(baseClient, token.active);
      // 0 is every workspace; the filter exists only on accounts that have workspaces.
      const categories =
        (await api.listAll("categories", "categories", { workspace_id: "0" }, [400])) ??
        (await api.listAll("categories", "categories")) ??
        [];
      const scopes: ApplicationScopeOption[] = [];
      for (const category of categories) {
        if (scopes.length >= MAX_SCOPE_OPTIONS) break;
        if (category.deleted) continue;
        const folders = await api.listAll("folders", "folders", {
          category_id: String(category.id),
          per_page: String(FOLDERS_PER_PAGE),
        });
        for (const folder of folders ?? []) {
          if (!readableByEveryRequester(folder)) continue;
          const id = String(folder.id);
          const suffix = folder.visibility === VISIBLE_TO_LOGGED_IN ? " (logged-in users only)" : "";
          scopes.push({
            id: `folder:${id}`,
            label: `${String(category.name)} / ${String(folder.name)}${suffix}`,
            kind: "folder",
            parentId: null,
            metadata: { folderId: id },
          });
        }
      }
      return {
        scopes: scopes.slice(0, MAX_SCOPE_OPTIONS),
        refreshedCredentials: token.refreshed,
      };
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
        "freshservice",
        connection,
        observed.client,
        onCredentialsRefreshed
      );
      const api = freshserviceApi(observed.client, token.active);
      const rootIds = selectedApplicationScopes(applicationImport).map((scope) =>
        String(scope.metadata.folderId)
      );
      const selected = new Set(rootIds);
      const { checkpoint } = applicationImport;
      const scanStartedAt = String(
        checkpoint.scanStartedAt ?? syncStartedAt ?? new Date().toISOString()
      );
      const artifacts: ApplicationArtifact[] = [];
      const unchangedRemoteIds: string[] = [];
      const skipped: NonNullable<ApplicationConnectorResult["skipped"]> = [];

      const readArticle = async (item: Json, folderId: string) => {
        const remoteId = String(item.id);
        if (item.status !== PUBLISHED || item.deleted) {
          skipped.push({ remoteId, reason: "article_not_published" });
          return;
        }
        const revision = item.updated_at ? String(item.updated_at) : null;
        if (revision && knownArtifacts[remoteId]?.revision === revision) {
          unchangedRemoteIds.push(remoteId);
          return;
        }
        // Wrapped so that entities are decoded even when the body holds no tag.
        const text = await normalizedApplicationText(`<div>${String(item.description ?? "")}</div>`);
        if (!text) {
          skipped.push({
            remoteId,
            reason: item.url ? "external_article" : "empty_article_content",
          });
          return;
        }
        artifacts.push({
          remoteId,
          title: String(item.title ?? "").trim() || `Article ${remoteId}`,
          text,
          canonicalUrl: optionalTrustedUrl(
            `${api.origin}/support/solutions/articles/${encodeURIComponent(remoteId)}`,
            [api.hostname]
          ),
          revision,
          updatedAt: revision,
          metadata: {
            folderId,
            articleType: item.article_type === 2 ? "workaround" : "permanent",
          },
        });
      };

      /** Reads one claim's worth; returns where the next one starts, or null at the end. */
      const readClaim = async (): Promise<Record<string, unknown> | null> => {
        let budget = PROVIDER_PAGE_BUDGET;
        let resumeFolderId = checkpoint.folderId ? String(checkpoint.folderId) : null;
        let page = Number(checkpoint.page ?? 1);
        for (
          let scopeIndex = Number(checkpoint.scopeIndex ?? 0);
          scopeIndex < rootIds.length;
          scopeIndex += 1
        ) {
          if (budget <= 0) return { scopeIndex };
          const rootId = rootIds[scopeIndex];
          // Read again on every claim: a folder can be restricted after it was selected.
          const readFolder = async (id: string, inheritedVisibility?: unknown) => {
            const { body } = await api.get(`folders/${encodeURIComponent(id)}`, {}, [403, 404]);
            const folder = body?.folder as Json | undefined;
            if (folder && readableByEveryRequester(folder, inheritedVisibility)) return folder;
            skipped.push({
              remoteId: `folder:${id}`,
              reason: folder ? "folder_not_readable_by_every_requester" : "folder_not_available",
            });
            budget -= 1;
            return null;
          };
          const root = await readFolder(rootId);
          if (!root) {
            resumeFolderId = null;
            page = 1;
            continue;
          }
          // Accounts without nested folders may refuse this call.
          const subFolders =
            (await api.listAll(
              `folders/${encodeURIComponent(rootId)}/sub-folders`,
              "sub_folders",
              {},
              [403, 404]
            )) ?? [];
          let folderIds = [rootId, ...ownSubFolderIds(subFolders, rootId, selected)];
          if (resumeFolderId && resumeFolderId !== rootId) {
            const resumeAt = Number(resumeFolderId);
            folderIds = folderIds.slice(1).filter((id) => Number(id) >= resumeAt);
          }
          for (const folderId of folderIds) {
            if (folderId !== resumeFolderId) page = 1;
            if (budget <= 0) return { scopeIndex, folderId, page };
            // Freshservice sets a sub-folder's visibility on its root folder.
            if (folderId !== rootId && !(await readFolder(folderId, root.visibility))) continue;
            for (let hasNext = true; hasNext; page += 1) {
              if (budget <= 0) return { scopeIndex, folderId, page };
              const result = await api.listPage("articles", "articles", page, {
                folder_id: folderId,
                per_page: String(ARTICLES_PER_PAGE),
              });
              budget -= 1;
              for (const item of result.items) await readArticle(item, folderId);
              hasNext = result.hasNext;
            }
          }
          resumeFolderId = null;
        }
        return null;
      };

      const next = await readClaim();
      return {
        artifacts,
        unchangedRemoteIds,
        skipped,
        checkpoint: next ? { scanStartedAt, ...next } : { syncedAt: new Date().toISOString() },
        continuationRequired: next !== null,
        completeSnapshotStartedAt: next ? undefined : scanStartedAt,
        refreshedCredentials: token.refreshed,
        metrics: observed.metrics(),
      };
    },
  };
}
