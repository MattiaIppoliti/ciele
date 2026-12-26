import type { ApplicationScopeOption } from "@agent-hub/core";
import type { ApplicationArtifact, ApplicationConnector } from "../application-connectors";
import {
  applicationCredentials,
  applicationJsonRequest,
  applicationValueArray,
  type ApplicationHttpClient,
  type ApplicationTokenRefresh,
  observeHttpClient,
  openApplicationToken,
  optionalTrustedUrl,
  PROVIDER_PAGE_BUDGET,
  selectedApplicationScopes,
} from "../application-provider-http";

const API = "https://api.notion.com/v1";
const API_HOSTS = ["api.notion.com"];
const PAGE_HOSTS = ["notion.com", "notion.so"];
const NOTION_VERSION = "2026-12-01";
const TOKEN_REFRESH: ApplicationTokenRefresh = {
  tokenUrl: `${API}/oauth/token`,
  allowedHosts: API_HOSTS,
  format: "json",
  clientAuth: "basic",
};

/** Below the 180 requests a minute Notion allows a connection on its smaller plans. */
const CLAIM_REQUESTS = 100;
const SEARCH_PAGES = 20;
const MAX_OPTIONS = 500;
const MAX_BLOCK_HOPS = 20;
/** Pages inside a column or toggle whose real parent discovery looks up. */
const MAX_BLOCK_LOOKUPS = 20;
/** Unloaded subtrees fetched for one oversized page. */
const MAX_SUBTREES = 20;
/** Bounds the checkpoint, which holds one frame per open level. */
const MAX_DEPTH = 100;
/**
 * Marks the revision of a page with content below it. An unchanged leaf needs
 * no request; an unchanged parent is read again, only to walk its children.
 */
const PARENT_MARK = "+children";

type Item = Record<string, unknown>;

type Node =
  | { kind: "page"; id: string; row?: Item }
  | { kind: "database" | "folder"; id: string }
  | { kind: "source"; id: string; databaseId: string };

/** One open level of the depth-first walk, as the checkpoint stores it. */
interface Frame {
  kind: "root" | Node["kind"];
  id: string;
  /** The last child handled at this level. */
  after?: string;
  /** Data source paging: the list page being read. */
  cursor?: string;
  /** Data source paging: only rows created from here on. */
  since?: string;
  /** Data source paging: `created_time` of the last row listed before this page. */
  last?: string;
  /** Data source paging: this query was cut at Notion's 10,000 results. */
  capped?: boolean;
}

interface Listing {
  nodes: Node[];
  cursor?: string;
  last?: string;
  capped?: boolean;
}

/** Notion refuses this one object: it is not shared with the connection, or gone. */
class NotionObjectError extends Error {
  constructor(readonly status: number) {
    super(`Notion refused the object (HTTP ${status})`);
  }
}

function versioned(client: ApplicationHttpClient): ApplicationHttpClient {
  return (url, options) =>
    client(url, {
      ...options,
      headers: { ...options.headers, "notion-version": NOTION_VERSION },
    });
}

type NotionApi = (path: string, body?: Item) => Promise<Item>;

function notionApi(client: ApplicationHttpClient, accessToken: string): NotionApi {
  const checked: ApplicationHttpClient = async (url, options) => {
    const response = await client(url, options);
    if (response.status === 404 || response.status === 400) {
      throw new NotionObjectError(response.status);
    }
    return response;
  };
  return (path, body) =>
    applicationJsonRequest<Item>(
      checked,
      `${API}/${path}`,
      accessToken,
      API_HOSTS,
      body ? { "content-type": "application/json" } : {},
      body ? { method: "POST", body: JSON.stringify(body) } : {}
    );
}

/** `fallback` when Notion answers that the object is not there for this connection. */
async function orIfMissing<T>(request: Promise<T>, fallback: T): Promise<T> {
  try {
    return await request;
  } catch (error) {
    if (error instanceof NotionObjectError && error.status === 404) return fallback;
    throw error;
  }
}

function plainText(value: unknown): string {
  return Array.isArray(value)
    ? value.map((part: Item) => String(part.plain_text ?? "")).join("").trim()
    : "";
}

function pageTitle(page: Item): string {
  const title = Object.values((page.properties ?? {}) as Record<string, Item>).find(
    (property) => property.type === "title"
  );
  return plainText(title?.title) || "Untitled";
}

const isLive = (item: Item) => item.in_trash !== true && item.is_archived !== true;

/** The page or data source holding an object, looking through columns and toggles. */
async function ownerId(api: NotionApi, parent: unknown): Promise<string | null> {
  let current = (parent ?? {}) as Item;
  for (let hop = 0; hop < MAX_BLOCK_HOPS; hop += 1) {
    if (current.type !== "block_id") {
      return String(current[String(current.type)] ?? "") || null;
    }
    const block = await orIfMissing(api(`blocks/${String(current.block_id)}`), null);
    current = (block?.parent ?? {}) as Item;
  }
  return null;
}

async function searchAll(api: NotionApi, value: "page" | "data_source"): Promise<Item[]> {
  const found = new Map<string, Item>();
  let cursor: unknown;
  for (let page = 0; page < SEARCH_PAGES; page += 1) {
    const response = await api("search", {
      filter: { property: "object", value },
      page_size: 100,
      ...(cursor ? { start_cursor: cursor } : {}),
    });
    for (const item of applicationValueArray(response, "results")) {
      if (isLive(item)) found.set(String(item.id), item);
    }
    cursor = response.next_cursor;
    if (!cursor) break;
  }
  return [...found.values()];
}

async function discover(api: NotionApi): Promise<ApplicationScopeOption[]> {
  const sources = await searchAll(api, "data_source");
  const pages = await searchAll(api, "page");
  const titles = new Map(pages.map((page) => [String(page.id), pageTitle(page)]));
  const sourceIds = new Set(sources.map((source) => String(source.id)));

  const options: ApplicationScopeOption[] = [];
  let blockLookups = 0;
  for (const page of pages) {
    const parent = (page.parent ?? {}) as Item;
    // Instructions of a Notion agent, not something people wrote to be read.
    if (parent.type === "agent_id") continue;
    const nestedInBlock = parent.type === "block_id";
    if (nestedInBlock) blockLookups += 1;
    const owner =
      nestedInBlock && blockLookups > MAX_BLOCK_LOOKUPS ? null : await ownerId(api, parent);
    if (owner && (titles.has(owner) || sourceIds.has(owner))) continue;
    const id = String(page.id);
    options.push({
      id: `page:${id}`,
      label: pageTitle(page),
      kind: "page",
      parentId: null,
      metadata: { notionId: id },
    });
  }

  const databases = new Map<string, { names: string[]; parent: string | undefined }>();
  for (const source of sources) {
    const id = String((source.parent as Item | undefined)?.database_id ?? "");
    if (!id) continue;
    const container = (source.database_parent ?? {}) as Item;
    const database = databases.get(id) ?? {
      names: [],
      parent: titles.get(String(container.page_id ?? "")),
    };
    database.names.push(plainText(source.title) || "Untitled");
    databases.set(id, database);
  }
  for (const [id, { names, parent }] of databases) {
    const name = names.join(", ");
    options.push({
      id: `database:${id}`,
      label: parent ? `${parent} / ${name}` : name,
      kind: "database",
      parentId: null,
      metadata: { notionId: id },
    });
  }
  return options.slice(0, MAX_OPTIONS);
}

const CODE = /^[ \t]*(`{3,})[^\n]*\n[\s\S]*?^[ \t]*\1`*[ \t]*$|`[^`\n]+`/gm;

/** Applies `edit` to the Markdown around code, where a tag is only text. */
function outsideCode(markdown: string, edit: (text: string) => string): string {
  let result = "";
  let position = 0;
  for (const match of markdown.matchAll(CODE)) {
    result += edit(markdown.slice(position, match.index)) + match[0];
    position = match.index + match[0].length;
  }
  return result + edit(markdown.slice(position));
}

function attribute(tag: string, name: string): string {
  return new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1] ?? "";
}

/** The dashed UUID that ends a Notion URL's path. */
function idFromUrl(raw: string): string | null {
  const path = raw.split(/[?#]/)[0]!.replaceAll("-", "").toLowerCase();
  const parts = /([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12})$/.exec(path);
  return parts ? parts.slice(1).join("-") : null;
}

function childNodes(markdown: string): Node[] {
  const nodes = new Map<string, Node>();
  outsideCode(markdown, (text) => {
    for (const [tag, kind] of text.matchAll(/(?<!\\)<(page|database|folder)\s[^>]*>/g)) {
      const id = idFromUrl(attribute(tag, "url"));
      if (id) nodes.set(id, { kind: kind as "page" | "database" | "folder", id });
    }
    return text;
  });
  return [...nodes.values()];
}

/** Notion-flavored Markdown without its tags and its short-lived signed file URLs. */
function readableMarkdown(markdown: string): string {
  return outsideCode(markdown, (text) =>
    text
      .replace(/<meeting-notes-section-transcript[\s\S]*?<\/meeting-notes-section-transcript>/g, "")
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/<date\s[^>]*>/g, (tag) =>
        ["start", "end"]
          .map((side) => `${attribute(tag, side)} ${attribute(tag, `${side}-time`)}`.trim())
          .filter(Boolean)
          .join(" to ")
      )
      .replace(/<bookmark source="([^"]*)"\s*\/>/g, "$1")
      .replace(/<br\s*\/?>/g, "\n")
      .replace(/<\/t[dh]>/g, " | ")
      .replace(/(?<!\\)<\/?[a-z][a-z0-9_-]*(?:\s+[\w-]+="[^"]*")*\s*\/?>/g, "")
      .replace(/\\([<>])/g, "$1")
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      .replaceAll("&amp;", "&")
  )
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Properties that say nothing in words, or repeat what the item already carries. */
const SILENT_PROPERTIES = new Set([
  "title",
  "relation",
  "files",
  "button",
  "verification",
  "created_time",
  "created_by",
  "last_edited_time",
  "last_edited_by",
]);

function valueText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value !== "object") return String(value).trim();
  if (Array.isArray(value)) {
    return value.some((part: Item | null) => part?.plain_text !== undefined)
      ? plainText(value)
      : value.map(valueText).filter(Boolean).join(", ");
  }
  const item = value as Item;
  if (typeof item.name === "string") return item.name;
  if (item.start) return [item.start, item.end].filter(Boolean).join(" to ");
  if (typeof item.type === "string") return valueText(item[item.type]);
  if (typeof item.number === "number") {
    return item.prefix ? `${String(item.prefix)}-${item.number}` : String(item.number);
  }
  return "";
}

function propertyLines(page: Item): string {
  return Object.entries((page.properties ?? {}) as Record<string, Item>)
    .flatMap(([name, property]) => {
      if (SILENT_PROPERTIES.has(String(property.type))) return [];
      const text = valueText(property[String(property.type)]);
      return text ? [`${name}: ${text}`] : [];
    })
    .join("\n");
}

/** A page's Markdown, with the subtrees Notion left out of an oversized page. */
async function pageMarkdown(api: NotionApi, id: string) {
  const load = (blockId: string) => api(`pages/${blockId}/markdown?markdown_version=v2`);
  const first = await load(id);
  const parts = [String(first.markdown ?? "")];
  const pending = new Set((first.unknown_block_ids ?? []) as string[]);
  let loaded = 0;
  // A Set iterates what is added while it runs, each id once.
  for (const blockId of pending) {
    if (loaded >= MAX_SUBTREES) break;
    loaded += 1;
    const subtree = await orIfMissing(load(blockId), null);
    if (!subtree) continue;
    parts.push(String(subtree.markdown ?? ""));
    for (const next of (subtree.unknown_block_ids ?? []) as string[]) pending.add(next);
  }
  const markdown = parts.join("\n\n");
  return { markdown, children: childNodes(markdown), truncated: first.truncated === true };
}

export function notionConnector(baseClient: ApplicationHttpClient): ApplicationConnector {
  return {
    provider: "notion",
    async discoverScopes({ connection, onCredentialsRefreshed }) {
      const client = versioned(baseClient);
      const token = await openApplicationToken(
        "notion", connection, client, onCredentialsRefreshed, TOKEN_REFRESH
      );
      return {
        scopes: await discover(notionApi(client, token.active.accessToken)),
        refreshedCredentials: token.refreshed,
      };
    },
    async synchronize({ connection, applicationImport, syncStartedAt, knownArtifacts, onCredentialsRefreshed, onProgress }) {
      const observed = observeHttpClient(versioned(baseClient), onProgress);
      const token = await openApplicationToken(
        "notion", connection, observed.client, onCredentialsRefreshed, TOKEN_REFRESH
      );
      const api = notionApi(observed.client, token.active.accessToken);
      const checkpoint = applicationImport.checkpoint;
      const scanStartedAt = String(
        checkpoint.scanStartedAt ?? syncStartedAt ?? new Date().toISOString()
      );
      const stack = (checkpoint.stack as Frame[] | undefined)?.map((frame) => ({ ...frame })) ?? [
        { kind: "root", id: "" } satisfies Frame,
      ];
      const roots = selectedApplicationScopes(applicationImport).map((scope): Node => ({
        kind: scope.kind === "database" ? "database" : "page",
        id: String(scope.metadata.notionId),
      }));
      const rootIds = new Set(roots.map((root) => root.id));

      const artifacts: ApplicationArtifact[] = [];
      const unchangedRemoteIds: string[] = [];
      const skipped: Array<{ remoteId: string | null; reason: string }> = [];
      const failed: Array<{ remoteId: string | null; reason: string }> = [];
      const listings = new Map<Frame, Listing>();
      // Content below a page Notion rejected was not seen, which is not the
      // same as gone: such a run must not end as a complete snapshot.
      let incomplete = checkpoint.incomplete === true;
      let listPages = 0;

      const open = (node: Node, listing?: Listing) => {
        if (stack.length >= MAX_DEPTH) {
          skipped.push({ remoteId: null, reason: "nested_too_deep" });
          return;
        }
        const frame: Frame = { kind: node.kind, id: node.id };
        stack.push(frame);
        if (listing) listings.set(frame, listing);
      };

      /** Starts a new query at the last row read, for a cursor that cannot go on. */
      const reopen = (frame: Frame, last: string | undefined) => {
        frame.since = last ?? frame.since;
        delete frame.cursor;
        delete frame.after;
        delete frame.capped;
      };

      const listRows = async (frame: Frame): Promise<Listing> => {
        listPages += 1;
        const query = () =>
          api(`data_sources/${frame.id}/query`, {
            page_size: 100,
            sorts: [{ timestamp: "created_time", direction: "ascending" }],
            ...(frame.since
              ? { filter: { timestamp: "created_time", created_time: { on_or_after: frame.since } } }
              : {}),
            ...(frame.cursor ? { start_cursor: frame.cursor } : {}),
          });
        let response: Item;
        try {
          response = await query();
        } catch (error) {
          if (!(error instanceof NotionObjectError)) throw error;
          if (error.status === 404) return { nodes: [] };
          if (!frame.cursor) throw error;
          reopen(frame, frame.last);
          response = await query();
        }
        const rows = applicationValueArray(response, "results");
        return {
          nodes: rows.filter(isLive).map((row): Node => {
            const id = String(row.id);
            return row.object === "data_source"
              ? {
                  kind: "source",
                  id,
                  databaseId: String((row.parent as Item | undefined)?.database_id ?? ""),
                }
              : { kind: "page", id, row };
          }),
          cursor: response.next_cursor ? String(response.next_cursor) : undefined,
          last: rows.length ? String(rows.at(-1)!.created_time ?? "") || frame.last : frame.last,
          capped:
            frame.capped ||
            (response.request_status as Item | undefined)?.type === "incomplete",
        };
      };

      const listDatabase = (database: Item): Listing => ({
        nodes: applicationValueArray(database, "data_sources").map((source) => ({
          kind: "source",
          id: String(source.id),
          databaseId: String(database.id),
        })),
      });

      const list = async (frame: Frame): Promise<Listing> => {
        if (frame.kind === "root") return { nodes: roots };
        if (frame.kind === "source") return listRows(frame);
        if (frame.kind === "database") {
          const database = await orIfMissing(api(`databases/${frame.id}`), null);
          return database ? listDatabase(database) : { nodes: [] };
        }
        const content = await orIfMissing(pageMarkdown(api, frame.id), null);
        return { nodes: content?.children ?? [] };
      };

      /**
       * A link to a database elsewhere, or a synced copy of a block, reads like
       * a child in Markdown. Only the object's own parent tells them apart, and
       * following one would import content nobody selected, or loop.
       */
      const belongsTo = async (frame: Frame, item: Item) =>
        frame.kind !== "page" || (await ownerId(api, item.parent)) === frame.id;

      const visitDatabase = async (frame: Frame, id: string) => {
        let database: Item;
        try {
          database = await api(`databases/${id}`);
        } catch (error) {
          // Notion does not serve linked databases; their source is elsewhere.
          if (!(error instanceof NotionObjectError)) throw error;
          if (frame.kind === "root") skipped.push({ remoteId: id, reason: "database_not_accessible" });
          return;
        }
        if (!isLive(database) || !(await belongsTo(frame, database))) return;
        open({ kind: "database", id }, listDatabase(database));
      };

      const visitPage = async (frame: Frame, node: Extract<Node, { kind: "page" }>) => {
        const remoteId = node.id;
        const summary = node.row ?? (await orIfMissing(api(`pages/${remoteId}`), null));
        if (!summary) {
          skipped.push({ remoteId, reason: "page_not_accessible" });
          return;
        }
        if (!(await belongsTo(frame, summary))) return;
        if (!isLive(summary)) {
          skipped.push({ remoteId, reason: "page_in_trash_or_archived" });
          return;
        }
        const editedAt = String(summary.last_edited_time ?? "");
        const known = knownArtifacts[remoteId]?.revision;
        if (known === editedAt) {
          unchangedRemoteIds.push(remoteId);
          return;
        }
        // Edit times are rounded down to the minute, so a page edited just now
        // can change again under the same time: leave it to the next run.
        const settled = Date.parse(editedAt) + 120_000 < Date.now();
        const content = await orIfMissing(pageMarkdown(api, remoteId), null);
        if (!content) {
          skipped.push({ remoteId, reason: "page_not_accessible" });
          return;
        }
        if (content.children.length) open(node, { nodes: content.children });
        if (known === editedAt + PARENT_MARK) {
          unchangedRemoteIds.push(remoteId);
          return;
        }
        // A row in a query carries only its title; the page has every property.
        const page = node.row
          ? await orIfMissing(api(`pages/${remoteId}`), summary)
          : summary;
        const text = [propertyLines(page), readableMarkdown(content.markdown)]
          .filter(Boolean)
          .join("\n\n");
        if (!text) {
          skipped.push({ remoteId, reason: "empty_page" });
          return;
        }
        const isParent = content.children.length > 0 || content.truncated;
        artifacts.push({
          remoteId,
          title: pageTitle(page),
          text,
          canonicalUrl: optionalTrustedUrl(String(page.url ?? ""), PAGE_HOSTS),
          revision: settled ? editedAt + (isParent ? PARENT_MARK : "") : null,
          updatedAt: editedAt || null,
          mimeType: "text/markdown",
          metadata: {},
        });
      };

      const visit = async (frame: Frame, node: Node) => {
        // A selected item inside another selected one is read once, from its own root.
        const selectable = node.kind === "source" ? node.databaseId : node.id;
        if (frame.kind !== "root" && frame.kind !== "database" && rootIds.has(selectable)) return;
        if (stack.some((ancestor) => ancestor.kind === node.kind && ancestor.id === node.id)) return;
        if (node.kind === "page") {
          try {
            await visitPage(frame, node);
          } catch (error) {
            if (!(error instanceof NotionObjectError)) throw error;
            // One page Notion cannot render must neither stop the walk nor lose
            // the copy already imported.
            incomplete = true;
            failed.push({ remoteId: node.id, reason: "page_rejected_by_provider" });
            if (knownArtifacts[node.id]) unchangedRemoteIds.push(node.id);
          }
        } else if (node.kind === "database") await visitDatabase(frame, node.id);
        else open(node);
      };

      while (stack.length && observed.metrics().providerCalls < CLAIM_REQUESTS) {
        const frame = stack.at(-1)!;
        let listing = listings.get(frame);
        if (!listing) {
          if (frame.kind === "source" && listPages >= PROVIDER_PAGE_BUDGET) break;
          listing = await list(frame);
          listings.set(frame, listing);
        }
        // A last child that has moved away since the previous claim gives -1,
        // which reads the level again rather than losing part of it.
        const node = listing.nodes[
          frame.after ? listing.nodes.findIndex((child) => child.id === frame.after) + 1 : 0
        ];
        if (node) {
          await visit(frame, node);
          frame.after = node.id;
          continue;
        }
        listings.delete(frame);
        if (listing.cursor) {
          frame.cursor = listing.cursor;
          frame.last = listing.last;
          frame.capped = listing.capped;
          delete frame.after;
        } else if (listing.capped) {
          if (!listing.last || listing.last === frame.since) {
            throw new Error("A Notion data source has over 10,000 rows created in the same minute");
          }
          reopen(frame, listing.last);
        } else {
          stack.pop();
        }
      }

      const continuationRequired = stack.length > 0;
      return {
        artifacts,
        unchangedRemoteIds,
        skipped,
        failed,
        checkpoint: continuationRequired
          ? { stack, scanStartedAt, incomplete }
          : { syncedAt: new Date().toISOString() },
        continuationRequired,
        completeSnapshotStartedAt: continuationRequired || incomplete ? undefined : scanStartedAt,
        refreshedCredentials: token.refreshed,
        metrics: observed.metrics(),
      };
    },
    async revoke({ connection }) {
      const { accessToken, clientId, clientSecret } = applicationCredentials(connection);
      const response = await versioned(baseClient)(`${API}/oauth/revoke`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
        },
        body: JSON.stringify({ token: accessToken }),
      });
      if (!response.ok && response.status !== 400 && response.status !== 404) {
        throw new Error(`Provider revocation returned HTTP ${response.status}`);
      }
    },
  };
}
