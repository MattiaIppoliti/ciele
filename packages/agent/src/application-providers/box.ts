import type { ApplicationScopeOption } from "@agent-hub/core";
import type { ApplicationArtifact, ApplicationConnector } from "../application-connectors";
import { FILE_MAX_BYTES, extractApplicationFile, supportedApplicationFile } from "../application-files";
import {
  ApplicationAccessDeniedError,
  ApplicationArtifactSkipError,
  ApplicationRateLimitError,
  applicationJsonRequest,
  isApplicationHttpStatus,
  applicationRetryAfterMs,
  applicationValueArray,
  observeHttpClient,
  openApplicationToken,
  optionalTrustedUrl,
  PROVIDER_PAGE_BUDGET,
  selectedApplicationScopes,
  type ApplicationHttpClient,
  type ApplicationTokenRefresh,
} from "../application-provider-http";

const API = "https://api.box.com";
const API_HOSTS = ["api.box.com"];
const TOKEN_REFRESH: ApplicationTokenRefresh = {
  tokenUrl: `${API}/oauth2/token`,
  allowedHosts: API_HOSTS,
};
const ROOT_FOLDER_ID = "0";
const MAX_OPTIONS = 500;
const MAX_DISCOVERY_REQUESTS = 60;
const SYNC_PAGE_SIZE = 100;
const MAX_DOWNLOADS_PER_CLAIM = 25;
const MAX_PENDING_FOLDERS = 5_000;

interface PendingFolder {
  id: string;
  /** Where the next page starts; empty for the first one. */
  marker: string;
  /** Item ids of that page a previous claim already handled. */
  done: string[];
}

/** Null when the folder is gone, which Box also answers for one the user can no longer see. */
async function folderJson(
  client: ApplicationHttpClient,
  accessToken: string,
  path: string
): Promise<Record<string, unknown> | null> {
  try {
    return await applicationJsonRequest(
      client,
      `${API}/2.0/folders/${path}`,
      accessToken,
      API_HOSTS
    );
  } catch (error) {
    if (isApplicationHttpStatus(error, 404)) {
      return null;
    }
    throw error;
  }
}

function listFolder(
  client: ApplicationHttpClient,
  accessToken: string,
  folder: { id: string; marker: string },
  fields: string,
  limit: number
) {
  const query = new URLSearchParams({ usemarker: "true", limit: String(limit), fields });
  if (folder.marker) query.set("marker", folder.marker);
  return folderJson(client, accessToken, `${encodeURIComponent(folder.id)}/items?${query}`);
}

/**
 * The selected folders that still exist, without those inside another selected
 * one: an item has a single parent, so this alone keeps each file read once.
 */
async function startingFolders(
  client: ApplicationHttpClient,
  accessToken: string,
  selectedIds: string[]
): Promise<PendingFolder[]> {
  const selected = new Set(selectedIds);
  const folders: PendingFolder[] = [];
  for (const id of selected) {
    const folder = await folderJson(
      client,
      accessToken,
      `${encodeURIComponent(id)}?fields=id,item_status,path_collection`
    );
    if (!folder || (folder.item_status && folder.item_status !== "active")) continue;
    const ancestors = applicationValueArray(folder.path_collection, "entries");
    if (ancestors.some((ancestor) => selected.has(String(ancestor.id)))) continue;
    folders.push({ id, marker: "", done: [] });
  }
  return folders;
}

function skipReason(item: Record<string, unknown>): string | null {
  if (item.item_status && item.item_status !== "active") return "not_active";
  if (!supportedApplicationFile(String(item.name ?? ""))) return "unsupported_file_type";
  const permissions = item.permissions as { can_download?: boolean } | undefined;
  if (permissions?.can_download === false) return "download_not_permitted";
  if (Number(item.size ?? 0) > FILE_MAX_BYTES) return "file_too_large";
  return null;
}

/** The file's text, or the reason it cannot be in knowledge. */
async function readFile(
  client: ApplicationHttpClient,
  accessToken: string,
  id: string,
  name: string
): Promise<{ text: string } | { reason: string }> {
  // Two answers the shared reader cannot tell apart from others: a 403 is
  // about this file and not the grant, and a 202 is a file still being
  // prepared, whose empty body would read as an empty document.
  const downloadClient: ApplicationHttpClient = async (url, options) => {
    const response = await client(url, options);
    if (new URL(url).hostname === "api.box.com") {
      if (response.status === 403) throw new ApplicationAccessDeniedError();
      if (response.status === 202) {
        throw new ApplicationRateLimitError(
          applicationRetryAfterMs(response.headers),
          "Box is still preparing a file"
        );
      }
    }
    return response;
  };
  try {
    const text = await extractApplicationFile(
      downloadClient,
      `${API}/2.0/files/${encodeURIComponent(id)}/content`,
      name,
      {
        allowedHosts: API_HOSTS,
        headers: { authorization: `Bearer ${accessToken}` },
        redirectHosts: ["boxcloud.com"],
      }
    );
    return text.trim() ? { text } : { reason: "empty_text" };
  } catch (error) {
    if (error instanceof ApplicationAccessDeniedError) return { reason: "access_denied" };
    if (error instanceof ApplicationArtifactSkipError) {
      return { reason: "download_or_extraction_failed" };
    }
    throw error;
  }
}

export function boxConnector(baseClient: ApplicationHttpClient): ApplicationConnector {
  return {
    provider: "box",
    async discoverScopes({ connection, onCredentialsRefreshed }) {
      const token = await openApplicationToken(
        "box",
        connection,
        baseClient,
        onCredentialsRefreshed,
        TOKEN_REFRESH
      );
      const scopes: ApplicationScopeOption[] = [
        {
          id: `folder:${ROOT_FOLDER_ID}`,
          label: "All files",
          kind: "folder",
          parentId: null,
          metadata: { folderId: ROOT_FOLDER_ID },
        },
      ];
      const queue = [{ id: ROOT_FOLDER_ID, path: "", marker: "" }];
      for (
        let requests = 0;
        queue.length > 0 && scopes.length < MAX_OPTIONS && requests < MAX_DISCOVERY_REQUESTS;
        requests += 1
      ) {
        const current = queue.shift()!;
        let page: Record<string, unknown> | null;
        try {
          page = await listFolder(
            baseClient,
            token.active.accessToken,
            current,
            "id,type,name",
            1000
          );
        } catch (error) {
          if (current.id === ROOT_FOLDER_ID || !(error instanceof ApplicationAccessDeniedError)) {
            throw error;
          }
          continue;
        }
        for (const item of applicationValueArray(page, "entries")) {
          if (item.type !== "folder" || scopes.length >= MAX_OPTIONS) continue;
          const id = String(item.id);
          const name = String(item.name ?? id);
          const path = current.path ? `${current.path} / ${name}` : name;
          scopes.push({
            id: `folder:${id}`,
            label: path,
            kind: "folder",
            parentId: `folder:${current.id}`,
            metadata: { folderId: id },
          });
          queue.push({ id, path, marker: "" });
        }
        const marker = String(page?.next_marker ?? "");
        if (marker) queue.unshift({ ...current, marker });
      }
      return { scopes, refreshedCredentials: token.refreshed };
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
      const client = observed.client;
      const token = await openApplicationToken(
        "box",
        connection,
        client,
        onCredentialsRefreshed,
        TOKEN_REFRESH
      );
      const accessToken = token.active.accessToken;
      const checkpoint = applicationImport.checkpoint as {
        scanStartedAt?: string;
        folders?: PendingFolder[];
      };
      const scanStartedAt =
        checkpoint.scanStartedAt ?? syncStartedAt ?? new Date().toISOString();
      // Depth first: a folder's next page waits under its subfolders, so the
      // stack grows with the depth of the tree and not with its size.
      const stack = checkpoint.folders
        ? [...checkpoint.folders]
        : await startingFolders(
            client,
            accessToken,
            selectedApplicationScopes(applicationImport).map((scope) =>
              String(scope.metadata.folderId)
            )
          );

      const artifacts: ApplicationArtifact[] = [];
      const unchangedRemoteIds: string[] = [];
      const skipped: Array<{ remoteId: string | null; reason: string }> = [];
      let downloads = 0;
      let interrupted = false;
      for (
        let pages = 0;
        stack.length > 0 && pages < PROVIDER_PAGE_BUDGET && !interrupted;
        pages += 1
      ) {
        const folder = stack.pop()!;
        let page: Record<string, unknown> | null;
        try {
          page = await listFolder(
            client,
            accessToken,
            folder,
            "id,type,name,sha1,etag,size,item_status,permissions,content_modified_at",
            SYNC_PAGE_SIZE
          );
        } catch (error) {
          if (error instanceof ApplicationAccessDeniedError) {
            skipped.push({ remoteId: null, reason: "folder_access_denied" });
            continue;
          }
          // Box does not promise that a marker outlives the claim that got it.
          if (folder.marker && isApplicationHttpStatus(error, 400)) {
            stack.push({ id: folder.id, marker: "", done: [] });
            continue;
          }
          throw error;
        }
        const done = new Set(folder.done);
        const subfolders: PendingFolder[] = [];
        for (const item of applicationValueArray(page, "entries")) {
          const id = String(item.id);
          if (done.has(id)) continue;
          if (item.type === "folder") {
            subfolders.push({ id, marker: "", done: [] });
          } else if (item.type === "file") {
            const remoteId = `file:${id}`;
            const name = String(item.name ?? "");
            // The hash covers the content and the name the title; `etag` also
            // moves for changes that touch neither.
            const revision = `${String(item.sha1 ?? item.etag ?? "")}:${name}`;
            const reason = skipReason(item);
            if (reason) {
              skipped.push({ remoteId, reason });
            } else if (knownArtifacts[remoteId]?.revision === revision) {
              unchangedRemoteIds.push(remoteId);
            } else {
              if (downloads === MAX_DOWNLOADS_PER_CLAIM) {
                interrupted = true;
                break;
              }
              downloads += 1;
              const read = await readFile(client, accessToken, id, name);
              if ("reason" in read) {
                skipped.push({ remoteId, reason: read.reason });
              } else {
                artifacts.push({
                  remoteId,
                  title: name,
                  text: read.text,
                  canonicalUrl: optionalTrustedUrl(
                    `https://app.box.com/file/${encodeURIComponent(id)}`,
                    ["app.box.com"]
                  ),
                  revision,
                  updatedAt: String(item.content_modified_at ?? "") || null,
                  metadata: { folderId: folder.id },
                });
              }
            }
          }
          done.add(id);
        }
        const nextMarker = String(page?.next_marker ?? "");
        if (interrupted) stack.push({ ...folder, done: [...done] });
        else if (nextMarker) stack.push({ id: folder.id, marker: nextMarker, done: [] });
        stack.push(...subfolders);
        if (stack.length > MAX_PENDING_FOLDERS) {
          throw Object.assign(
            new Error("The selected Box folders are nested too deeply; select smaller folders"),
            { retryable: false }
          );
        }
      }

      const continuationRequired = stack.length > 0;
      return {
        artifacts,
        unchangedRemoteIds,
        skipped,
        checkpoint: continuationRequired ? { scanStartedAt, folders: stack } : {},
        continuationRequired,
        ...(continuationRequired ? {} : { completeSnapshotStartedAt: scanStartedAt }),
        refreshedCredentials: token.refreshed,
        metrics: observed.metrics(),
      };
    },

    async revoke({ connection }) {
      // Box documents revocation by access token only, so an expired one is
      // renewed first: revoking it as it is would leave the refresh token live.
      const { active } = await openApplicationToken(
        "box",
        connection,
        baseClient,
        undefined,
        TOKEN_REFRESH
      );
      const response = await baseClient(`${API}/oauth2/revoke`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: active.clientId ?? "",
          client_secret: active.clientSecret ?? "",
          token: active.accessToken,
        }).toString(),
      });
      if (!response.ok && response.status !== 400 && response.status !== 404) {
        throw new Error(`Box token revocation returned HTTP ${response.status}`);
      }
    },
  };
}
