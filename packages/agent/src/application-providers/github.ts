import type {
  ApplicationConnection,
  ApplicationScopeOption,
  SelectedApplicationScope,
} from "@agent-hub/core";
import type {
  ApplicationArtifact,
  ApplicationConnector,
  ApplicationCredentials,
} from "../application-connectors";
import {
  ApplicationAccessDeniedError,
  ApplicationRateLimitError,
  PROVIDER_PAGE_BUDGET,
  applicationJsonRequest,
  applicationRetryAfterMs,
  isApplicationHttpStatus,
  observeHttpClient,
  openApplicationToken,
  optionalTrustedUrl,
  selectedApplicationScopes,
  trustedUrl,
  type ApplicationHttpClient,
  type ApplicationTokenRefresh,
} from "../application-provider-http";
import {
  isRepositoryDocument,
  isSkippedDirectory,
  readRepositoryDocument,
} from "./repository-documents";

const API_HOST = "api.github.com";
const API = `https://${API_HOST}`;
const HEADERS = {
  accept: "application/vnd.github+json",
  "x-github-api-version": "2022-11-28",
  // GitHub refuses a request that does not name its client.
  "user-agent": "Ciele",
};
const TOKEN_REFRESH: ApplicationTokenRefresh = {
  tokenUrl: "https://github.com/login/oauth/access_token",
  allowedHosts: ["github.com"],
};

const LIST_PAGE_SIZE = 100;
const MAX_SCOPES = 500;
const DOWNLOADS_PER_CLAIM = 25;
/** Items settled without a download still cost one database write each. */
const ITEMS_PER_CLAIM = 500;
const DOCUMENT_MAX_BYTES = 1024 * 1024;

type Item = Record<string, unknown>;

/** A place in the walk: a document, or a directory read to its end. */
interface Step {
  path: string;
  document?: { sha: string; size: number };
}

interface Checkpoint {
  scanStartedAt?: string;
  scopeIndex?: number;
  /** The commit tree being read: immutable, so a push cannot shift the walk. */
  treeSha?: string;
  /** Path of the last settled step. */
  after?: string;
  /** Some repository answered, so a refusal is about one repository, not the token. */
  answered?: boolean;
  denied?: boolean;
}

/** GitHub reports rate limits as 403 too, and a renamed repository as a redirect. */
function gitHubClient(client: ApplicationHttpClient): ApplicationHttpClient {
  return async (url, options) => {
    const read = !options.method;
    let response = await client(url, read ? { ...options, redirect: "manual" } : options);
    const location = response.headers.get("location");
    if (read && location && response.status >= 300 && response.status < 400) {
      response = await client(trustedUrl(new URL(location, url).toString(), [API_HOST]), options);
    }
    if (response.status === 403 || response.status === 429) {
      const { headers } = response;
      if (!headers.has("retry-after") && headers.get("x-ratelimit-remaining") === "0") {
        const reset = Number(headers.get("x-ratelimit-reset")) * 1000;
        throw new ApplicationRateLimitError(Math.max(0, reset - Date.now()));
      }
      if (headers.has("retry-after") || response.status === 429 || /rate limit/i.test(response.text)) {
        throw new ApplicationRateLimitError(applicationRetryAfterMs(headers));
      }
    }
    return response;
  };
}

function list(page: Item, key: string): Item[] {
  // An unexpected shape must not read as an empty list: that would delete content.
  if (!Array.isArray(page[key])) throw new Error(`GitHub returned no ${key} list`);
  return page[key] as Item[];
}

const endOf = (directory: string) => `${directory}/\uffff`;

/** The documents of a tree after a path, in one fixed order. */
async function* walk(
  readTree: (sha: string, recursive: boolean) => Promise<Item>,
  sha: string,
  prefix: string,
  after: string
): AsyncGenerator<Step> {
  const whole = await readTree(sha, true);
  // Too large to list at once: read this level, then each directory by itself.
  const level = whole.truncated ? await readTree(sha, false) : whole;
  if (level.truncated) throw new Error("GitHub could not list a directory completely");
  const entries = list(level, "tree")
    .map((entry) => ({ entry, path: prefix + String(entry.path) }))
    .filter(({ entry, path }) =>
      entry.type === "tree"
        ? whole.truncated && !isSkippedDirectory(`${path}/`) && endOf(path) > after
        : entry.type === "blob" &&
          // Mode 120000 is a symbolic link, whose content is only a path.
          String(entry.mode).startsWith("100") &&
          isRepositoryDocument(path) &&
          path > after
    )
    .map((item) => ({ ...item, key: item.entry.type === "tree" ? `${item.path}/` : item.path }))
    .sort((a, b) => (a.key < b.key ? -1 : 1));
  for (const { entry, path } of entries) {
    if (entry.type === "tree") {
      yield* walk(readTree, String(entry.sha), `${path}/`, after);
      yield { path: endOf(path) };
    } else {
      yield { path, document: { sha: String(entry.sha), size: Number(entry.size ?? 0) } };
    }
  }
}

async function openGitHub(
  baseClient: ApplicationHttpClient,
  connection: ApplicationConnection,
  onRefreshed?: (credentials: ApplicationCredentials) => Promise<void>
) {
  const client = gitHubClient(baseClient);
  const token = await openApplicationToken("github", connection, client, onRefreshed, TOKEN_REFRESH);
  const get = (path: string) =>
    applicationJsonRequest<Item>(client, API + path, token.active.accessToken, [API_HOST], HEADERS);
  return { token, get };
}

export function gitHubConnector(baseClient: ApplicationHttpClient): ApplicationConnector {
  return {
    provider: "github",
    async discoverScopes({ connection, onCredentialsRefreshed }) {
      const { token, get } = await openGitHub(baseClient, connection, onCredentialsRefreshed);
      async function* pages(path: string, key: string): AsyncGenerator<Item> {
        for (let page = 1; ; page += 1) {
          const items = list(await get(`${path}?per_page=${LIST_PAGE_SIZE}&page=${page}`), key);
          yield* items;
          if (items.length < LIST_PAGE_SIZE) return;
        }
      }
      const scopes: ApplicationScopeOption[] = [];
      installations: for await (const installation of pages("/user/installations", "installations")) {
        const permissions = (installation.permissions ?? {}) as Item;
        if (installation.suspended_at || !permissions.contents) continue;
        try {
          for await (const repository of pages(
            `/user/installations/${Number(installation.id)}/repositories`,
            "repositories"
          )) {
            if (repository.archived || repository.disabled) continue;
            scopes.push({
              id: `repository:${repository.id}`,
              label: String(repository.full_name),
              kind: "repository",
              parentId: null,
              metadata: {
                repositoryId: Number(repository.id),
                fullName: String(repository.full_name),
              },
            });
            if (scopes.length >= MAX_SCOPES) break installations;
          }
        } catch (error) {
          // One organization can refuse the token (single sign-on, IP allow list).
          if (!(error instanceof ApplicationAccessDeniedError)) throw error;
        }
      }
      return { scopes, refreshedCredentials: token.refreshed };
    },

    /**
     * A full scan each run. One tree lists a whole repository with the hash of
     * every file, so an unchanged document costs no request of its own.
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
      const { token, get } = await openGitHub(observed.client, connection, onCredentialsRefreshed);
      const selected = selectedApplicationScopes(applicationImport);
      const checkpoint = applicationImport.checkpoint as Checkpoint;
      const scanStartedAt =
        checkpoint.scanStartedAt ?? syncStartedAt ?? new Date().toISOString();
      let { scopeIndex = 0, treeSha = "", after = "", answered = false, denied = false } = checkpoint;

      const artifacts = new Map<string, ApplicationArtifact>();
      const unchanged = new Set<string>();
      const skipped = new Map<string, string>();
      let trees = 0;
      let downloads = 0;
      let settled = 0;
      const exhausted = () =>
        trees >= PROVIDER_PAGE_BUDGET ||
        downloads >= DOWNLOADS_PER_CLAIM ||
        settled >= ITEMS_PER_CLAIM;

      /** Null when the repository is gone, was replaced, or holds nothing current. */
      const openRepository = async (metadata: Item) => {
        const [owner, name] = String(metadata.fullName).split("/").map(encodeURIComponent);
        const found = await get(`/repos/${owner}/${name}`).catch((error: unknown) => {
          // 451 is a repository taken down for legal reasons.
          if (isApplicationHttpStatus(error, 404) || isApplicationHttpStatus(error, 451)) return null;
          throw error;
        });
        // After a rename, somebody else's repository can take the old name.
        if (!found || Number(found.id) !== Number(metadata.repositoryId)) return null;
        if (found.archived || found.disabled) return null;
        const fullName = String(found.full_name);
        return {
          path: `/repos/${fullName.split("/").map(encodeURIComponent).join("/")}`,
          fullName,
          branch: String(found.default_branch),
        };
      };

      const branchTree = async (path: string, branch: string): Promise<string | null> => {
        const found = await get(`${path}/branches/${encodeURIComponent(branch)}`).catch(
          (error: unknown) => {
            // The repository answered, so it has no commit yet.
            if (isApplicationHttpStatus(error, 404)) return null;
            throw error;
          }
        );
        if (!found) return null;
        const commit = (found.commit as Item | undefined)?.commit as Item | undefined;
        const sha = (commit?.tree as Item | undefined)?.sha;
        if (typeof sha !== "string") throw new Error("GitHub returned a branch without a tree");
        return sha;
      };

      const importDocument = async (
        repository: { path: string; fullName: string; branch: string },
        repositoryId: number,
        path: string,
        { sha, size }: { sha: string; size: number }
      ) => {
        const remoteId = `${repositoryId}:${path}`;
        if (knownArtifacts[remoteId]?.revision === sha) {
          unchanged.add(remoteId);
          return;
        }
        if (size > DOCUMENT_MAX_BYTES) {
          skipped.set(remoteId, "file_too_large");
          return;
        }
        downloads += 1;
        const blob = await get(`${repository.path}/git/blobs/${sha}`).catch((error: unknown) => {
          if (error instanceof ApplicationAccessDeniedError) return null;
          throw error;
        });
        if (!blob) {
          skipped.set(remoteId, "access_denied");
          return;
        }
        if (blob.encoding !== "base64" || typeof blob.content !== "string") {
          throw new Error("GitHub returned a file without content");
        }
        const raw = Buffer.from(blob.content, "base64").toString("utf8");
        const { title, text, draft } = readRepositoryDocument(path, raw);
        const refusal = raw.includes("\0")
          ? "not_text"
          : draft
            ? "draft"
            : !text
              ? "empty_content"
              : null;
        if (refusal) {
          skipped.set(remoteId, refusal);
          return;
        }
        const page = [repository.fullName, "blob", repository.branch, path].join("/");
        artifacts.set(remoteId, {
          remoteId,
          title,
          text,
          canonicalUrl: optionalTrustedUrl(
            `https://github.com/${page.split("/").map(encodeURIComponent).join("/")}`,
            ["github.com"]
          ),
          revision: sha,
          updatedAt: null,
          metadata: { repository: repository.fullName, path },
        });
      };

      /** Reads on in one repository; false when the claim ran out before its end. */
      const readRepository = async ({ id, metadata }: SelectedApplicationScope): Promise<boolean> => {
        const repository = await openRepository(metadata);
        if (!repository) {
          skipped.set(id, "repository_not_available");
          return true;
        }
        answered = true;
        treeSha ||= (await branchTree(repository.path, repository.branch)) ?? "";
        if (!treeSha) return true;
        const readTree = (sha: string, recursive: boolean) => {
          trees += 1;
          return get(`${repository.path}/git/trees/${sha}${recursive ? "?recursive=1" : ""}`);
        };
        for await (const { path, document } of walk(readTree, treeSha, "", after)) {
          if (document) {
            await importDocument(repository, Number(metadata.repositoryId), path, document);
            settled += 1;
          }
          after = path;
          // Checked only after a step, so every claim moves the walk forward.
          if (exhausted()) return false;
        }
        return true;
      };

      while (scopeIndex < selected.length) {
        const resumed = treeSha !== "";
        try {
          if (!(await readRepository(selected[scopeIndex]!))) break;
        } catch (error) {
          if (resumed && isApplicationHttpStatus(error, 404)) {
            // A force push discarded the tree: read the current one from its start.
            treeSha = "";
            after = "";
            continue;
          }
          if (!(error instanceof ApplicationAccessDeniedError)) throw error;
          denied = true;
          skipped.set(selected[scopeIndex]!.id, "access_denied");
        }
        scopeIndex += 1;
        treeSha = "";
        after = "";
        if (exhausted()) break;
      }

      const continuationRequired = scopeIndex < selected.length;
      // Nothing answered at all: that is the grant, and it deletes nothing.
      if (!continuationRequired && denied && !answered) throw new ApplicationAccessDeniedError();
      const next: Checkpoint = continuationRequired
        ? { scanStartedAt, scopeIndex, treeSha, after, answered, denied }
        : {};
      return {
        artifacts: [...artifacts.values()],
        unchangedRemoteIds: [...unchanged],
        skipped: [...skipped].map(([remoteId, reason]) => ({ remoteId, reason })),
        checkpoint: { ...next },
        continuationRequired,
        completeSnapshotStartedAt: continuationRequired ? undefined : scanStartedAt,
        refreshedCredentials: token.refreshed,
        metrics: observed.metrics(),
      };
    },

    async revoke({ connection }) {
      // Renewed first: revoking an expired token would leave its refresh token usable.
      const { active } = (await openGitHub(baseClient, connection)).token;
      // The token, not the grant: the same person may have connected twice.
      const response = await baseClient(
        `${API}/applications/${encodeURIComponent(active.clientId ?? "")}/token`,
        {
          method: "DELETE",
          headers: {
            ...HEADERS,
            "content-type": "application/json",
            authorization: `Basic ${Buffer.from(
              `${active.clientId}:${active.clientSecret ?? ""}`
            ).toString("base64")}`,
          },
          body: JSON.stringify({ access_token: active.accessToken }),
        }
      );
      if (!response.ok && response.status !== 400 && response.status !== 404) {
        throw new Error(`Provider revocation returned HTTP ${response.status}`);
      }
    },
  };
}
