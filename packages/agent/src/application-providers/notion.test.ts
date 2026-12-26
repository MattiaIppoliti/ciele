import type { SelectedApplicationScope } from "@agent-hub/core";
import { describe, expect, it } from "vitest";
import type { ApplicationConnectorResult } from "../application-connectors";
import { ApplicationRateLimitError } from "../application-provider-http";
import { notionConnector } from "./notion";
import { fakeConnection, fakeHttpClient, fakeImport, fakeResponse, type FakeRequest } from "./testing";

type Json = Record<string, unknown>;

const EDITED = "2026-03-08T18:25:00.000Z";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const urlOf = (id: string, slug = "Page") =>
  `https://app.notion.com/p/${slug}-${id.replaceAll("-", "")}`;
const richText = (text: string) => [
  { type: "text", text: { content: text, link: null }, plain_text: text, href: null },
];
const inPage = (id: string) => ({ type: "page_id", page_id: id });
const inWorkspace = { type: "workspace", workspace: true };
const inSource = (id: string, databaseId: string) => ({
  type: "data_source_id",
  data_source_id: id,
  database_id: databaseId,
});

function page(id: string, title: string, parent: Json, extra: Json = {}): Json {
  return {
    object: "page",
    id,
    created_time: "2022-10-24T22:54:00.000Z",
    last_edited_time: EDITED,
    parent,
    in_trash: false,
    is_archived: false,
    properties: { title: { id: "title", type: "title", title: richText(title) } },
    url: urlOf(id),
    ...extra,
  };
}

function dataSource(id: string, title: string, databaseId: string, databaseParent: Json, extra: Json = {}): Json {
  return {
    object: "data_source",
    id,
    title: richText(title),
    parent: { type: "database_id", database_id: databaseId },
    database_parent: databaseParent,
    in_trash: false,
    ...extra,
  };
}

const pageTag = (id: string) => `<page url="${urlOf(id)}">Child</page>`;
const databaseTag = (id: string) =>
  `<database url="${urlOf(id, "Db")}?v=1" data-source-url="collection://x" inline="true">Db</database>`;

/** A small Notion workspace behind the API's own paths. */
class Workspace {
  pages = new Map<string, Json>();
  markdown = new Map<string, string | Json>();
  databases = new Map<string, Json>();
  blocks = new Map<string, Json>();
  rows = new Map<string, Json[]>();
  /** Rows one query may return before it is cut, as Notion does at 10,000. */
  queryLimit = Infinity;
  expiredCursors = false;

  addPage(id: string, title: string, parent: Json, markdown: string | Json = "Body", extra: Json = {}) {
    this.pages.set(id, page(id, title, parent, extra));
    this.markdown.set(id, markdown);
  }

  addDatabase(id: string, sourceId: string, parent: Json, rows: Json[]) {
    this.databases.set(id, {
      object: "database", id, parent, in_trash: false, title: richText("Db"),
      data_sources: [{ id: sourceId, name: "Db" }],
    });
    this.rows.set(sourceId, rows);
    for (const row of rows) {
      this.pages.set(String(row.id), row);
      if (!this.markdown.has(String(row.id))) this.markdown.set(String(row.id), "Row body");
    }
  }

  handle = (request: FakeRequest) => {
    const [, , kind, id = "", action] = request.url.pathname.split("/");
    const missing = fakeResponse({ object: "error", status: 404, code: "object_not_found" }, 404);
    const invalid = fakeResponse({ object: "error", status: 400, code: "validation_error" }, 400);
    if (kind === "pages" && action === "markdown") {
      const markdown = this.markdown.get(id);
      if (markdown === undefined) return missing;
      return fakeResponse({
        object: "page_markdown", id, truncated: false, unknown_block_ids: [],
        ...(typeof markdown === "string" ? { markdown } : markdown),
      });
    }
    if (kind === "data_sources") {
      const body = JSON.parse(request.body) as Json;
      if (body.start_cursor && this.expiredCursors) return invalid;
      const since = ((body.filter as Json | undefined)?.created_time as Json | undefined)?.on_or_after;
      const all = this.rows.get(id);
      if (!all) return missing;
      const matching = all.filter((row) => !since || String(row.created_time) >= String(since));
      const window = matching.slice(0, this.queryLimit);
      const start = Number(body.start_cursor ?? 0);
      const end = start + Number(body.page_size);
      const more = end < window.length;
      return fakeResponse({
        object: "list",
        results: window.slice(start, end).map((row) => ({
          ...row,
          // Without filter_properties a query returns only the title.
          properties: Object.fromEntries(
            Object.entries((row.properties ?? {}) as Record<string, Json>).filter(
              ([, value]) => value.type === "title"
            )
          ),
        })),
        has_more: more,
        next_cursor: more ? String(end) : null,
        ...(window.length < matching.length
          ? { request_status: { type: "incomplete", incomplete_reason: "query_result_limit_reached" } }
          : {}),
      });
    }
    const found = { pages: this.pages, databases: this.databases, blocks: this.blocks }[kind!]?.get(id);
    return found ? fakeResponse(found) : missing;
  };
}

const scope = (kind: "page" | "database", id: string): SelectedApplicationScope => ({
  id: `${kind}:${id}`, label: kind, kind, metadata: { notionId: id },
});

type Known = Record<string, { revision: string | null; contentHash: string }>;

/** Runs claims to completion, passing each checkpoint through JSON as the Db does. */
async function syncAll(workspace: Workspace, scopes: SelectedApplicationScope[], known: Known = {}) {
  const { client, requests } = fakeHttpClient(workspace.handle);
  const claims: ApplicationConnectorResult[] = [];
  let checkpoint: Json = {};
  do {
    const result = await notionConnector(client).synchronize({
      connection: fakeConnection("notion"),
      applicationImport: fakeImport(scopes, checkpoint),
      syncStartedAt: `2026-05-01T00:0${Math.min(claims.length, 9)}:00.000Z`,
      knownArtifacts: known,
    });
    claims.push(result);
    checkpoint = JSON.parse(JSON.stringify(result.checkpoint)) as Json;
    if (claims.length > 50) throw new Error("The sync does not end");
  } while (claims.at(-1)!.continuationRequired);
  return {
    requests,
    claims,
    last: claims.at(-1)!,
    artifacts: claims.flatMap((claim) => claim.artifacts),
    unchanged: claims.flatMap((claim) => claim.unchangedRemoteIds ?? []),
    skipped: claims.flatMap((claim) => claim.skipped ?? []),
    failed: claims.flatMap((claim) => claim.failed ?? []),
  };
}

const knownFrom = (artifacts: Array<{ remoteId: string; revision: string | null }>): Known =>
  Object.fromEntries(artifacts.map((a) => [a.remoteId, { revision: a.revision, contentHash: "h" }]));

const row = (id: string, title: string, sourceId: string, databaseId: string, extra: Json = {}) =>
  page(id, title, inSource(sourceId, databaseId), extra);

describe("notionConnector discovery", () => {
  it("offers top-level pages and every database, across search pages", async () => {
    const [top, child, wrapped, shared, db, source, rowId, block, trashed, agent] =
      Array.from({ length: 10 }, (_, i) => uuid(i + 1)) as [string, string, string, string, string, string, string, string, string, string];
    const results: Record<string, Json[]> = {
      data_source: [
        dataSource(source, "Tasks", db, inPage(top)),
        dataSource(uuid(20), "Bugs", db, inPage(top)),
        dataSource(uuid(21), "Old", uuid(22), inWorkspace, { in_trash: true }),
      ],
      page: [
        page(child, "Child", inPage(top)),
        page(wrapped, "In a toggle", { type: "block_id", block_id: block }),
        page(top, "Handbook", inWorkspace),
        page(shared, "Shared alone", inPage(uuid(99))),
        page(rowId, "Row", inSource(source, db)),
        page(trashed, "Trashed", inWorkspace, { in_trash: true }),
        page(agent, "Agent", { type: "agent_id", agent_id: uuid(50) }),
      ],
    };
    const { client, requests } = fakeHttpClient((request) => {
      if (request.url.pathname === `/v1/blocks/${block}`) {
        return fakeResponse({ object: "block", id: block, parent: inPage(top) });
      }
      const body = JSON.parse(request.body) as { filter: { value: string }; start_cursor?: string };
      const all = results[body.filter.value]!;
      const start = Number(body.start_cursor ?? 0);
      const more = start + 2 < all.length;
      return fakeResponse({
        object: "list", results: all.slice(start, start + 2),
        has_more: more, next_cursor: more ? String(start + 2) : null,
      });
    });

    const { scopes } = await notionConnector(client).discoverScopes({ connection: fakeConnection("notion") });

    expect(scopes.map(({ id, label, kind }) => ({ id, label, kind }))).toEqual([
      { id: `page:${top}`, label: "Handbook", kind: "page" },
      { id: `page:${shared}`, label: "Shared alone", kind: "page" },
      { id: `database:${db}`, label: "Handbook / Tasks, Bugs", kind: "database" },
    ]);
    expect(scopes[0]!.metadata).toEqual({ notionId: top });
    expect(requests.every((r) => r.headers["notion-version"] === "2026-12-01")).toBe(true);
    expect(requests.every((r) => r.url.hostname === "api.notion.com")).toBe(true);
  });
});

describe("notionConnector synchronization", () => {
  it("imports a page with its nested pages and databases, properties included", async () => {
    const [root, child, db, source, rowId, column] =
      Array.from({ length: 6 }, (_, i) => uuid(i + 1)) as [string, string, string, string, string, string];
    const workspace = new Workspace();
    workspace.addPage(root, "Handbook", inWorkspace, `# Welcome\n\n${pageTag(child)}\n\n${databaseTag(db)}`);
    workspace.addPage(child, "Leave", inPage(root), "Ask HR.");
    workspace.blocks.set(column, { object: "block", id: column, parent: inPage(root) });
    workspace.addDatabase(db, source, { type: "block_id", block_id: column }, [
      row(rowId, "Bug bash", source, db, {
        properties: {
          "Due date": { id: "a", type: "date", date: { start: "2023-02-23", end: null, time_zone: null } },
          Status: { id: "b", type: "status", status: { id: "x", name: "Not started", color: "default" } },
          Tags: { id: "c", type: "multi_select", multi_select: [{ name: "A" }, { name: "B" }] },
          Hours: { id: "d", type: "formula", formula: { type: "number", number: 16 } },
          Ticket: { id: "e", type: "unique_id", unique_id: { prefix: "BUG", number: 7 } },
          Owner: { id: "f", type: "people", people: [{ object: "user", id: "u", type: "person", name: null, person: { email: "a@b.c" } }] },
          Notes: { id: "g", type: "rich_text", rich_text: [...richText("Bring "), ...richText("snacks")] },
          Total: { id: "h", type: "rollup", rollup: { type: "array", array: [{ type: "number", number: 2 }], function: "show_original" } },
          Title: { id: "title", type: "title", title: richText("Bug bash") },
        },
      }),
    ]);

    const { artifacts, last } = await syncAll(workspace, [scope("page", root)]);

    expect(artifacts.map((a) => [a.remoteId, a.title])).toEqual([
      [root, "Handbook"], [child, "Leave"], [rowId, "Bug bash"],
    ]);
    expect(artifacts[0]).toMatchObject({
      text: "# Welcome\n\nChild\n\nDb",
      canonicalUrl: urlOf(root),
      updatedAt: EDITED,
    });
    expect(artifacts[2]!.text).toBe(
      "Due date: 2023-02-23\nStatus: Not started\nTags: A, B\nHours: 16\nTicket: BUG-7\nNotes: Bring snacks\nTotal: 2\n\nRow body"
    );
    expect(last.completeSnapshotStartedAt).toBe("2026-05-01T00:00:00.000Z");
  });

  it("reads Notion Markdown as plain Markdown, code untouched and signed URLs gone", async () => {
    const id = uuid(1);
    const workspace = new Workspace();
    workspace.addPage(id, "Page", inWorkspace, [
      '<callout icon="💡" color="yellow_bg">', "Read **this**", "</callout>", "",
      "![Map](https://files.example/x?X-Amz-Signature=1)", "",
      '<file source="https://files.example/y?sig=1">Policy</file>', "",
      'Due <date start="2026-01-02" start-time="09:00" end="2026-01-03" /> by <mention url="user://1">Ana</mention>, \\<b> &amp; co', "",
      "<table header-row=\"true\"><tr><td>A</td><td>B</td></tr></table>", "",
      "```html", `<span color="red">${pageTag(uuid(9))}</span>`, "```", "",
      'Use `<page url="x">`',
    ].join("\n"));

    const { artifacts, requests } = await syncAll(workspace, [scope("page", id)]);

    expect(artifacts[0]!.text).toBe([
      "Read **this**", "", "Map", "", "Policy", "",
      "Due 2026-01-02 09:00 to 2026-01-03 by Ana, <b> & co", "", "A | B |", "",
      "```html", `<span color="red">${pageTag(uuid(9))}</span>`, "```", "",
      'Use `<page url="x">`',
    ].join("\n").replace("B |\n", "B | \n"));
    expect(requests).toHaveLength(2);
  });

  it("does not follow links to content that lives elsewhere, or loops", async () => {
    const [root, foreignPage, foreignDb, linkedDb] = [1, 2, 3, 4].map(uuid) as [string, string, string, string];
    const workspace = new Workspace();
    workspace.addPage(root, "Root", inWorkspace,
      [pageTag(root), pageTag(foreignPage), databaseTag(foreignDb), databaseTag(linkedDb)].join("\n"));
    workspace.addPage(foreignPage, "Private", inPage(uuid(50)));
    workspace.addDatabase(foreignDb, uuid(5), inPage(uuid(50)), [row(uuid(6), "Secret", uuid(5), foreignDb)]);

    const { artifacts, skipped } = await syncAll(workspace, [scope("page", root)]);

    expect(artifacts.map((a) => a.remoteId)).toEqual([root]);
    expect(skipped).toEqual([]);
  });

  it("reads an item once when a selected page contains another selected item", async () => {
    const [root, child, db, source, rowId] = [1, 2, 3, 4, 5].map(uuid) as [string, string, string, string, string];
    const workspace = new Workspace();
    workspace.addPage(root, "Root", inWorkspace, `${pageTag(child)}\n${databaseTag(db)}`);
    workspace.addPage(child, "Child", inPage(root));
    workspace.addDatabase(db, source, inPage(root), [row(rowId, "Row", source, db)]);

    const { artifacts } = await syncAll(workspace, [scope("page", root), scope("page", child), scope("database", db)]);

    expect(artifacts.map((a) => a.remoteId).sort()).toEqual([root, child, rowId].sort());
  });

  it("does not fetch unchanged leaves, and walks unchanged parents without re-importing them", async () => {
    const [root, child, db, source] = [1, 2, 3, 4].map(uuid) as [string, string, string, string];
    const rows = [10, 11, 12].map((n) => row(uuid(n), `Row ${n}`, source, db));
    const workspace = new Workspace();
    workspace.addPage(root, "Root", inWorkspace, `${pageTag(child)}\n${databaseTag(db)}`);
    workspace.addPage(child, "Child", inPage(root));
    workspace.addDatabase(db, source, inPage(root), rows);
    const scopes = [scope("page", root)];
    const first = await syncAll(workspace, scopes);

    rows[1]!.last_edited_time = "2026-03-09T10:00:00.000Z";
    const second = await syncAll(workspace, scopes, knownFrom(first.artifacts));

    expect(second.artifacts.map((a) => a.remoteId)).toEqual([uuid(11)]);
    expect(second.unchanged.sort()).toEqual([root, child, uuid(10), uuid(12)].sort());
    expect(second.requests.filter((r) => r.url.pathname.endsWith("/markdown")).map((r) => r.url.pathname)).toEqual([
      `/v1/pages/${root}/markdown`, `/v1/pages/${uuid(11)}/markdown`,
    ]);
  });

  it("re-reads a page edited in the last minutes, whose edit time is rounded", async () => {
    const id = uuid(1);
    const workspace = new Workspace();
    workspace.addPage(id, "Page", inWorkspace, "Body", { last_edited_time: new Date().toISOString() });
    const first = await syncAll(workspace, [scope("page", id)]);
    expect(first.artifacts[0]!.revision).toBeNull();
    const second = await syncAll(workspace, [scope("page", id)], knownFrom(first.artifacts));
    expect(second.artifacts).toHaveLength(1);
  });

  it("splits a large tree into bounded claims that lose and repeat nothing", async () => {
    const [root, db, source] = [1, 2, 3].map(uuid) as [string, string, string];
    const children = Array.from({ length: 80 }, (_, i) => uuid(100 + i));
    const rows = Array.from({ length: 130 }, (_, i) =>
      row(uuid(1000 + i), `Row ${i}`, source, db, {
        created_time: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
      }));
    const nested = uuid(5000);
    const workspace = new Workspace();
    workspace.addPage(root, "Root", inWorkspace, `${children.map(pageTag).join("\n")}\n${databaseTag(db)}`);
    for (const child of children) workspace.addPage(child, "Child", inPage(root));
    workspace.addPage(nested, "Nested", inPage(uuid(1050)));
    workspace.markdown.set(uuid(1050), pageTag(nested));
    workspace.addDatabase(db, source, inPage(root), rows);

    const { claims, artifacts, last } = await syncAll(workspace, [scope("page", root)]);

    const expected = [root, ...children, ...rows.map((r) => String(r.id)), nested].sort();
    expect(artifacts.map((a) => a.remoteId).sort()).toEqual(expected);
    expect(claims.length).toBeGreaterThan(3);
    for (const claim of claims) {
      expect(claim.metrics!.providerCalls).toBeLessThanOrEqual(105);
      expect(JSON.stringify(claim.checkpoint).length).toBeLessThan(1500);
    }
    expect(claims.slice(0, -1).every((claim) => claim.completeSnapshotStartedAt === undefined)).toBe(true);
    expect(last.completeSnapshotStartedAt).toBe("2026-05-01T00:00:00.000Z");
    expect(last.checkpoint).not.toHaveProperty("scanStartedAt");
  });

  const largeDatabase = () => {
    const [db, source] = [1, 2].map(uuid) as [string, string];
    const rows = Array.from({ length: 1100 }, (_, i) =>
      row(uuid(1000 + i), `Row ${i}`, source, db, {
        created_time: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
      }));
    const workspace = new Workspace();
    workspace.addDatabase(db, source, inWorkspace, rows);
    const known = knownFrom(rows.map((r) => ({ remoteId: String(r.id), revision: EDITED })));
    return { db, workspace, rows, known };
  };

  it("spends at most five list pages in one claim", async () => {
    const { db, workspace, known } = largeDatabase();
    const { claims, unchanged } = await syncAll(workspace, [scope("database", db)], known);
    expect(claims.map((claim) => claim.unchangedRemoteIds!.length)).toEqual([500, 500, 100]);
    expect(new Set(unchanged).size).toBe(1100);
  });

  it("reads past the limit of results Notion sets on one query", async () => {
    const { db, workspace, known } = largeDatabase();
    workspace.queryLimit = 450;
    const { unchanged } = await syncAll(workspace, [scope("database", db)], known);
    expect(new Set(unchanged).size).toBe(1100);
  });

  it("carries on from the last row when a stored cursor is refused", async () => {
    const { db, workspace, known } = largeDatabase();
    workspace.expiredCursors = true;
    const { unchanged, last } = await syncAll(workspace, [scope("database", db)], known);
    expect(new Set(unchanged).size).toBe(1100);
    expect(last.completeSnapshotStartedAt).toBeDefined();
  });

  it("reads wiki data sources and the subtrees left out of an oversized page", async () => {
    const [db, source, innerDb, innerSource, big, subtree, hidden] =
      [1, 2, 3, 4, 5, 6, 7].map(uuid) as [string, string, string, string, string, string, string];
    const workspace = new Workspace();
    workspace.addDatabase(innerDb, innerSource, inSource(source, db), [row(uuid(8), "Inner", innerSource, innerDb)]);
    workspace.addDatabase(db, source, inWorkspace, [row(big, "Big", source, db)]);
    workspace.rows.get(source)!.push(dataSource(innerSource, "Inner", innerDb, inSource(source, db)));
    workspace.markdown.set(big, {
      markdown: `Start\n\n<unknown url="${urlOf(big)}#x" alt="toggle" />`,
      truncated: true, unknown_block_ids: [subtree, hidden],
    });
    workspace.markdown.set(subtree, "The rest");

    const { artifacts } = await syncAll(workspace, [scope("database", db)]);

    expect(artifacts.map((a) => [a.title, a.text])).toEqual([["Big", "Start\n\nThe rest"], ["Inner", "Row body"]]);
  });

  it("skips trashed, archived, unshared and empty pages", async () => {
    const [trashed, archived, unshared, empty] = [1, 2, 3, 4].map(uuid) as [string, string, string, string];
    const workspace = new Workspace();
    workspace.addPage(trashed, "T", inWorkspace, "Body", { in_trash: true });
    workspace.addPage(archived, "A", inWorkspace, "Body", { is_archived: true });
    workspace.addPage(empty, "E", inWorkspace, "");
    const { artifacts, skipped } = await syncAll(workspace,
      [trashed, archived, unshared, empty].map((id) => scope("page", id)));
    expect(artifacts).toEqual([]);
    expect(skipped).toEqual([
      { remoteId: trashed, reason: "page_in_trash_or_archived" },
      { remoteId: archived, reason: "page_in_trash_or_archived" },
      { remoteId: unshared, reason: "page_not_accessible" },
      { remoteId: empty, reason: "empty_page" },
    ]);
  });

  it("no longer reports a page that was removed, so the snapshot deletes it", async () => {
    const [root, child] = [1, 2].map(uuid) as [string, string];
    const workspace = new Workspace();
    workspace.addPage(root, "Root", inWorkspace, `Text ${pageTag(child)}`);
    workspace.addPage(child, "Child", inPage(root));
    const first = await syncAll(workspace, [scope("page", root)]);
    workspace.markdown.set(root, "Text");
    const second = await syncAll(workspace, [scope("page", root)], knownFrom(first.artifacts));
    expect([...second.unchanged, ...second.artifacts.map((a) => a.remoteId)]).toEqual([root]);
    expect(second.last.completeSnapshotStartedAt).toBeDefined();
  });

  it("keeps the existing copy of a page Notion rejects, and throws on a rate limit", async () => {
    const id = uuid(1);
    const workspace = new Workspace();
    workspace.addPage(id, "Page", inWorkspace);
    const answer = (status: number) => fakeHttpClient((request) =>
      request.url.pathname.endsWith("/markdown")
        ? fakeResponse({ object: "error", code: "x" }, status, { "retry-after": "7" })
        : workspace.handle(request)).client;
    const run = (status: number) => notionConnector(answer(status)).synchronize({
      connection: fakeConnection("notion"),
      applicationImport: fakeImport([scope("page", id)]),
      knownArtifacts: { [id]: { revision: "older", contentHash: "h" } },
    });
    await expect(run(400)).resolves.toMatchObject({
      unchangedRemoteIds: [id], skipped: [],
      failed: [{ remoteId: id, reason: "page_rejected_by_provider" }],
      // Its children were not seen, so nothing unseen may be deleted.
      completeSnapshotStartedAt: undefined,
    });
    await expect(run(429)).rejects.toEqual(new ApplicationRateLimitError(7000));
    await expect(run(503)).rejects.toThrow("HTTP 503");
  });
});

describe("notionConnector credentials", () => {
  const basic = `Basic ${Buffer.from("client:secret").toString("base64")}`;

  it("refreshes with Basic auth and JSON, and keeps the rotated pair", async () => {
    const { client, requests } = fakeHttpClient((request) =>
      request.url.pathname === "/v1/oauth/token"
        ? fakeResponse({ access_token: "new", token_type: "bearer", refresh_token: "nrt_2", bot_id: uuid(1) })
        : fakeResponse({ object: "list", results: [], has_more: false, next_cursor: null }));
    const saved: unknown[] = [];
    const result = await notionConnector(client).discoverScopes({
      connection: fakeConnection("notion", {
        expiresAt: undefined, refreshToken: "nrt_1", clientId: "client", clientSecret: "secret",
      }),
      onCredentialsRefreshed: async (credentials) => void saved.push(credentials),
    });
    expect(requests[0]).toMatchObject({
      method: "POST",
      headers: { authorization: basic, "content-type": "application/json", "notion-version": "2026-12-01" },
    });
    expect(JSON.parse(requests[0]!.body)).toEqual({ grant_type: "refresh_token", refresh_token: "nrt_1" });
    expect(requests[1]!.headers.authorization).toBe("Bearer new");
    expect(result.refreshedCredentials).toMatchObject({ accessToken: "new", refreshToken: "nrt_2" });
    expect(saved).toEqual([result.refreshedCredentials]);
  });

  it("revokes the access token, and accepts one already gone", async () => {
    const connection = fakeConnection("notion", { clientId: "client", clientSecret: "secret" });
    const answers = [200, 400, 500];
    const { client, requests } = fakeHttpClient(() => fakeResponse({}, answers.shift()));
    const connector = notionConnector(client);
    await connector.revoke!({ connection });
    await connector.revoke!({ connection });
    await expect(connector.revoke!({ connection })).rejects.toThrow("HTTP 500");
    expect(requests[0]!.url.href).toBe("https://api.notion.com/v1/oauth/revoke");
    expect(requests[0]!.headers.authorization).toBe(basic);
    expect(JSON.parse(requests[0]!.body)).toEqual({ token: "token" });
  });
});
