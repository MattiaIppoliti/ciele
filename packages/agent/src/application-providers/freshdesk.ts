import type { ApplicationScopeOption } from "@agent-hub/core";
import type {
  ApplicationArtifact,
  ApplicationConnector,
  ApplicationConnectorResult,
  ApplicationCredentials,
} from "../application-connectors";
import {
  ApplicationAccessDeniedError,
  applicationJsonRequest,
  isApplicationHttpStatus,
  normalizedApplicationText,
  observeHttpClient,
  openApplicationToken,
  optionalTrustedUrl,
  PROVIDER_PAGE_BUDGET,
  selectedApplicationScopes,
  type ApplicationHttpClient,
} from "../application-provider-http";

const MAX_SCOPE_OPTIONS = 500;
const FOLDERS_PER_PAGE = 100;
/** A list page carries every article's body, so pages are small: 100 articles a claim. */
const ARTICLES_PER_PAGE = 20;
const PUBLISHED = 2;
const VISIBLE_TO_ALL = 1;
const VISIBLE_TO_LOGGED_IN = 2;

type Json = Record<string, unknown>;

function freshdeskApi(client: ApplicationHttpClient, credentials: ApplicationCredentials) {
  if (!credentials.baseUrl) throw new Error("Freshdesk site address is missing");
  const { origin, hostname } = new URL(credentials.baseUrl);
  // The key is the username; Freshdesk ignores the password.
  const authorization = `Basic ${Buffer.from(`${credentials.accessToken}:X`).toString("base64")}`;

  async function get(path: string, params: Record<string, string> = {}) {
    const url = new URL(`${origin}/api/v2/solutions/${path}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    let link = "";
    const body = await applicationJsonRequest<unknown>(
      async (target, options) => {
        const response = await client(target, options);
        link = response.headers.get("link") ?? "";
        return response;
      },
      url.toString(),
      credentials.accessToken,
      [hostname],
      { authorization }
    );
    return { body, linksNext: /rel="?next/.test(link) };
  }

  async function listPage(path: string, page: number, perPage: number) {
    const { body, linksNext } = await get(path, {
      per_page: String(perPage),
      page: String(page),
    });
    // Read as empty, an unexpected shape would delete content.
    if (!Array.isArray(body)) throw new Error("Freshdesk returned an unexpected list");
    const items = body as Json[];
    return { items, hasNext: items.length > 0 && (linksNext || items.length >= perPage) };
  }

  /** Each item once; a list that ignores `page` ends when it repeats itself. */
  async function listAll(path: string): Promise<Json[]> {
    const items = new Map<string, Json>();
    for (let page = 1; ; page += 1) {
      const result = await listPage(path, page, FOLDERS_PER_PAGE);
      const before = items.size;
      for (const item of result.items) items.set(String(item.id), item);
      if (!result.hasNext || items.size === before) return [...items.values()];
    }
  }

  return { origin, hostname, get, listPage, listAll };
}

/**
 * Agents, bots, selected companies and segments are refused, and so is a value
 * this does not know: answers do not recheck who may read an article.
 */
const visibleToCustomers = (folder: Json) =>
  folder.visibility === VISIBLE_TO_ALL || folder.visibility === VISIBLE_TO_LOGGED_IN;

const parentIdOf = (folder: Json) =>
  folder.parent_folder_id ? String(folder.parent_folder_id) : null;

const hasSubFolders = (folder: Json) => Number(folder.sub_folders_count) > 0;

export function freshdeskConnector(baseClient: ApplicationHttpClient): ApplicationConnector {
  return {
    provider: "freshdesk",
    async discoverScopes({ connection, onCredentialsRefreshed }) {
      const token = await openApplicationToken(
        "freshdesk",
        connection,
        baseClient,
        onCredentialsRefreshed
      );
      const api = freshdeskApi(baseClient, token.active);
      const scopes: ApplicationScopeOption[] = [];
      for (const category of await api.listAll("categories")) {
        if (scopes.length >= MAX_SCOPE_OPTIONS) break;
        const listed = await api.listAll(`categories/${encodeURIComponent(String(category.id))}/folders`);
        // The docs do not say whether this list holds nested folders, so both are handled.
        const childrenOf = new Map<string | null, Json[]>();
        for (const folder of listed) {
          const parentId = parentIdOf(folder);
          childrenOf.set(parentId, [...(childrenOf.get(parentId) ?? []), folder]);
        }
        const add = async (folder: Json, path: string) => {
          if (!visibleToCustomers(folder) || scopes.length >= MAX_SCOPE_OPTIONS) return;
          const id = String(folder.id);
          const label = `${path} / ${String(folder.name)}`;
          const parentId = parentIdOf(folder);
          scopes.push({
            id: `folder:${id}`,
            label: `${label}${folder.visibility === VISIBLE_TO_LOGGED_IN ? " (logged-in users only)" : ""}`,
            kind: "folder",
            parentId: parentId && `folder:${parentId}`,
            metadata: { folderId: id },
          });
          const children =
            childrenOf.get(id) ??
            (hasSubFolders(folder)
              ? await api.listAll(`folders/${encodeURIComponent(id)}/subfolders`)
              : []);
          for (const child of children) await add(child, label);
        };
        for (const folder of childrenOf.get(null) ?? []) {
          await add(folder, String(category.name));
        }
      }
      return { scopes, refreshedCredentials: token.refreshed };
    },

    /** A full scan each run: the API has no feed of changed or deleted articles. */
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
        "freshdesk",
        connection,
        observed.client,
        onCredentialsRefreshed
      );
      const api = freshdeskApi(observed.client, token.active);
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
      const seen = new Set<string>();
      // Per claim on purpose: a folder can be restricted after it was selected.
      const folders = new Map<string, Json | null>();
      let accessConfirmed = false;
      let shifted = checkpoint.shifted === true;

      /** Null when this folder alone is gone or refused. */
      const readFolder = async (id: string): Promise<Json | null> => {
        const cached = folders.get(id);
        if (cached !== undefined) return cached;
        let folder: Json | null = null;
        try {
          folder = (await api.get(`folders/${encodeURIComponent(id)}`)).body as Json;
        } catch (error) {
          if (!(error instanceof ApplicationAccessDeniedError) && !isApplicationHttpStatus(error, 404)) {
            throw error;
          }
          // A key that lost the whole knowledge base fails here instead of emptying the Import.
          if (!accessConfirmed) await api.get("categories");
          accessConfirmed = true;
        }
        folders.set(id, folder);
        return folder;
      };

      /**
       * The folder, when it and every folder above it is open to customers. The
       * docs do not say if a sub-folder inherits a restriction, so assume it does.
       */
      const openFolder = async (id: string): Promise<Json | null> => {
        const folder = await readFolder(id);
        let above = folder;
        while (above && visibleToCustomers(above)) {
          const parentId = parentIdOf(above);
          if (!parentId) return folder;
          above = await readFolder(parentId);
        }
        skipped.push({
          remoteId: `folder:${id}`,
          reason: folder ? "folder_not_readable_by_every_customer" : "folder_not_available",
        });
        return null;
      };

      const readArticle = async (item: Json, folderId: string) => {
        const remoteId = String(item.id);
        if (item.status !== PUBLISHED) {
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
          skipped.push({ remoteId, reason: "empty_article_content" });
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
          metadata: { folderId },
        });
      };

      /** Reads one claim's worth; returns where the next one starts, or null at the end. */
      const readClaim = async (): Promise<Record<string, unknown> | null> => {
        let pending = checkpoint.folderIds as string[] | undefined;
        let page = Number(checkpoint.page ?? 1);
        /** Articles in the folder when its first page was read. */
        let total = checkpoint.total as unknown;
        let budget = PROVIDER_PAGE_BUDGET;
        for (
          let scopeIndex = Number(checkpoint.scopeIndex ?? 0);
          scopeIndex < rootIds.length;
          scopeIndex += 1
        ) {
          // Depth first, so what is pending stays the siblings along one path.
          pending ??= [rootIds[scopeIndex]];
          for (; pending.length > 0; budget -= 1) {
            if (budget <= 0) return { scopeIndex, folderIds: pending, page, total };
            const [folderId, ...rest]: string[] = pending;
            const folder = await openFolder(folderId);
            if (folder) {
              if (page === 1) total = folder.articles_count;
              const { items, hasNext } = await api.listPage(
                `folders/${encodeURIComponent(folderId)}/articles`,
                page,
                ARTICLES_PER_PAGE
              );
              // Also ends a list that ignores `page` and repeats itself.
              const fresh = items.filter((item) => !seen.has(String(item.id)));
              for (const item of fresh) {
                seen.add(String(item.id));
                await readArticle(item, folderId);
              }
              if (hasNext && fresh.length > 0) {
                page += 1;
                continue;
              }
              if (page > 1) {
                // A deletion while the pages were read pulls unread articles back
                // over the cursor. They are not gone, so nothing may be removed.
                folders.delete(folderId);
                shifted ||= (await readFolder(folderId))?.articles_count !== total;
              }
            }
            page = 1;
            const children =
              folder && hasSubFolders(folder)
                ? await api.listAll(`folders/${encodeURIComponent(folderId)}/subfolders`)
                : [];
            const open: string[] = [];
            for (const child of children) {
              const id = String(child.id);
              folders.set(id, child);
              // A selected sub-folder is read by its own scope.
              if (!selected.has(id) && (await openFolder(id))) open.push(id);
            }
            pending = [...open, ...rest];
          }
          pending = undefined;
        }
        return null;
      };

      const next = await readClaim();
      return {
        artifacts,
        unchangedRemoteIds,
        skipped,
        checkpoint: next ? { scanStartedAt, shifted, ...next } : { syncedAt: new Date().toISOString() },
        continuationRequired: next !== null,
        completeSnapshotStartedAt: next || shifted ? undefined : scanStartedAt,
        refreshedCredentials: token.refreshed,
        metrics: observed.metrics(),
      };
    },
  };
}
