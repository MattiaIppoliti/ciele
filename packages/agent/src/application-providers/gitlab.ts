import { createHash } from "node:crypto";
import type { ApplicationScopeOption } from "@agent-hub/core";
import type { ApplicationArtifact, ApplicationConnector } from "../application-connectors";
import { extractApplicationFile } from "../application-files";
import {
  ApplicationAccessDeniedError,
  ApplicationArtifactSkipError,
  ApplicationAuthorizationError,
  ApplicationRateLimitError,
  PROVIDER_PAGE_BUDGET,
  applicationCredentials,
  applicationJsonRequest,
  isApplicationHttpStatus,
  observeHttpClient,
  openApplicationToken,
  optionalTrustedUrl,
  selectedApplicationScopes,
  type ApplicationHttpClient,
  type ApplicationTokenRefresh,
} from "../application-provider-http";
import { isRepositoryDocument, readRepositoryDocument } from "./repository-documents";

type Item = Record<string, unknown>;

const HOSTS = ["gitlab.com"];
const API = "https://gitlab.com/api/v4";
const MAX_SCOPES = 500;
const PAGE_SIZE = 100;
/** Files and wiki pages imported by one claim. A Free account has 100 API requests a minute. */
const BODIES_PER_CLAIM = 25;
/** A larger text file is a data dump or generated output, not documentation. */
const DOCUMENT_MAX_BYTES = 2 * 1024 * 1024;

const TOKEN_REFRESH: ApplicationTokenRefresh = {
  tokenUrl: "https://gitlab.com/oauth/token",
  allowedHosts: HOSTS,
};

type Step =
  /** `ref` is a commit, so pushes during the scan cannot shift its pages. */
  | { kind: "tree"; ref: string; pageToken: string; offset: number }
  /** `single`: this wiki is too large to be returned with its content. */
  | { kind: "wiki"; after: string; single?: boolean };

interface Checkpoint {
  scanStartedAt?: string;
  scopeIndex?: number;
  /** Absent at the start of a project. */
  step?: Step;
  /** Some project answered, so a refusal is about one project, not the grant. */
  answered?: boolean;
  denied?: boolean;
}

function gitLabApi(client: ApplicationHttpClient, accessToken: string) {
  /** A path under the API root, or the absolute link of a next page. */
  const get = async <T>(path: string): Promise<{ body: T; next: string }> => {
    let link = "";
    const body = await applicationJsonRequest<T>(
      async (url, options) => {
        const response = await client(url, options);
        link = response.headers.get("link") ?? "";
        return response;
      },
      path.startsWith("/") ? `${API}${path}` : path,
      accessToken,
      HOSTS
    );
    return { body, next: /<([^>]+)>;\s*rel="next"/.exec(link)?.[1] ?? "" };
  };
  const list = async (path: string) => {
    const page = await get<Item[]>(path);
    // Read as empty, any other shape would delete everything imported.
    if (!Array.isArray(page.body)) throw new Error("GitLab returned an unexpected list");
    return page;
  };
  return { get, list };
}

const isUnreadable = (error: unknown) =>
  error instanceof ApplicationAccessDeniedError || isApplicationHttpStatus(error, 404);

/** An answer about access or quota, as opposed to a request that broke. */
const isRefusal = (error: unknown) =>
  isUnreadable(error) ||
  error instanceof ApplicationAuthorizationError ||
  error instanceof ApplicationRateLimitError;

const encodedPath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

/** Whether an Import reads this part: only when everyone who sees the project sees it too. */
function featureAccess(project: Item, feature: "repository" | "wiki") {
  const level = project[`${feature}_access_level`];
  if (level === "enabled" || level === "disabled") return level;
  if (level !== "private") throw new Error(`GitLab returned no ${feature} access level`);
  return project.visibility === "private" ? "enabled" : "members_only";
}

export function gitLabConnector(baseClient: ApplicationHttpClient): ApplicationConnector {
  return {
    provider: "gitlab",
    async discoverScopes({ connection, onCredentialsRefreshed }) {
      const token = await openApplicationToken(
        "gitlab",
        connection,
        baseClient,
        onCredentialsRefreshed,
        TOKEN_REFRESH
      );
      const { list } = gitLabApi(baseClient, token.active.accessToken);
      const scopes: ApplicationScopeOption[] = [];
      // Below Reporter (20) a member cannot read a private project's files.
      let next = `/projects?membership=true&min_access_level=20&archived=false&pagination=keyset&order_by=id&sort=desc&per_page=${PAGE_SIZE}`;
      while (next && scopes.length < MAX_SCOPES) {
        const page = await list(next);
        for (const project of page.body) {
          if (project.marked_for_deletion_on) continue;
          if (
            featureAccess(project, "repository") !== "enabled" &&
            featureAccess(project, "wiki") !== "enabled"
          ) {
            continue;
          }
          scopes.push({
            id: `project:${project.id}`,
            label: String(project.path_with_namespace),
            kind: "project",
            parentId: null,
            metadata: { projectId: String(project.id) },
          });
        }
        next = page.next;
      }
      return {
        scopes: scopes.slice(0, MAX_SCOPES).sort((a, b) => a.label.localeCompare(b.label)),
        refreshedCredentials: token.refreshed,
      };
    },

    /** A full scan each run: a tree listing carries every file's blob id. */
    async synchronize({
      connection,
      applicationImport,
      syncStartedAt,
      knownArtifacts,
      knownRemoteIds = Object.keys(knownArtifacts),
      onCredentialsRefreshed,
      onProgress,
    }) {
      const observed = observeHttpClient(baseClient, onProgress);
      const token = await openApplicationToken(
        "gitlab",
        connection,
        observed.client,
        onCredentialsRefreshed,
        TOKEN_REFRESH
      );
      const authorization = `Bearer ${token.active.accessToken}`;
      const { get, list } = gitLabApi(observed.client, token.active.accessToken);
      const selected = selectedApplicationScopes(applicationImport);
      const checkpoint = applicationImport.checkpoint as Checkpoint;
      const scanStartedAt =
        checkpoint.scanStartedAt ?? syncStartedAt ?? new Date().toISOString();
      let { scopeIndex = 0, step, answered = false, denied = false } = checkpoint;
      let bodies = 0;

      const artifacts: ApplicationArtifact[] = [];
      const unchangedRemoteIds: string[] = [];
      const skipped: Array<{ remoteId: string | null; reason: string }> = [];
      const failed: Array<{ remoteId: string | null; reason: string }> = [];

      /** Part of a readable project did not answer: that is no proof its content is gone. */
      const keep = (prefix: string, reason: string) => {
        for (const id of knownRemoteIds) if (id.startsWith(prefix)) unchangedRemoteIds.push(id);
        failed.push({ remoteId: null, reason });
      };

      const opens = (project: Item, feature: "repository" | "wiki") => {
        const access = featureAccess(project, feature);
        if (access === "members_only") {
          skipped.push({ remoteId: null, reason: `${feature}_members_only` });
        }
        return access === "enabled";
      };

      const importFile = async (project: Item, ref: string, entry: Item) => {
        const path = String(entry.path);
        const remoteId = `file:${project.id}:${path}`;
        const revision = String(entry.id);
        if (knownArtifacts[remoteId]?.revision === revision) {
          unchangedRemoteIds.push(remoteId);
          return;
        }
        bodies += 1;
        const skip = (reason: string) => skipped.push({ remoteId, reason });
        let text: string;
        try {
          text = await extractApplicationFile(
            (url, options) =>
              observed.client(url, { ...options, maxResponseBytes: DOCUMENT_MAX_BYTES }),
            `${API}/projects/${project.id}/repository/blobs/${encodeURIComponent(revision)}/raw`,
            "document.txt",
            { allowedHosts: HOSTS, headers: { authorization } }
          );
        } catch (error) {
          if (error instanceof ApplicationAccessDeniedError) return void skip("access_denied");
          if (error instanceof ApplicationArtifactSkipError) return void skip("empty_or_unreadable");
          if (isRefusal(error)) throw error;
          // The tree has no sizes, and a body over the limit fails like a
          // dropped connection does. Only the file's own headers tell them apart.
          const { headers } = await observed.client(
            `${API}/projects/${project.id}/repository/files/${encodeURIComponent(path)}?ref=${ref}`,
            // GitLab declares the length of the body a GET would have.
            { method: "HEAD", headers: { authorization }, maxResponseBytes: Number.MAX_SAFE_INTEGER }
          );
          if (Number(headers.get("x-gitlab-size")) <= DOCUMENT_MAX_BYTES) throw error;
          return void skip("file_too_large");
        }
        if (text.includes("\0")) return void skip("binary_content");
        if (text.startsWith("version https://git-lfs.github.com/spec/")) {
          return void skip("lfs_pointer");
        }
        const document = readRepositoryDocument(path, text);
        if (document.draft) return void skip("draft");
        if (!document.text) return void skip("empty_or_unreadable");
        artifacts.push({
          remoteId,
          title: document.title,
          text: document.text,
          canonicalUrl: optionalTrustedUrl(
            `${project.web_url}/-/blob/HEAD/${encodedPath(path)}`,
            HOSTS
          ),
          revision,
          updatedAt: null,
          metadata: { project: String(project.path_with_namespace), path },
        });
      };

      const readTree = async (project: Item, step: Step & { kind: "tree" }): Promise<Step> => {
        const query = new URLSearchParams({
          ref: step.ref,
          recursive: "true",
          pagination: "keyset",
          per_page: String(PAGE_SIZE),
          ...(step.pageToken ? { page_token: step.pageToken } : {}),
        });
        const page = await list(`/projects/${project.id}/repository/tree?${query}`);
        for (let offset = step.offset; offset < page.body.length; offset += 1) {
          if (bodies >= BODIES_PER_CLAIM) return { ...step, offset };
          const entry = page.body[offset]!;
          if (typeof entry.id !== "string" || typeof entry.path !== "string") {
            throw new Error("GitLab returned an unexpected tree entry");
          }
          // Mode 120000 is a symbolic link, whose content is only a path.
          if (entry.type !== "blob" || entry.mode === "120000") continue;
          if (!isRepositoryDocument(entry.path)) continue;
          await importFile(project, step.ref, entry);
        }
        if (!page.next) return { kind: "wiki", after: "" };
        const pageToken = new URL(page.next, API).searchParams.get("page_token");
        if (!pageToken) throw new Error("GitLab returned a next page without a token");
        return { ...step, pageToken, offset: 0 };
      };

      const startProject = async (project: Item): Promise<Step> => {
        if (!opens(project, "repository") || project.empty_repo === true) {
          return { kind: "wiki", after: "" };
        }
        // GitLab names no default branch to an account that may not read the files.
        if (!project.default_branch) throw new ApplicationAccessDeniedError();
        const { body: branch } = await get<{ commit?: { id?: string } }>(
          `/projects/${project.id}/repository/branches/${encodeURIComponent(String(project.default_branch))}`
        );
        if (!branch.commit?.id) throw new Error("GitLab returned a branch without a commit");
        return readTree(project, { kind: "tree", ref: branch.commit.id, pageToken: "", offset: 0 });
      };

      /** Returns where to resume, or undefined when the project is finished. */
      const readWiki = async (
        project: Item,
        step: Step & { kind: "wiki" }
      ): Promise<Step | undefined> => {
        if (!opens(project, "wiki")) return undefined;
        const wikis = `/projects/${project.id}/wikis`;
        const prefix = `wiki:${project.id}:`;
        let { after, single } = step;
        let pages: Item[] | undefined;
        if (!single) {
          try {
            pages = (await list(`${wikis}?with_content=true`)).body;
          } catch (error) {
            if (isRefusal(error)) throw error;
            // GitLab answers 500 for a wiki of about a thousand pages.
            single = true;
          }
        }
        pages ??= (await list(wikis)).body;

        // GitLab also answers an empty list when it could not read the wiki's
        // repository, so one page has to confirm that they are gone.
        const known = knownRemoteIds.find((id) => id.startsWith(prefix));
        if (pages.length === 0 && known) {
          try {
            await get(`${wikis}/${encodeURIComponent(known.slice(prefix.length))}`);
            keep(prefix, "wiki_not_readable");
          } catch (error) {
            if (!isApplicationHttpStatus(error, 404)) throw error;
          }
          return undefined;
        }

        const slugs = pages.map((page) => {
          if (typeof page.slug !== "string") {
            throw new Error("GitLab returned an unexpected wiki page");
          }
          return { slug: page.slug, page };
        });
        slugs.sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
        for (const { slug, page: listed } of slugs) {
          // Navigation and page templates are wiki pages too, but not content.
          if (slug <= after || slug === "_sidebar" || slug.startsWith("templates/")) continue;
          if (bodies >= BODIES_PER_CLAIM) return { kind: "wiki", after, single };
          after = slug;
          let page = listed;
          if (typeof page.content !== "string") {
            bodies += 1;
            try {
              page = (await get<Item>(`${wikis}/${encodeURIComponent(slug)}`)).body;
            } catch (error) {
              // Deleted since the listing.
              if (isApplicationHttpStatus(error, 404)) continue;
              throw error;
            }
            if (typeof page.content !== "string") {
              throw new Error("GitLab returned a wiki page without content");
            }
          }
          const remoteId = `${prefix}${slug}`;
          const text = String(page.content).trim();
          const front = (page.front_matter ?? {}) as { title?: unknown };
          const title = String(front.title || page.title || slug);
          // The API reports neither a version nor a date for a wiki page.
          const revision = createHash("sha256").update(JSON.stringify([title, text])).digest("hex");
          if (knownArtifacts[remoteId]?.revision === revision) {
            unchangedRemoteIds.push(remoteId);
            continue;
          }
          if (!text) {
            skipped.push({ remoteId, reason: "empty_content" });
            continue;
          }
          if (page === listed) bodies += 1;
          artifacts.push({
            remoteId,
            title,
            text,
            canonicalUrl: optionalTrustedUrl(
              `${project.web_url}/-/wikis/${encodedPath(slug)}`,
              HOSTS
            ),
            revision,
            updatedAt: null,
            metadata: { project: String(project.path_with_namespace), slug },
          });
        }
        return undefined;
      };

      const openProject = async (scopeId: string, projectId: string): Promise<Item | null> => {
        let reason = "project_not_accessible";
        try {
          const { body } = await get<Item>(`/projects/${encodeURIComponent(projectId)}`);
          answered = true;
          if (!body.archived && !body.marked_for_deletion_on) return body;
          reason = body.archived ? "project_archived" : "project_marked_for_deletion";
        } catch (error) {
          if (!isUnreadable(error)) throw error;
          denied ||= error instanceof ApplicationAccessDeniedError;
        }
        skipped.push({ remoteId: scopeId, reason });
        return null;
      };

      let project: Item | null = null;
      const nextProject = () => {
        project = null;
        step = undefined;
        scopeIndex += 1;
      };
      for (
        let pages = 0;
        scopeIndex < selected.length && pages < PROVIDER_PAGE_BUDGET && bodies < BODIES_PER_CLAIM;
        pages += 1
      ) {
        const scope = selected[scopeIndex]!;
        const projectId = String(scope.metadata.projectId);
        project ??= await openProject(scope.id, projectId);
        if (!project) {
          nextProject();
          continue;
        }
        const current: Step | undefined = step;
        try {
          step =
            current?.kind === "wiki"
              ? await readWiki(project, current)
              : current
                ? await readTree(project, current)
                : await startProject(project);
          if (!step) nextProject();
        } catch (error) {
          if (
            pages === 0 &&
            current?.kind === "tree" &&
            [404, 422].some((status) => isApplicationHttpStatus(error, status))
          ) {
            // Since the last claim a rewritten history dropped the commit, or
            // its page token expired: list this project from the start.
            step = undefined;
          } else if (!isUnreadable(error)) {
            throw error;
          } else {
            const [prefix, reason] =
              current?.kind === "wiki"
                ? [`wiki:${projectId}:`, "wiki_not_readable"]
                : [`file:${projectId}:`, "repository_not_readable"];
            // A refusal removes what this account may no longer read.
            if (error instanceof ApplicationAccessDeniedError) {
              skipped.push({ remoteId: null, reason });
            } else {
              keep(prefix, reason);
            }
            if (current?.kind === "wiki") nextProject();
            else step = { kind: "wiki", after: "" };
          }
        }
      }
      const continuationRequired = scopeIndex < selected.length;
      // Nothing answered at all: that is the grant, and it deletes nothing.
      if (!continuationRequired && denied && !answered) throw new ApplicationAccessDeniedError();
      const next: Checkpoint = continuationRequired
        ? { scanStartedAt, scopeIndex, step, answered, denied }
        : {};
      return {
        artifacts,
        unchangedRemoteIds,
        skipped,
        failed,
        checkpoint: { ...next },
        continuationRequired,
        completeSnapshotStartedAt: continuationRequired ? undefined : scanStartedAt,
        refreshedCredentials: token.refreshed,
        metrics: observed.metrics(),
      };
    },

    async revoke({ connection }) {
      // Not renewed first: revoking the refresh token also ends the access
      // token issued with it, even an expired one.
      const credentials = applicationCredentials(connection);
      const response = await baseClient("https://gitlab.com/oauth/revoke", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: credentials.clientId ?? "",
          client_secret: credentials.clientSecret ?? "",
          token: credentials.refreshToken ?? credentials.accessToken,
        }).toString(),
      });
      if (!response.ok && response.status !== 400 && response.status !== 404) {
        throw new Error(`Provider revocation returned HTTP ${response.status}`);
      }
    },
  };
}
