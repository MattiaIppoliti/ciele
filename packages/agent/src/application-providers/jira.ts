import type { ApplicationScopeOption } from "@agent-hub/core";
import type { ApplicationArtifact, ApplicationConnector } from "../application-connectors";
import {
  applicationJsonRequest,
  isApplicationHttpStatus,
  applicationValueArray,
  observeHttpClient,
  openApplicationToken,
  optionalTrustedUrl,
  PROVIDER_PAGE_BUDGET,
  selectedApplicationScopes,
  type ApplicationHttpClient,
  type ApplicationTokenRefresh,
} from "../application-provider-http";

const API_ORIGIN = "https://api.atlassian.com";
const API_HOSTS = ["api.atlassian.com"];
const TOKEN_REFRESH: ApplicationTokenRefresh = {
  tokenUrl: "https://auth.atlassian.com/oauth/token",
  allowedHosts: ["auth.atlassian.com"],
  format: "json",
};

const MAX_SCOPE_OPTIONS = 500;
const LIST_PAGE_SIZE = 100;
/** Bodies per request, so embedded comments stay well under the response cap. */
const DETAIL_BATCH_SIZE = 25;
/** A claim ends with the list page on which it reaches this many changed issues. */
const CHANGED_ISSUES_PER_CLAIM = 50;

const LIST_FIELDS = ["updated", "security", "softArchived"];
const DETAIL_FIELDS = [
  ...LIST_FIELDS,
  "summary",
  "issuetype",
  "status",
  "resolution",
  "project",
  "description",
  "comment",
];

type Json = Record<string, unknown>;

const record = (value: unknown): Json =>
  value && typeof value === "object" ? (value as Json) : {};

function adfInline(node: Json): string {
  const attrs = record(node.attrs);
  switch (node.type) {
    case "text": {
      const text = String(node.text ?? "");
      const link = applicationValueArray(node, "marks").find((mark) => mark.type === "link");
      const href = String(record(link?.attrs).href ?? "");
      return href && href !== text ? `[${text}](${href})` : text;
    }
    case "hardBreak":
      return "\n";
    case "date": {
      const date = new Date(Number(attrs.timestamp));
      return Number.isNaN(date.getTime()) ? "" : date.toISOString().slice(0, 10);
    }
    default:
      return (
        String(attrs.text ?? attrs.shortName ?? attrs.url ?? attrs.alt ?? "") ||
        applicationValueArray(node, "content").map(adfInline).join("")
      );
  }
}

function adfBlock(node: Json): string {
  const attrs = record(node.attrs);
  const children = applicationValueArray(node, "content");
  const inline = () => children.map(adfInline).join("");
  const blocks = (separator = "\n\n") =>
    children.map(adfBlock).filter(Boolean).join(separator);
  switch (node.type) {
    case "paragraph":
      return inline().trim();
    case "heading":
      return `${"#".repeat(Number(attrs.level) || 1)} ${inline()}`;
    case "codeBlock":
      return `\`\`\`${String(attrs.language ?? "")}\n${inline()}\n\`\`\``;
    case "rule":
      return "---";
    case "blockquote":
      return blocks().replace(/^/gm, "> ");
    case "bulletList":
    case "orderedList":
    case "taskList":
    case "decisionList":
      return children
        .map((item, index) => {
          const marker =
            node.type === "orderedList" ? `${Number(attrs.order ?? 1) + index}.` : "-";
          const text = adfBlock(item).replace(/\n/g, `\n${" ".repeat(marker.length + 1)}`);
          return `${marker} ${text}`;
        })
        .join("\n");
    case "listItem":
      return blocks("\n");
    case "taskItem":
    case "decisionItem":
      return inline();
    case "table": {
      const rows = children.map((row) =>
        applicationValueArray(row, "content").map((cell) =>
          adfBlock(cell).replace(/\s*\n\s*/g, " ")
        )
      );
      const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
      const [header = [], ...body] = rows;
      return [line(header), line(header.map(() => "---")), ...body.map(line)].join("\n");
    }
    default:
      // Panels, expands, cells and layouts are their children; a leaf such as
      // a card or a media node is whatever words its attributes carry.
      return children.length > 0
        ? [String(attrs.title ?? ""), blocks()].filter(Boolean).join("\n\n")
        : adfInline(node);
  }
}

/** Atlassian Document Format as Markdown. */
export function adfToText(document: unknown): string {
  if (typeof document === "string") return document.trim();
  return document ? adfBlock(record(document)).trim() : "";
}

/** One spelling per instant: Jira writes the offset of the reader's time zone. */
function jiraTimestamp(value: unknown): string | null {
  const raw = String(value ?? "");
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? raw || null : date.toISOString();
}

function exclusionReason(fields: Json): string | null {
  if (fields.security) return "restricted_issue";
  return record(fields.softArchived).isArchived ? "archived_issue" : null;
}

/**
 * Jira Service Management marks an internal note with `jsdPublic: false`. In a
 * service project, or one whose type is unknown, a comment without the flag is
 * treated as internal too.
 */
function isPublicComment(comment: Json, projectType: unknown): boolean {
  if (comment.visibility) return false;
  return projectType && projectType !== "service_desk"
    ? comment.jsdPublic !== false
    : comment.jsdPublic === true;
}

export function jiraConnector(baseClient: ApplicationHttpClient): ApplicationConnector {
  return {
    provider: "jira",
    async discoverScopes({ connection, onCredentialsRefreshed }) {
      const token = await openApplicationToken(
        "jira",
        connection,
        baseClient,
        onCredentialsRefreshed,
        TOKEN_REFRESH
      );
      const get = <T>(path: string) =>
        applicationJsonRequest<T>(
          baseClient,
          `${API_ORIGIN}${path}`,
          token.active.accessToken,
          API_HOSTS
        );
      const resources = await get<Json[]>("/oauth/token/accessible-resources");
      // The same grant can list Confluence, sometimes under the same cloud id.
      const sites = resources.filter(
        ({ scopes }) => Array.isArray(scopes) && scopes.includes("read:jira-work")
      );
      const scopes: ApplicationScopeOption[] = [];
      for (const site of sites) {
        const cloudId = String(site.id);
        let startAt = 0;
        while (scopes.length < MAX_SCOPE_OPTIONS) {
          let page: Json;
          try {
            page = await get<Json>(
              `/ex/jira/${encodeURIComponent(cloudId)}/rest/api/3/project/search?action=browse&orderBy=key&maxResults=${LIST_PAGE_SIZE}&startAt=${startAt}`
            );
          } catch (error) {
            // Documented answer when the member can see no project on the site.
            if (isApplicationHttpStatus(error, 404)) break;
            throw error;
          }
          const projects = applicationValueArray(page, "values");
          for (const project of projects) {
            scopes.push({
              id: `project:${cloudId}:${project.id}`,
              label: `${site.name} / ${project.name} (${project.key})`,
              kind: "project",
              parentId: null,
              metadata: { cloudId, siteUrl: String(site.url), projectId: String(project.id) },
            });
          }
          if (page.isLast || projects.length === 0) break;
          startAt += projects.length;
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
        "jira",
        connection,
        observed.client,
        onCredentialsRefreshed,
        TOKEN_REFRESH
      );
      const scopes = selectedApplicationScopes(applicationImport);
      const { checkpoint } = applicationImport;
      const scanStartedAt = String(
        checkpoint.scanStartedAt ?? syncStartedAt ?? new Date().toISOString()
      );
      let scopeIndex = Number(checkpoint.scopeIndex ?? 0);
      let pageToken = checkpoint.pageToken as string | undefined;
      const artifacts: ApplicationArtifact[] = [];
      const unchangedRemoteIds: string[] = [];
      const skipped: Array<{ remoteId: string | null; reason: string }> = [];

      for (
        let pages = 0;
        scopeIndex < scopes.length &&
        pages < PROVIDER_PAGE_BUDGET &&
        artifacts.length < CHANGED_ISSUES_PER_CLAIM;
        pages += 1
      ) {
        const { cloudId, siteUrl, projectId } = scopes[scopeIndex].metadata as Record<
          "cloudId" | "siteUrl" | "projectId",
          string
        >;
        const selectedProjects = new Set(
          scopes
            .filter((scope) => scope.metadata.cloudId === cloudId)
            .map((scope) => scope.metadata.projectId)
        );
        const request = (path: string, body?: Json) =>
          applicationJsonRequest<Json>(
            observed.client,
            `${API_ORIGIN}/ex/jira/${encodeURIComponent(cloudId)}/rest/api/3${path}`,
            token.active.accessToken,
            API_HOSTS,
            body ? { "content-type": "application/json" } : {},
            body ? { method: "POST", body: JSON.stringify(body) } : {}
          );

        let page: Json;
        try {
          page = await request("/search/jql", {
            jql: `project = ${projectId} ORDER BY key ASC`,
            fields: LIST_FIELDS,
            maxResults: LIST_PAGE_SIZE,
            ...(pageToken ? { nextPageToken: pageToken } : {}),
          });
        } catch (error) {
          if (!isApplicationHttpStatus(error, 400)) throw error;
          if (pageToken) {
            // Page tokens die after 7 days, which a paused Import outlives.
            pageToken = undefined;
            continue;
          }
          // JQL also refuses a project that is gone or no longer visible. Its
          // issues then go unseen and the finished scan removes them.
          const gone = await request(`/project/${encodeURIComponent(projectId)}`).then(
            () => false,
            (probeError: unknown) => {
              if (isApplicationHttpStatus(probeError, 404)) return true;
              throw probeError;
            }
          );
          if (!gone) throw error;
          scopeIndex += 1;
          continue;
        }

        const changedIds: string[] = [];
        for (const issue of applicationValueArray(page, "issues")) {
          const fields = record(issue.fields);
          const remoteId = `${cloudId}:${issue.id}`;
          const reason = exclusionReason(fields);
          if (reason) skipped.push({ remoteId, reason });
          else if (
            knownArtifacts[remoteId] &&
            knownArtifacts[remoteId].revision === jiraTimestamp(fields.updated)
          ) {
            unchangedRemoteIds.push(remoteId);
          } else changedIds.push(String(issue.id));
        }

        for (let start = 0; start < changedIds.length; start += DETAIL_BATCH_SIZE) {
          const batch = changedIds.slice(start, start + DETAIL_BATCH_SIZE);
          const details = await request("/issue/bulkfetch", {
            issueIdsOrKeys: batch,
            fields: DETAIL_FIELDS,
          });
          if (applicationValueArray(details, "issueErrors").length > 0) {
            throw new Error("Jira could not load some issues");
          }
          const issues = new Map(
            applicationValueArray(details, "issues").map((issue) => [String(issue.id), issue])
          );
          for (const id of batch) {
            const remoteId = `${cloudId}:${id}`;
            const issue = issues.get(id);
            const fields = record(issue?.fields);
            const project = record(fields.project);
            // The search index lags, so what it said is checked again here.
            const reason = !issue
              ? "issue_not_readable"
              : exclusionReason(fields) ??
                (selectedProjects.has(String(project.id)) ? null : "outside_selected_projects");
            if (!issue || reason) {
              skipped.push({ remoteId, reason: reason ?? "issue_not_readable" });
              continue;
            }

            // Jira embeds a limited number of comments. The newest 100 are one
            // request, whatever the length of the thread.
            let thread = record(fields.comment);
            let comments = applicationValueArray(thread, "comments");
            if (!fields.comment || Number(thread.total) > comments.length) {
              thread = await request(`/issue/${id}/comment?orderBy=-created&maxResults=100`);
              comments = applicationValueArray(thread, "comments").reverse();
            }
            const commentTexts = comments
              .filter((comment) => isPublicComment(comment, project.projectTypeKey))
              .flatMap((comment) => {
                const body = adfToText(comment.body);
                const author = String(record(comment.author).displayName ?? "Unknown");
                return body
                  ? [`### ${author}, ${String(comment.created ?? "").slice(0, 10)}`, body]
                  : [];
              });
            if (Number(thread.total) > comments.length) {
              commentTexts.unshift("Older comments on this issue are not included.");
            }

            const key = String(issue.key);
            const name = (field: string) => String(record(fields[field]).name ?? "");
            const type = name("issuetype");
            const status = name("status");
            const resolution = name("resolution");
            const updated = jiraTimestamp(fields.updated);
            artifacts.push({
              remoteId,
              title: `${key}: ${String(fields.summary ?? "")}`,
              text: [
                `Type: ${type}\nStatus: ${status}\nResolution: ${resolution || "Unresolved"}`,
                adfToText(fields.description),
                ...(commentTexts.length > 0 ? ["## Comments", ...commentTexts] : []),
              ]
                .filter(Boolean)
                .join("\n\n"),
              canonicalUrl: optionalTrustedUrl(`${siteUrl}/browse/${key}`, [
                new URL(siteUrl).hostname,
              ]),
              revision: updated,
              updatedAt: updated,
              metadata: { key, projectKey: String(project.key ?? ""), type, status, resolution },
            });
          }
        }

        pageToken = page.isLast ? undefined : (page.nextPageToken as string | undefined);
        if (!pageToken) scopeIndex += 1;
      }

      const continuationRequired = scopeIndex < scopes.length;
      return {
        artifacts,
        unchangedRemoteIds,
        skipped,
        checkpoint: continuationRequired
          ? { scanStartedAt, scopeIndex, ...(pageToken ? { pageToken } : {}) }
          : { syncedAt: new Date().toISOString() },
        continuationRequired,
        completeSnapshotStartedAt: continuationRequired ? undefined : scanStartedAt,
        refreshedCredentials: token.refreshed,
        metrics: observed.metrics(),
      };
    },
  };
}
