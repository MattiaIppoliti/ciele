import type {
  ApplicationArtifact,
  ApplicationConnector,
  ApplicationScopeOption,
} from "../application-connectors";
import {
  ApplicationAccessDeniedError,
  PROVIDER_PAGE_BUDGET,
  applicationJsonRequest,
  applicationValueArray,
  normalizedApplicationText,
  observeHttpClient,
  openApplicationToken,
  optionalTrustedUrl,
  selectedApplicationScopes,
  type ApplicationHttpClient,
  type ApplicationTokenRefresh,
} from "../application-provider-http";

const API_HOST = "api.atlassian.com";
const MAX_SCOPES = 500;
/** Personal spaces are filtered here, so a large site can page past many of them. */
const MAX_DISCOVERY_PAGES = 20;
const ITEMS_PER_PAGE = 20;
/** Ancestor checks make the cost of an item vary; a claim stops listing past this. */
const REQUEST_BUDGET = 300;
/** Only an old scan's cursor can have expired; a younger refusal is a real error. */
const CURSOR_TRUST_MS = 60 * 60 * 1000;

const CONFLUENCE_TOKEN_REFRESH: ApplicationTokenRefresh = {
  tokenUrl: "https://auth.atlassian.com/oauth/token",
  allowedHosts: ["auth.atlassian.com"],
  format: "json",
};

type ContentKind = "pages" | "blogposts";

/** One v2 request; `status` survives a throw so a caller can tell a 404 apart. */
function confluenceApi(client: ApplicationHttpClient, accessToken: string) {
  return async (
    cloudId: string,
    path: string,
    params: Record<string, string> = {}
  ): Promise<{ status: number; body: Record<string, unknown> | null }> => {
    const url = new URL(
      `https://${API_HOST}/ex/confluence/${encodeURIComponent(cloudId)}/wiki/api/v2${path}`
    );
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
    let status = 0;
    try {
      const body = await applicationJsonRequest<Record<string, unknown>>(
        async (target, options) => {
          const response = await client(target, options);
          status = response.status;
          return response;
        },
        url.toString(),
        accessToken,
        [API_HOST]
      );
      return { status, body };
    } catch (error) {
      if (status === 400 || status === 404) return { status, body: null };
      throw error;
    }
  };
}

type ConfluenceApi = ReturnType<typeof confluenceApi>;

/**
 * `_links.next` is relative to the site, not to the OAuth gateway, so only its
 * cursor is used and the request is rebuilt with every parameter, `sort`
 * included: without it the API can end a listing early (CONFCLOUD-78167).
 */
function nextCursor(page: Record<string, unknown>): string {
  const next = (page._links as { next?: unknown } | undefined)?.next;
  return typeof next === "string"
    ? (new URL(next, `https://${API_HOST}`).searchParams.get("cursor") ?? "")
    : "";
}

/** Storage format is XHTML with macros; line breaks survive as a private character. */
async function storageText(storage: string): Promise<string> {
  const marked = storage
    // An HTML parser reads CDATA, where code blocks live, as a comment.
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, code: string) =>
      code
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/\n/g, "\uE000")
    )
    // Macro settings, task bookkeeping and template hints, never prose.
    .replace(/<ac:(parameter|task-id|task-status|placeholder)\b[^>]*>[\s\S]*?<\/ac:\1>/g, "")
    .replace(/<h([1-6])\b[^>]*>/g, (_, level: string) => `\uE000${"#".repeat(Number(level))} `)
    .replace(/<li\b[^>]*>/g, "\uE000- ")
    .replace(/<\/t[dh]>/g, " | ")
    .replace(
      /<br\s*\/?>|<\/(?:p|h[1-6]|li|tr|div|blockquote|pre|ac:task|ac:plain-text-body)>/g,
      "\uE000"
    );
  const text = await normalizedApplicationText(`<div>${marked}</div>`);
  return text
    .split("\uE000")
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n");
}

type SkipReason = "view_restricted" | "restriction_unverifiable";

/**
 * Whether a page is hidden from part of its space. The API reports direct
 * restrictions only, while a restricted ancestor hides its whole subtree, so
 * the chain is walked. Anything that cannot be checked counts as hidden.
 */
function restrictionChecker(api: ConfluenceApi, cloudId: string) {
  const verdicts = new Map<string, Promise<SkipReason | null>>();

  async function inspect(
    path: string,
    listed?: Record<string, unknown>
  ): Promise<SkipReason | null> {
    const state = (await api(cloudId, `${path}/restriction-state`)).body?.state;
    if (state === "VIEW_RESTRICTED") return "view_restricted";
    if (state !== "OPEN" && state !== "EDIT_RESTRICTED") return "restriction_unverifiable";
    const node = listed ?? (await api(cloudId, path)).body;
    if (!node) return "restriction_unverifiable";
    if (!node.parentId) return null;
    // Whiteboards and databases would each need one more consent scope.
    if (node.parentType !== "page" && node.parentType !== "folder") {
      return "restriction_unverifiable";
    }
    return check(`/${node.parentType}s/${encodeURIComponent(String(node.parentId))}`);
  }

  function check(path: string, listed?: Record<string, unknown>): Promise<SkipReason | null> {
    let verdict = verdicts.get(path);
    if (!verdict) {
      verdict = inspect(path, listed).catch((error: unknown) => {
        if (error instanceof ApplicationAccessDeniedError) return "restriction_unverifiable";
        throw error;
      });
      verdicts.set(path, verdict);
    }
    return verdict;
  }
  return check;
}

export function confluenceConnector(baseClient: ApplicationHttpClient): ApplicationConnector {
  return {
    provider: "confluence",
    async discoverScopes({ connection, onCredentialsRefreshed }) {
      const token = await openApplicationToken(
        "confluence",
        connection,
        baseClient,
        onCredentialsRefreshed,
        CONFLUENCE_TOKEN_REFRESH
      );
      const api = confluenceApi(baseClient, token.active.accessToken);
      const resources = await applicationJsonRequest<
        Array<{ id: string; name: string; url: string; scopes?: string[] }>
      >(
        baseClient,
        `https://${API_HOST}/oauth/token/accessible-resources`,
        token.active.accessToken,
        [API_HOST]
      );
      // A self-hoster may use one Atlassian app for Jira too; its sites are listed as well.
      const sites = resources.filter((site) => site.scopes?.includes("read:space:confluence"));
      const scopes: ApplicationScopeOption[] = [];
      for (const site of sites) {
        let cursor = "";
        for (let pages = 0; pages < MAX_DISCOVERY_PAGES && scopes.length < MAX_SCOPES; pages += 1) {
          const { status, body } = await api(site.id, "/spaces", {
            limit: "250",
            sort: "id",
            status: "current",
            ...(cursor ? { cursor } : {}),
          });
          if (!body) throw new Error(`Provider returned HTTP ${status}`);
          for (const space of applicationValueArray(body, "results")) {
            const spaceId = String(space.id ?? "");
            if (!spaceId || space.type === "personal") continue;
            const label = `${String(space.name ?? space.key)} (${String(space.key)})`;
            scopes.push({
              id: `space:${site.id}:${spaceId}`,
              label: sites.length > 1 ? `${site.name} / ${label}` : label,
              kind: "space",
              parentId: null,
              metadata: { cloudId: site.id, siteUrl: site.url, spaceId },
            });
          }
          cursor = nextCursor(body);
          if (!cursor) break;
        }
      }
      return { scopes: scopes.slice(0, MAX_SCOPES), refreshedCredentials: token.refreshed };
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
        "confluence",
        connection,
        observed.client,
        onCredentialsRefreshed,
        CONFLUENCE_TOKEN_REFRESH
      );
      const api = confluenceApi(observed.client, token.active.accessToken);
      const scopes = selectedApplicationScopes(applicationImport);
      const { checkpoint } = applicationImport;
      const now = syncStartedAt ?? new Date().toISOString();
      let scanStartedAt = String(checkpoint.scanStartedAt ?? now);
      let scopeIndex = Number(checkpoint.scopeIndex ?? 0);
      let kind: ContentKind = checkpoint.kind === "blogposts" ? "blogposts" : "pages";
      let cursor = String(checkpoint.cursor ?? "");

      const artifacts: ApplicationArtifact[] = [];
      const unchangedRemoteIds: string[] = [];
      const skipped: Array<{ remoteId: string | null; reason: string }> = [];
      const checkers = new Map<string, ReturnType<typeof restrictionChecker>>();

      const readItem = async (
        cloudId: string,
        siteUrl: string,
        item: Record<string, unknown>
      ) => {
        const type = kind === "pages" ? "page" : "blogpost";
        const id = String(item.id);
        const remoteId = `${type}:${cloudId}:${id}`;
        const skip = (reason: string) => void skipped.push({ remoteId, reason });
        if (item.status !== "current") return skip("not_published");
        const path = `/${kind}/${encodeURIComponent(id)}`;
        let restricted = checkers.get(cloudId);
        if (!restricted) checkers.set(cloudId, (restricted = restrictionChecker(api, cloudId)));
        // Checked for unchanged items too: restricting a page makes no new version.
        const hidden = await restricted(path, item);
        if (hidden) return skip(hidden);
        const listedVersion = (item.version as { number?: number } | undefined)?.number;
        if (
          listedVersion !== undefined &&
          knownArtifacts[remoteId]?.revision === String(listedVersion)
        ) {
          unchangedRemoteIds.push(remoteId);
          return;
        }
        let detail: Record<string, unknown> | null;
        try {
          detail = (await api(cloudId, path, { "body-format": "storage" })).body;
        } catch (error) {
          if (error instanceof ApplicationAccessDeniedError) return skip("access_denied");
          throw error;
        }
        if (!detail) return skip("not_found");
        if (detail.status !== "current") return skip("not_published");
        const body = detail.body as { storage?: { value?: string } } | undefined;
        const text = await storageText(body?.storage?.value ?? "");
        if (!text) return skip("empty_content");
        const version = detail.version as { number?: number; createdAt?: string } | undefined;
        const links = detail._links as { webui?: string } | undefined;
        artifacts.push({
          remoteId,
          title: String(detail.title || id),
          text,
          canonicalUrl:
            links?.webui && URL.canParse(siteUrl)
              ? optionalTrustedUrl(`${new URL(siteUrl).origin}/wiki${links.webui}`, [
                  new URL(siteUrl).hostname,
                ])
              : null,
          revision: version?.number === undefined ? null : String(version.number),
          updatedAt: version?.createdAt ?? null,
          metadata: { spaceId: String(detail.spaceId ?? ""), type },
        });
      };

      let pages = 0;
      while (
        scopeIndex < scopes.length &&
        pages < PROVIDER_PAGE_BUDGET &&
        observed.metrics().providerCalls < REQUEST_BUDGET
      ) {
        const { metadata } = scopes[scopeIndex]!;
        const cloudId = String(metadata.cloudId);
        const spacePath = `/spaces/${encodeURIComponent(String(metadata.spaceId))}`;
        pages += 1;
        if (kind === "pages" && !cursor) {
          const space = await api(cloudId, spacePath);
          if (space.status === 400) throw new Error("Provider returned HTTP 400");
          // Archived, trashed or gone: its items leave with the snapshot.
          if (space.body?.status !== "current") {
            scopeIndex += 1;
            continue;
          }
        }
        const { status, body } = await api(cloudId, `${spacePath}/${kind}`, {
          limit: String(ITEMS_PER_PAGE),
          sort: "id",
          status: "current",
          ...(cursor ? { cursor } : {}),
        });
        if (!body) {
          const scanAge = Date.parse(now) - Date.parse(scanStartedAt);
          if (status !== 400 || !cursor || scanAge < CURSOR_TRUST_MS) {
            throw new Error(`Provider returned HTTP ${status}`);
          }
          scanStartedAt = now;
          scopeIndex = 0;
          kind = "pages";
          cursor = "";
          continue;
        }
        for (const item of applicationValueArray(body, "results")) {
          await readItem(cloudId, String(metadata.siteUrl ?? ""), item);
        }
        cursor = nextCursor(body);
        if (cursor) continue;
        if (kind === "blogposts") scopeIndex += 1;
        kind = kind === "pages" ? "blogposts" : "pages";
      }

      const continuationRequired = scopeIndex < scopes.length;
      return {
        artifacts,
        unchangedRemoteIds,
        skipped,
        checkpoint: continuationRequired
          ? { scanStartedAt, scopeIndex, kind, cursor }
          : { syncedAt: new Date().toISOString() },
        continuationRequired,
        completeSnapshotStartedAt: continuationRequired ? undefined : scanStartedAt,
        refreshedCredentials: token.refreshed,
        metrics: observed.metrics(),
      };
    },
  };
}
