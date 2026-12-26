import type {
  ApplicationArtifact,
  ApplicationConnector,
  ApplicationCredentials,
  ApplicationScopeOption,
} from "../application-connectors";
import { FILE_MAX_BYTES, extractApplicationFile, supportedApplicationFile } from "../application-files";
import {
  ApplicationArtifactSkipError,
  applicationJsonRequest,
  observeHttpClient,
  openApplicationToken,
  optionalTrustedUrl,
  PROVIDER_PAGE_BUDGET,
  selectedApplicationScopes,
  type ApplicationHttpClient,
  type ApplicationTokenRefresh,
} from "../application-provider-http";

const API = "https://api.dropboxapi.com/2";
const CONTENT = "https://content.dropboxapi.com/2";
const HOSTS = ["api.dropboxapi.com", "content.dropboxapi.com"];
const TOKEN_REFRESH: ApplicationTokenRefresh = {
  tokenUrl: "https://api.dropboxapi.com/oauth2/token",
  allowedHosts: ["api.dropboxapi.com"],
};

const DISCOVERY_OPTIONS = 500;
/** One request per folder: what keeps a deep tree from holding the picker open. */
const DISCOVERY_REQUESTS = 100;
/** Every entry of a page may be a download, so pages are small. */
const PAGE_SIZE = 25;
/** Requests after which a claim starts no further page: about 25 downloads. */
const REQUEST_BUDGET = 30;

interface DropboxEntry {
  ".tag": "file" | "folder" | "deleted";
  id?: string;
  name: string;
  path_lower?: string;
  path_display?: string;
  preview_url?: string;
  rev?: string;
  size?: number;
  server_modified?: string;
  is_downloadable?: boolean;
  export_info?: { export_as?: string; export_options?: string[] };
}

interface DropboxPage {
  entries: DropboxEntry[];
  cursor: string;
  has_more: boolean;
}

interface DropboxCheckpoint {
  /** Paths are relative to this namespace, so a change of it starts over. */
  rootNamespaceId?: string;
  /** One `list_folder` cursor per selected folder. */
  cursors?: Record<string, string>;
  /** Folders this run still has to drain; absent once a run finished. */
  pending?: string[];
  /** Set while the run is a full scan rather than a delta. */
  scanStartedAt?: string;
}

type Outcome =
  | { kind: "artifact"; artifact: ApplicationArtifact }
  | { kind: "unchanged" }
  | { kind: "deleted" }
  | { kind: "skipped"; reason: string };

/** Dropbox answers every endpoint-specific error with HTTP 409 and a tagged union. */
class DropboxEndpointError extends Error {
  constructor(readonly code: string) {
    super(`Provider returned HTTP 409 (${code})`);
  }
}

function endpointErrorCode(text: string): string {
  try {
    const { error } = JSON.parse(text) as { error?: Record<string, unknown> };
    const tag = String(error?.[".tag"]);
    const detail = (error?.[tag] as Record<string, unknown> | undefined)?.[".tag"];
    const code = detail ? `${tag}/${String(detail)}` : tag;
    return /^[a-z_/]{1,64}$/.test(code) ? code : "unknown";
  } catch {
    return "unknown";
  }
}

async function openDropbox(
  baseClient: ApplicationHttpClient,
  connection: { sealedCredentials: string },
  onCredentialsRefreshed?: (credentials: ApplicationCredentials) => Promise<void>,
  onProgress?: () => Promise<void>
) {
  const observed = observeHttpClient(baseClient, onProgress);
  const token = await openApplicationToken(
    "dropbox",
    connection,
    observed.client,
    onCredentialsRefreshed,
    TOKEN_REFRESH
  );
  const rpcClient: ApplicationHttpClient = async (url, options) => {
    const response = await observed.client(url, options);
    if (response.status === 409) {
      throw new DropboxEndpointError(endpointErrorCode(response.text));
    }
    return response;
  };
  const account = await applicationJsonRequest<{
    root_info: { root_namespace_id: string };
  }>(rpcClient, `${API}/users/get_current_account`, token.active.accessToken, HOSTS, {}, {
    method: "POST",
  });
  const rootNamespaceId = account.root_info.root_namespace_id;
  // Without it a team space is invisible; for every other account it names the
  // home folder, which is the default.
  const pathRoot = {
    "dropbox-api-path-root": JSON.stringify({ ".tag": "root", root: rootNamespaceId }),
  };
  return {
    observed,
    refreshed: token.refreshed,
    rootNamespaceId,
    contentHeaders: { authorization: `Bearer ${token.active.accessToken}`, ...pathRoot },
    list: (route: "list_folder" | "list_folder/continue", body: Record<string, unknown>) =>
      applicationJsonRequest<DropboxPage>(
        rpcClient,
        `${API}/files/${route}`,
        token.active.accessToken,
        HOSTS,
        { "content-type": "application/json", ...pathRoot },
        { method: "POST", body: JSON.stringify(body) }
      ),
  };
}

type DropboxSession = Awaited<ReturnType<typeof openDropbox>>;

function isGone(error: unknown): boolean {
  return error instanceof DropboxEndpointError && error.code === "path/not_found";
}

/** How to read a file's content: as is, or exported when it only exists online (Paper). */
function contentRequest(entry: DropboxEntry): { route: string; name: string; arg: object } | null {
  if (entry.is_downloadable !== false) {
    return { route: "download", name: entry.name, arg: { path: entry.id } };
  }
  const format = entry.export_info?.export_options?.includes("markdown")
    ? "markdown"
    : entry.export_info?.export_as;
  return format
    ? {
        route: "export",
        name: `${entry.name}.${format === "markdown" ? "md" : format}`,
        arg: { path: entry.id, export_format: format },
      }
    : null;
}

async function readFile(
  session: DropboxSession,
  entry: DropboxEntry,
  remoteId: string,
  revision: string
): Promise<Outcome> {
  const request = contentRequest(entry);
  if (!request || !supportedApplicationFile(request.name)) {
    return { kind: "skipped", reason: "unsupported_file_type" };
  }
  if (request.route === "download" && (entry.size ?? 0) > FILE_MAX_BYTES) {
    return { kind: "skipped", reason: "file_too_large" };
  }
  let text: string;
  try {
    text = await extractApplicationFile(
      session.observed.client,
      `${CONTENT}/files/${request.route}`,
      request.name,
      {
        allowedHosts: HOSTS,
        method: "POST",
        // By id: a path would need its non-ASCII characters escaped in a header.
        headers: { ...session.contentHeaders, "dropbox-api-arg": JSON.stringify(request.arg) },
      }
    );
  } catch (error) {
    if (!(error instanceof ApplicationArtifactSkipError)) throw error;
    return { kind: "skipped", reason: "download_or_extraction_failed" };
  }
  if (!text.trim()) return { kind: "skipped", reason: "empty_file" };
  return {
    kind: "artifact",
    artifact: {
      remoteId,
      title: entry.name,
      text,
      canonicalUrl: optionalTrustedUrl(entry.preview_url ?? "", ["dropbox.com"]),
      revision,
      updatedAt: entry.server_modified ?? null,
      metadata: { fileId: entry.id, path: entry.path_display },
    },
  };
}

/** The selected folders, without the ones another selected folder already contains. */
function selectedFolders(
  applicationImport: Parameters<typeof selectedApplicationScopes>[0]
): Array<{ id: string; folderId: string }> {
  const folders = selectedApplicationScopes(applicationImport).map((scope) => ({
    id: scope.id,
    folderId: String(scope.metadata.folderId ?? ""),
    path: String(scope.metadata.path ?? ""),
  }));
  return folders.filter(
    (folder) => !folders.some((other) => folder.path.startsWith(`${other.path}/`))
  );
}

export function dropboxConnector(baseClient: ApplicationHttpClient): ApplicationConnector {
  return {
    provider: "dropbox",
    async discoverScopes({ connection, onCredentialsRefreshed }) {
      const session = await openDropbox(baseClient, connection, onCredentialsRefreshed);
      const scopes: ApplicationScopeOption[] = [
        {
          id: "folder:root",
          label: "All files",
          kind: "folder",
          parentId: null,
          metadata: { folderId: "", path: "" },
        },
      ];
      let requests = 0;
      // Breadth first, so a bounded listing keeps the folders nearest the top.
      // `scopes` grows while it is walked: it is also the queue.
      for (const parent of scopes) {
        let cursor = "";
        let more = true;
        while (more && scopes.length < DISCOVERY_OPTIONS && requests < DISCOVERY_REQUESTS) {
          requests += 1;
          let page: DropboxPage;
          try {
            page = cursor
              ? await session.list("list_folder/continue", { cursor })
              : await session.list("list_folder", {
                  path: parent.metadata.folderId,
                  limit: 2000,
                });
          } catch (error) {
            if (isGone(error)) break;
            throw error;
          }
          for (const entry of page.entries) {
            if (entry[".tag"] !== "folder" || !entry.path_lower) continue;
            if (scopes.length >= DISCOVERY_OPTIONS) break;
            scopes.push({
              id: `folder:${entry.id}`,
              label: entry.path_display ?? entry.path_lower,
              kind: "folder",
              parentId: parent.id,
              metadata: { folderId: entry.id, path: entry.path_lower },
            });
          }
          cursor = page.cursor;
          more = page.has_more;
        }
      }
      return { scopes, refreshedCredentials: session.refreshed };
    },
    async synchronize({
      connection,
      applicationImport,
      syncStartedAt,
      knownArtifacts,
      knownRemoteIds = Object.keys(knownArtifacts),
      onCredentialsRefreshed,
      onProgress,
    }) {
      const folders = selectedFolders(applicationImport);
      const session = await openDropbox(
        baseClient,
        connection,
        onCredentialsRefreshed,
        onProgress
      );
      const saved = applicationImport.checkpoint as DropboxCheckpoint;
      const sameRoot = saved.rootNamespaceId === session.rootNamespaceId;
      const resuming = sameRoot && saved.pending !== undefined;
      // A folder with no cursor was missing last time: scan, in case it is back.
      const delta =
        sameRoot && !resuming && folders.every((folder) => saved.cursors?.[folder.id]);
      const cursors = resuming || delta ? { ...saved.cursors } : {};
      const pending = resuming ? [...saved.pending!] : folders.map((folder) => folder.id);
      const scanStartedAt = resuming
        ? saved.scanStartedAt
        : delta
          ? undefined
          : (syncStartedAt ?? new Date().toISOString());

      // Keyed by path, which is all a deleted entry carries. Entries arrive in
      // order and the last one about a path wins.
      const outcomes = new Map<string, Outcome>();
      const missingFolders: Array<{ remoteId: null; reason: string }> = [];
      const removeChildren = (path: string) => {
        for (const remoteId of [...knownRemoteIds, ...outcomes.keys()]) {
          if (remoteId.startsWith(`${path}/`)) outcomes.set(remoteId, { kind: "deleted" });
        }
      };
      const apply = async (entry: DropboxEntry) => {
        const path = entry.path_lower;
        if (!path) return;
        if (entry[".tag"] === "folder") {
          if (knownArtifacts[path] || outcomes.has(path)) {
            outcomes.set(path, { kind: "deleted" });
          }
          return;
        }
        // Dropbox reports a deleted folder once, not once per file in it, and
        // a file that took a folder's place not at all.
        removeChildren(path);
        if (entry[".tag"] === "deleted") {
          outcomes.set(path, { kind: "deleted" });
          return;
        }
        const revision = `${entry.rev}:${entry.name}`;
        if (knownArtifacts[path]?.revision === revision) {
          outcomes.set(path, { kind: "unchanged" });
          return;
        }
        outcomes.set(path, await readFile(session, entry, path, revision));
      };

      let restart = false;
      let pages = 0;
      while (
        pending.length > 0 &&
        pages < PROVIDER_PAGE_BUDGET &&
        session.observed.metrics().providerCalls < REQUEST_BUDGET
      ) {
        pages += 1;
        const id = pending[0]!;
        const cursor = cursors[id];
        let page: DropboxPage;
        try {
          page = cursor
            ? await session.list("list_folder/continue", { cursor })
            : await session.list("list_folder", {
                path: folders.find((folder) => folder.id === id)!.folderId,
                recursive: true,
                limit: PAGE_SIZE,
              });
        } catch (error) {
          // The cursor expired, or its folder was moved or deleted. The next
          // claim scans afresh, so whatever vanished meanwhile is removed too.
          if (
            cursor &&
            (isGone(error) || (error instanceof DropboxEndpointError && error.code === "reset"))
          ) {
            restart = true;
            break;
          }
          if (!isGone(error)) throw error;
          missingFolders.push({ remoteId: null, reason: "folder_not_found" });
          pending.shift();
          continue;
        }
        for (const entry of page.entries) await apply(entry);
        cursors[id] = page.cursor;
        if (!page.has_more) pending.shift();
      }

      const continuationRequired = restart || pending.length > 0;
      const idsOf = (kind: Outcome["kind"]) =>
        [...outcomes].filter(([, outcome]) => outcome.kind === kind).map(([id]) => id);
      return {
        artifacts: [...outcomes.values()].flatMap((outcome) =>
          outcome.kind === "artifact" ? [outcome.artifact] : []
        ),
        unchangedRemoteIds: idsOf("unchanged"),
        deletedRemoteIds: idsOf("deleted"),
        skipped: [
          ...[...outcomes].flatMap(([remoteId, outcome]) =>
            outcome.kind === "skipped" ? [{ remoteId, reason: outcome.reason }] : []
          ),
          ...missingFolders,
        ],
        checkpoint: restart
          ? {}
          : {
              rootNamespaceId: session.rootNamespaceId,
              cursors,
              ...(continuationRequired
                ? { pending, ...(scanStartedAt ? { scanStartedAt } : {}) }
                : {}),
            },
        continuationRequired,
        completeSnapshotStartedAt: continuationRequired ? undefined : scanStartedAt,
        refreshedCredentials: session.refreshed,
        metrics: session.observed.metrics(),
      };
    },
    async revoke({ connection }) {
      // The endpoint authenticates with the token it revokes, so an expired
      // one has to be renewed first.
      const token = await openApplicationToken(
        "dropbox",
        connection,
        baseClient,
        undefined,
        TOKEN_REFRESH
      );
      const response = await baseClient(`${API}/auth/token/revoke`, {
        method: "POST",
        headers: { authorization: `Bearer ${token.active.accessToken}` },
      });
      if (!response.ok && ![400, 401, 404].includes(response.status)) {
        throw new Error(`Provider revocation returned HTTP ${response.status}`);
      }
    },
  };
}
