import type { ApplicationScopeOption } from "@agent-hub/core";
import type {
  ApplicationArtifact,
  ApplicationConnector,
  ApplicationConnectorResult,
} from "../application-connectors";
import { FILE_MAX_BYTES, extractApplicationFile, supportedApplicationFile } from "../application-files";
import {
  ApplicationAccessDeniedError,
  ApplicationArtifactSkipError,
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

type GraphItem = Record<string, unknown>;

const GRAPH_HOST = "graph.microsoft.com";
const GRAPH = `https://${GRAPH_HOST}/v1.0`;
const SHAREPOINT_HOSTS = ["sharepoint.com"];

const MAX_SCOPE_OPTIONS = 500;
const DISCOVERY_CONCURRENCY = 10;
/** Every item of a delta page is handled in its claim, so this bounds downloads too. */
const FILES_PER_PAGE = 25;
const SITE_PAGES_PER_PAGE = 100;
/** Bodies fetched before a claim stops asking for more list pages. */
const FETCH_BUDGET = 25;

const DELTA_FIELDS =
  "id,name,file,deleted,size,eTag,webUrl,lastModifiedDateTime,publication,malware";
const PAGE_FIELDS = "id,name,title,eTag,webUrl,lastModifiedDateTime,publishingState";

type Step =
  | { kind: "site"; siteId: string }
  | { kind: "pages"; siteId: string; next?: string; seen: string[] }
  | { kind: "drive"; driveId: string; next?: string };

interface Checkpoint {
  /** Delta links of the last finished run, by drive. Absent means: scan everything. */
  cursors?: Record<string, string>;
  /** Set while the run is a full scan. */
  scanStartedAt?: string;
  /** Work left in this run, and the delta links it has already reached. */
  queue?: Step[];
  done?: Record<string, string>;
  /** Some scope answered, so a refusal is about one scope, not the token. */
  answered?: boolean;
}

/** Graph no longer accepts a stored link, so changes since then are unknown. */
class CursorExpiredError extends Error {}

/** A selected site or library that is gone, locked, or no longer shared with the account. */
class ScopeLostError extends Error {
  constructor(readonly denied: boolean) {
    super("The provider no longer serves this site or library");
  }
}

function scopeClient(client: ApplicationHttpClient): ApplicationHttpClient {
  return async (url, options) => {
    const response = await client(url, options);
    if ([403, 404, 423].includes(response.status)) {
      throw new ScopeLostError(response.status === 403);
    }
    return response;
  };
}

/** Refusals that name one item or site (denied, gone, locked), not the token. */
function itemClient(client: ApplicationHttpClient): ApplicationHttpClient {
  return async (url, options) => {
    const response = await client(url, options);
    if (
      [403, 404, 423].includes(response.status) &&
      new URL(url).hostname === GRAPH_HOST
    ) {
      throw new ApplicationAccessDeniedError();
    }
    return response;
  };
}

/** A site ID is `host,siteCollection,web`; the commas are part of the path syntax. */
function sitePath(siteId: string): string {
  return `${GRAPH}/sites/${siteId.split(",").map(encodeURIComponent).join(",")}`;
}

/** Survives a tenant rename, which changes only the host. */
function siteKey(siteId: string): string {
  return siteId.split(",").slice(-2).join(":");
}

const scopeOf = (step: Step) =>
  step.kind === "drive" ? `drive:${step.driveId}` : `site:${siteKey(step.siteId)}`;

/** 48 bits of the page GUID: enough to tell one site's pages apart in a checkpoint. */
const pageMark = (pageId: string) => pageId.slice(0, 13);

function publicationState(facet: unknown): { published: boolean; version: string } {
  const { level, versionId } = (facet ?? {}) as { level?: string; versionId?: string };
  const version = versionId ?? "";
  // Versions are MAJOR.MINOR and only a major one is published. Graph omits
  // the facet where a library does not support publishing.
  return {
    published: (!level || level === "published") && !/\.0*[1-9]\d*$/.test(version),
    version,
  };
}

function itemRevision(item: GraphItem, version: string): string {
  return [version, item.eTag ?? item["@odata.etag"] ?? item.lastModifiedDateTime]
    .filter(Boolean)
    .join("|");
}

/**
 * Graph shows an editor's token the draft in progress, not the version readers
 * still see. The copy already imported is that version while the draft builds
 * on the same major number; an unpublished item falls back to a lower one.
 */
function holdsPublishedVersion(known: { revision: string | null } | undefined, version: string) {
  const major = /^[1-9]\d*(?=\.)/.exec(version)?.[0];
  return Boolean(major) && /^\d+(?=\.)/.exec(known?.revision ?? "")?.[0] === major;
}

async function sitePageText(page: GraphItem): Promise<string> {
  const layout = (page.canvasLayout ?? {}) as GraphItem;
  const webParts = [
    ...applicationValueArray(layout, "horizontalSections")
      .flatMap((section) => applicationValueArray(section, "columns"))
      .flatMap((column) => applicationValueArray(column, "webparts")),
    ...applicationValueArray(layout.verticalSection, "webparts"),
  ];
  const html = webParts.flatMap((part) => {
    const content = (part.data as GraphItem | undefined)?.serverProcessedContent;
    return [
      part.innerHtml,
      ...applicationValueArray(content, "htmlStrings").map((pair) => pair.value),
      ...applicationValueArray(content, "searchablePlainTexts").map((pair) => pair.value),
    ];
  });
  const blocks = await Promise.all(
    html
      .filter((value): value is string => typeof value === "string" && value.trim() !== "")
      // The wrapper makes a part without tags still decode its entities.
      .map((value) => normalizedApplicationText(`<div>${value}</div>`))
  );
  return blocks.filter(Boolean).join("\n\n");
}

export function sharePointConnector(baseClient: ApplicationHttpClient): ApplicationConnector {
  return {
    provider: "sharepoint",
    async discoverScopes({ connection, onCredentialsRefreshed }) {
      const token = await openApplicationToken(
        "sharepoint",
        connection,
        baseClient,
        onCredentialsRefreshed,
        MICROSOFT_TOKEN_REFRESH
      );
      const get = (client: ApplicationHttpClient, url: string) =>
        applicationJsonRequest<GraphItem>(client, url, token.active.accessToken, [GRAPH_HOST]);

      const siteOptions = async (site: GraphItem): Promise<ApplicationScopeOption[]> => {
        const siteId = String(site.id);
        const id = `site:${siteId.replaceAll(",", ":")}`;
        const label = String(site.displayName || site.name || site.webUrl || siteId);
        const options: ApplicationScopeOption[] = [
          { id, label, kind: "site", parentId: null, metadata: { siteId } },
        ];
        let next = `${sitePath(siteId)}/drives?$select=id,name`;
        try {
          while (next) {
            const page = await get(itemClient(baseClient), next);
            for (const drive of applicationValueArray(page, "value")) {
              options.push({
                id: `drive:${String(drive.id)}`,
                label: `${label} / ${String(drive.name ?? drive.id)}`,
                kind: "drive",
                parentId: id,
                metadata: { driveId: String(drive.id) },
              });
            }
            next = String(page["@odata.nextLink"] ?? "");
          }
        } catch (error) {
          // Search can still list a locked or restricted site.
          if (error instanceof ApplicationAccessDeniedError) return [];
          throw error;
        }
        return options;
      };

      const scopes: ApplicationScopeOption[] = [];
      const visited = new Set<string>();
      // Followed sites first: in a tenant with more sites than the picker
      // holds, following one is how an admin brings it into the list.
      const followed = `${GRAPH}/me/followedSites`;
      for (const start of [followed, `${GRAPH}/sites?search=*`]) {
        let next = start;
        while (next && scopes.length < MAX_SCOPE_OPTIONS) {
          const page =
            start === followed
              ? await get(itemClient(baseClient), next).catch((error: unknown): GraphItem => {
                  // An account without OneDrive for Business has no followed sites.
                  if (error instanceof ApplicationAccessDeniedError) return {};
                  throw error;
                })
              : await get(baseClient, next);
          const sites = applicationValueArray(page, "value").filter((site) => {
            const siteId = String(site.id ?? "");
            // OneDrive belongs to one person and has its own Connector.
            const personal =
              site.isPersonalSite === true || /^[^,]*-my\.sharepoint\.com,/i.test(siteId);
            if (!siteId || personal || visited.has(siteId.toLowerCase())) return false;
            visited.add(siteId.toLowerCase());
            return true;
          });
          for (
            let index = 0;
            index < sites.length && scopes.length < MAX_SCOPE_OPTIONS;
            index += DISCOVERY_CONCURRENCY
          ) {
            const batch = sites.slice(index, index + DISCOVERY_CONCURRENCY);
            scopes.push(...(await Promise.all(batch.map(siteOptions))).flat());
          }
          next = String(page["@odata.nextLink"] ?? "");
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
        "sharepoint",
        connection,
        observed.client,
        onCredentialsRefreshed,
        MICROSOFT_TOKEN_REFRESH
      );
      const authorization = `Bearer ${token.active.accessToken}`;
      const items = itemClient(observed.client);
      const checkpoint = applicationImport.checkpoint as Checkpoint;
      const now = syncStartedAt ?? new Date().toISOString();
      const cursors = checkpoint.cursors ?? {};
      const scanStartedAt =
        checkpoint.scanStartedAt ?? (checkpoint.cursors ? undefined : now);
      const done = { ...checkpoint.done };
      const queue: Step[] =
        checkpoint.queue ??
        selectedApplicationScopes(applicationImport).map((scope): Step =>
          scope.kind === "site"
            ? { kind: "site", siteId: String(scope.metadata.siteId) }
            : { kind: "drive", driveId: String(scope.metadata.driveId) }
        );

      // Keyed by item, so the last occurrence in the feed is the one that counts.
      const artifacts = new Map<string, ApplicationArtifact>();
      const unchanged = new Set<string>();
      const deleted = new Set<string>();
      const skipped = new Map<string, string>();
      const forget = (remoteId: string) => {
        for (const outcome of [artifacts, unchanged, deleted, skipped]) outcome.delete(remoteId);
      };
      let bodiesFetched = 0;
      let answered = checkpoint.answered ?? false;
      let denied = false;

      const get = (client: ApplicationHttpClient, url: string) =>
        applicationJsonRequest<GraphItem>(client, url, token.active.accessToken, [GRAPH_HOST]);

      /** A list request that may use a link from an earlier claim or run. */
      const listClient: ApplicationHttpClient = async (url, options) => {
        const response = await observed.client(url, options);
        // A full scan is the last resort, so only 410 may restart one: a 400
        // there is a real failure, and retrying it would loop.
        if (response.status === 410 || (response.status === 400 && !scanStartedAt)) {
          throw new CursorExpiredError();
        }
        return response;
      };

      /** Settles an item without reading its body, when that is possible. */
      const settle = (remoteId: string, item: GraphItem, facet: unknown): boolean => {
        const { published, version } = publicationState(facet);
        const known = knownArtifacts[remoteId];
        if (!published) {
          if (holdsPublishedVersion(known, version)) unchanged.add(remoteId);
          else skipped.set(remoteId, "not_published");
          return true;
        }
        if (known?.revision !== itemRevision(item, version)) return false;
        unchanged.add(remoteId);
        return true;
      };

      const importPage = async (siteId: string, listed: GraphItem) => {
        const pageId = String(listed.id);
        const remoteId = `page:${siteKey(siteId)}:${pageId}`;
        forget(remoteId);
        if (settle(remoteId, listed, listed.publishingState ?? { level: "unknown" })) return;
        bodiesFetched += 1;
        try {
          const page = await get(
            items,
            `${sitePath(siteId)}/pages/${encodeURIComponent(pageId)}/microsoft.graph.sitePage?$expand=canvasLayout`
          );
          // Read the state again: an edit may have begun since the listing.
          if (settle(remoteId, page, page.publishingState ?? { level: "unknown" })) return;
          const text = await sitePageText(page);
          if (!text) {
            skipped.set(remoteId, "empty_content");
            return;
          }
          artifacts.set(remoteId, {
            remoteId,
            title: String(page.title || page.name || pageId),
            text,
            canonicalUrl: optionalTrustedUrl(String(page.webUrl ?? ""), SHAREPOINT_HOSTS),
            revision: itemRevision(page, publicationState(page.publishingState).version),
            updatedAt: String(page.lastModifiedDateTime ?? "") || null,
            metadata: { siteId },
          });
        } catch (error) {
          if (!(error instanceof ApplicationAccessDeniedError)) throw error;
          skipped.set(remoteId, "access_denied");
        }
      };

      const importFile = async (driveId: string, item: GraphItem) => {
        const itemId = String(item.id);
        const remoteId = `file:${driveId}:${itemId}`;
        forget(remoteId);
        if (item.deleted) {
          deleted.add(remoteId);
          return;
        }
        if (!item.file) return;
        const name = String(item.name ?? "");
        const refusal = !supportedApplicationFile(name)
          ? "unsupported_file_type"
          : item.malware
            ? "malware_detected"
            : Number(item.size ?? 0) > FILE_MAX_BYTES
              ? "file_too_large"
              : null;
        if (refusal) {
          skipped.set(remoteId, refusal);
          return;
        }
        if (settle(remoteId, item, item.publication)) return;
        bodiesFetched += 1;
        try {
          const text = await extractApplicationFile(
            items,
            `${GRAPH}/drives/${encodeURIComponent(driveId)}/items/${encodeURIComponent(itemId)}/content`,
            name,
            { allowedHosts: [GRAPH_HOST], headers: { authorization }, redirectHosts: SHAREPOINT_HOSTS }
          );
          if (!text.trim()) {
            skipped.set(remoteId, "empty_content");
            return;
          }
          const mimeType = String((item.file as GraphItem).mimeType ?? "") || null;
          artifacts.set(remoteId, {
            remoteId,
            title: name,
            text,
            canonicalUrl: optionalTrustedUrl(String(item.webUrl ?? ""), SHAREPOINT_HOSTS),
            revision: itemRevision(item, publicationState(item.publication).version),
            updatedAt: String(item.lastModifiedDateTime ?? "") || null,
            mimeType,
            metadata: { driveId },
          });
        } catch (error) {
          if (error instanceof ApplicationAccessDeniedError) {
            skipped.set(remoteId, "access_denied");
          } else if (error instanceof ApplicationArtifactSkipError) {
            skipped.set(remoteId, "download_or_extraction_failed");
          } else {
            throw error;
          }
        }
      };

      /** Everything imported under a prefix that this run no longer finds. */
      const deleteKnown = (prefix: string, isGone: (itemId: string) => boolean = () => true) => {
        for (const remoteId of Object.keys(knownArtifacts)) {
          if (remoteId.startsWith(prefix) && isGone(remoteId.slice(prefix.length))) {
            forget(remoteId);
            deleted.add(remoteId);
          }
        }
      };

      /** Reads one list page of the step; returns what replaces the step in the queue. */
      const advance = async (step: Step): Promise<Step[]> => {
        if (step.kind === "site") {
          const drives: Step[] = [];
          let next = `${sitePath(step.siteId)}/drives?$select=id,name`;
          while (next) {
            const page = await get(scopeClient(observed.client), next);
            for (const drive of applicationValueArray(page, "value")) {
              drives.push({ kind: "drive", driveId: String(drive.id) });
            }
            next = String(page["@odata.nextLink"] ?? "");
          }
          return [{ kind: "pages", siteId: step.siteId, seen: [] }, ...drives];
        }
        if (step.kind === "pages") {
          const page = await get(
            step.next ? listClient : itemClient(listClient),
            step.next ??
              `${sitePath(step.siteId)}/pages/microsoft.graph.sitePage?$select=${PAGE_FIELDS}&$top=${SITE_PAGES_PER_PAGE}`
          ).catch((error: unknown): GraphItem => {
            // The site itself answered, so it only lacks a readable page library.
            if (!step.next && error instanceof ApplicationAccessDeniedError) return {};
            throw error;
          });
          const listed = applicationValueArray(page, "value");
          for (const item of listed) await importPage(step.siteId, item);
          const next = String(page["@odata.nextLink"] ?? "");
          // Pages have no delta feed. A full scan is reconciled by its snapshot
          // time; any other run compares the listing with what was imported.
          const seen = scanStartedAt
            ? []
            : [...step.seen, ...listed.map((item) => pageMark(String(item.id)))];
          if (next) return [{ ...step, next, seen }];
          if (!scanStartedAt) {
            const present = new Set(seen);
            deleteKnown(`page:${siteKey(step.siteId)}:`, (id) => !present.has(pageMark(id)));
          }
          return [];
        }
        // A library can be selected both by itself and through its site.
        if (done[step.driveId]) return [];
        const page = await get(
          scopeClient(listClient),
          step.next ??
            cursors[step.driveId] ??
            `${GRAPH}/drives/${encodeURIComponent(step.driveId)}/root/delta?$select=${DELTA_FIELDS}&$top=${FILES_PER_PAGE}`
        );
        const latest = new Map(
          applicationValueArray(page, "value").map((item) => [String(item.id), item])
        );
        for (const item of latest.values()) await importFile(step.driveId, item);
        const next = String(page["@odata.nextLink"] ?? "");
        if (next) return [{ ...step, next }];
        const deltaLink = String(page["@odata.deltaLink"] ?? "");
        if (!deltaLink) throw new Error("Graph returned a change page without a link");
        done[step.driveId] = deltaLink;
        return [];
      };

      const finish = (
        result: Pick<ApplicationConnectorResult, "checkpoint" | "continuationRequired"> &
          Partial<ApplicationConnectorResult>
      ): ApplicationConnectorResult => ({
        artifacts: [],
        ...result,
        refreshedCredentials: token.refreshed,
        metrics: observed.metrics(),
      });

      try {
        for (
          let listed = 0;
          queue.length > 0 && listed < PROVIDER_PAGE_BUDGET && bodiesFetched < FETCH_BUDGET;
          listed += 1
        ) {
          const step = queue[0]!;
          try {
            queue.splice(0, 1, ...(await advance(step)));
            answered = true;
          } catch (error) {
            if (!(error instanceof ScopeLostError)) throw error;
            // One lost scope must not stop the others: its content goes, as it
            // did at the source. A delta run removes a lost library below.
            denied ||= error.denied;
            queue.shift();
            skipped.set(scopeOf(step), "scope_not_accessible");
            if (step.kind === "site") deleteKnown(`page:${siteKey(step.siteId)}:`);
          }
        }
        // Nothing answered at all: that is the grant, and it deletes nothing.
        if (denied && !answered) throw new ApplicationAccessDeniedError();
      } catch (error) {
        if (!(error instanceof CursorExpiredError)) throw error;
        // Deletions made while the cursor was invalid are never replayed, so
        // the whole Import is read again as a snapshot. This claim's findings
        // are dropped: the scan reports every one of them.
        const restart: Checkpoint = { scanStartedAt: now };
        return finish({ checkpoint: { ...restart }, continuationRequired: true });
      }

      const continuationRequired = queue.length > 0;
      if (!continuationRequired && !scanStartedAt) {
        for (const driveId of Object.keys(cursors)) {
          if (!done[driveId]) deleteKnown(`file:${driveId}:`);
        }
      }
      const next: Checkpoint = continuationRequired
        ? { cursors: checkpoint.cursors, scanStartedAt, queue, done, answered }
        : { cursors: done };
      return finish({
        artifacts: [...artifacts.values()],
        unchangedRemoteIds: [...unchanged],
        deletedRemoteIds: [...deleted],
        skipped: [...skipped].map(([remoteId, reason]) => ({ remoteId, reason })),
        checkpoint: { ...next },
        continuationRequired,
        completeSnapshotStartedAt: continuationRequired ? undefined : scanStartedAt,
      });
    },
  };
}
