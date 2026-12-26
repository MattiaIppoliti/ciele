import { describe, expect, it } from "vitest";
import type { ApplicationConnectorResult } from "../application-connectors";
import { guruConnector } from "./guru";
import {
  fakeConnection,
  fakeHttpClient,
  fakeImport,
  fakeResponse,
  type FakeRequest,
} from "./testing";

const API = "https://api.getguru.com/api/v1";
const HR = "796ea6f8-6132-4202-a1db-64635f1cf2e7";
const IT = "6990ea4d-9c40-449b-8666-0eaf41d225df";
const FOLDER = "0f4e8a52-5c3e-4b6e-9d6d-3f1f0f0a0001";
const STARTED = "2026-12-26T00:00:00.000Z";

const connect = (username: string) =>
  fakeConnection("guru", { accessToken: "token", expiresAt: undefined, username });
const userConnection = connect("reader@acme.test");

function card(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    version: 3,
    preferredPhrase: `Card ${id}`,
    content: `<p class="ghq-card-content__paragraph">Body of <b>${id}</b> &amp; more.</p>`,
    verificationState: "TRUSTED",
    shareStatus: "TEAM",
    archived: false,
    lastModified: "2025-12-19T16:41:28.565+0000",
    slug: `TeE45Knc/${id}`,
    collection: { id: HR, name: "HR", collectionType: "INTERNAL" },
    ...extra,
  };
}

const cards = (prefix: string, count: number, extra?: Record<string, unknown>) =>
  Array.from({ length: count }, (_, i) => card(`${prefix}-${i}`, extra));

const collectionScope = (id: string) => ({
  id: `collection:${id}`,
  label: id,
  kind: "knowledge_base" as const,
  metadata: { collectionId: id },
});
const folderScope = (id: string, collectionId = HR) => ({
  id: `folder:${id}`,
  label: id,
  kind: "folder" as const,
  metadata: { collectionId, folderId: id },
});

const link = (path: string) => ({
  link: `< ${API}${path} >; rel="next-page"; title="Next Page"; type="application/json"`,
});

/** Which list a request reads: a folder id, a collection id, or the token's own collection. */
function listKey(request: FakeRequest): string {
  if (request.method === "POST") return JSON.parse(request.body).collectionIds[0];
  const query = request.url.searchParams.get("q");
  return query ? /^boards CONTAINS \("(.+)"\)$/.exec(query)![1] : "all";
}

/** Answers like the documented API, 50 cards a page at most, paging by `Link`. */
function guru(lists: Record<string, Array<Record<string, unknown>>>, gone: string[] = []) {
  return (request: FakeRequest) => {
    const { pathname, searchParams } = request.url;
    const scope = /^\/api\/v1\/(collections|folders)\/([^/]+)$/.exec(pathname);
    if (scope) return gone.includes(scope[2]) ? fakeResponse("", 404) : fakeResponse({ id: scope[2] });
    // A token stands for the whole query, as in the documentation.
    const token = searchParams.get("token");
    const [key, start] = token ? token.split("~") : [listKey(request), "0"];
    const size = 25;
    const from = Number(start);
    const all = lists[key] ?? [];
    return fakeResponse(
      all.slice(from, from + size),
      200,
      from + size < all.length
        ? link(`${pathname.slice("/api/v1".length)}?token=${key}~${from + size}`)
        : {}
    );
  };
}

function sync(
  handler: (request: FakeRequest) => ReturnType<typeof fakeResponse>,
  scopes: Array<ReturnType<typeof collectionScope> | ReturnType<typeof folderScope>>,
  options: {
    checkpoint?: Record<string, unknown>;
    known?: Record<string, { revision: string | null; contentHash: string }>;
    connection?: typeof userConnection;
  } = {}
) {
  const http = fakeHttpClient(handler);
  return {
    requests: http.requests,
    result: guruConnector(http.client).synchronize({
      connection: options.connection ?? userConnection,
      applicationImport: fakeImport(scopes, options.checkpoint),
      syncStartedAt: STARTED,
      knownArtifacts: options.known ?? {},
    }),
  };
}

describe("guru discovery", () => {
  it("lists collections and their folders across pages, without home or deleted ones", async () => {
    const http = fakeHttpClient(({ url }) => {
      const page2 = url.searchParams.has("token");
      if (url.pathname.endsWith("/collections")) {
        return page2
          ? fakeResponse([{ id: IT, name: "IT" }, { id: "x", name: "Old", deleted: true }])
          : fakeResponse([{ id: HR, name: "HR" }], 200, link("/collections?token=c2"));
      }
      return page2
        ? fakeResponse([{ id: FOLDER, title: "Leave", home: false, collection: { id: HR, name: "HR" } }])
        : fakeResponse(
            [{ id: "home", title: "HR", home: true, collection: { id: HR, name: "HR" } }],
            200,
            link("/folders?token=f2")
          );
    });
    const { scopes } = await guruConnector(http.client).discoverScopes({
      connection: userConnection,
    });
    expect(scopes).toEqual([
      { id: `collection:${HR}`, label: "HR", kind: "knowledge_base", parentId: null, metadata: { collectionId: HR } },
      { id: `collection:${IT}`, label: "IT", kind: "knowledge_base", parentId: null, metadata: { collectionId: IT } },
      { id: `folder:${FOLDER}`, label: "HR / Leave", kind: "folder", parentId: null, metadata: { collectionId: HR, folderId: FOLDER } },
    ]);
    expect(http.requests[0].headers.authorization).toBe(
      `Basic ${Buffer.from("reader@acme.test:token").toString("base64")}`
    );
    expect(http.requests).toHaveLength(4);
  });

  it("never follows a next page to another host", async () => {
    const http = fakeHttpClient(() =>
      fakeResponse([{ id: HR, name: "HR" }], 200, {
        link: '<https://evil.test/api/v1/collections?token=a>; rel="next-page"',
      })
    );
    await expect(
      guruConnector(http.client).discoverScopes({ connection: userConnection })
    ).rejects.toThrow("untrusted provider URL");
    expect(http.requests).toHaveLength(1);
  });
});

describe("guru sync", () => {
  it("imports verified team cards and skips every other kind", async () => {
    const run = sync(
      guru({
        [HR]: [
          card("a"),
          card("public", { shareStatus: "PUBLIC", verificationState: "SYNCED_NO_VERIFICATION" }),
          card("restricted", { shareStatus: "PRIVATE" }),
          card("unlabelled", { shareStatus: undefined }),
          card("archived", { archived: true }),
          card("expired", { verificationState: "NEEDS_VERIFICATION", verificationReason: "EXPIRED" }),
          card("stale", { verificationState: "STALE" }),
          card("empty", { content: "<p> </p>" }),
          // A result of another collection says nothing about this one.
          card("foreign", { collection: { id: IT, name: "IT" } }),
        ],
      }),
      [collectionScope(HR)]
    );
    const outcome = await run.result;
    expect(outcome.artifacts.map(({ remoteId }) => remoteId)).toEqual(["a", "public"]);
    expect(outcome.artifacts[0]).toEqual({
      remoteId: "a",
      title: "Card a",
      text: expect.stringMatching(/^Body of a & more\.$/),
      canonicalUrl: "https://app.getguru.com/card/TeE45Knc/a",
      revision: "3",
      updatedAt: "2025-12-19T16:41:28.565+0000",
      metadata: { collectionId: HR, collectionName: "HR", verificationState: "TRUSTED" },
    });
    expect(outcome.skipped).toEqual([
      { remoteId: "restricted", reason: "card_restricted" },
      { remoteId: "unlabelled", reason: "card_restricted" },
      { remoteId: "archived", reason: "card_archived" },
      { remoteId: "expired", reason: "card_needs_verification" },
      { remoteId: "stale", reason: "card_needs_verification" },
      { remoteId: "empty", reason: "empty_card_content" },
    ]);
    expect(outcome.completeSnapshotStartedAt).toBe(STARTED);
    expect(outcome.continuationRequired).toBe(false);
    expect(run.requests[1].method).toBe("POST");
    expect(run.requests[1].url.pathname).toBe("/api/v1/search/cardmgr");
    expect(JSON.parse(run.requests[1].body)).toEqual({
      queryType: "cards",
      collectionIds: [HR],
      maxResults: 25,
      sorts: [{ type: "dateCreated", dir: "ASC" }],
    });
  });

  it("reads a collection token's collection with GET requests only", async () => {
    const run = sync(guru({ all: cards("a", 30) }), [collectionScope(HR)], {
      connection: connect(HR),
    });
    expect((await run.result).artifacts).toHaveLength(30);
    expect(run.requests.every(({ method }) => method === "GET")).toBe(true);
    expect(run.requests[1].url.pathname).toBe("/api/v1/search/query");
    expect(run.requests[1].url.searchParams.get("queryType")).toBe("cards");
  });

  it("reports an unchanged card, but not one that lost its verification", async () => {
    const known = { revision: "3", contentHash: "x" };
    const outcome = await sync(
      guru({
        [FOLDER]: [
          card("same"),
          card("edited", { version: 4 }),
          card("lapsed", { verificationState: "NEEDS_VERIFICATION" }),
        ],
      }),
      [folderScope(FOLDER)],
      { known: { same: known, edited: known, lapsed: known } }
    ).result;
    expect(outcome.unchangedRemoteIds).toEqual(["same"]);
    expect(outcome.artifacts.map(({ remoteId }) => remoteId)).toEqual(["edited"]);
    expect(outcome.skipped).toEqual([{ remoteId: "lapsed", reason: "card_needs_verification" }]);
  });

  it("resumes bounded claims to completion without loss or repeats", async () => {
    const handler = guru({
      [HR]: cards("hr", 260),
      [FOLDER]: cards("hr", 10),
      [IT]: cards("it", 40, { collection: { id: IT, name: "IT" } }),
    });
    // The folder sits in a selected collection, which already covers it.
    const scopes = [collectionScope(HR), folderScope(FOLDER), collectionScope(IT)];
    const seen: string[] = [];
    let checkpoint: Record<string, unknown> = {};
    let outcome: ApplicationConnectorResult;
    let claims = 0;
    do {
      const run = sync(handler, scopes, { checkpoint });
      outcome = await run.result;
      claims += 1;
      expect(outcome.artifacts.length).toBeLessThanOrEqual(125);
      if (outcome.continuationRequired) {
        expect(outcome.completeSnapshotStartedAt).toBeUndefined();
      }
      seen.push(...outcome.artifacts.map(({ remoteId }) => remoteId));
      checkpoint = JSON.parse(JSON.stringify(outcome.checkpoint));
    } while (outcome.continuationRequired && claims < 20);
    expect(claims).toBe(3);
    expect(seen).toHaveLength(300);
    expect(new Set(seen).size).toBe(300);
    expect(outcome.completeSnapshotStartedAt).toBe(STARTED);
    expect(checkpoint).toEqual({ syncedAt: expect.any(String) });
  });

  it("reports a card of two selected folders once", async () => {
    const outcome = await sync(guru({ one: [card("a")], two: [card("a"), card("b")] }), [
      folderScope("one"),
      folderScope("two"),
    ]).result;
    expect(outcome.artifacts.map(({ remoteId }) => remoteId)).toEqual(["a", "b"]);
  });

  it("leaves out a scope that is gone and reads the others", async () => {
    const outcome = await sync(guru({ [FOLDER]: [card("a")] }, [IT]), [
      collectionScope(IT),
      folderScope(FOLDER),
    ]).result;
    expect(outcome.artifacts.map(({ remoteId }) => remoteId)).toEqual(["a"]);
    expect(outcome.skipped).toEqual([
      { remoteId: `collection:${IT}`, reason: "scope_not_available" },
    ]);
    expect(outcome.completeSnapshotStartedAt).toBe(STARTED);
  });

  it("starts the scope again when its paging token is refused, at most once an hour", async () => {
    const answer = guru({ [HR]: cards("a", 2) });
    const handler = (request: FakeRequest) =>
      request.url.searchParams.has("token") ? fakeResponse("", 400) : answer(request);
    const checkpoint = {
      scanStartedAt: "2026-12-25T00:00:00.000Z",
      scopeIndex: 0,
      next: `${API}/search/cardmgr?token=old`,
    };
    const outcome = await sync(handler, [collectionScope(HR)], { checkpoint }).result;
    expect(outcome.artifacts).toHaveLength(2);
    expect(outcome.completeSnapshotStartedAt).toBe("2026-12-25T00:00:00.000Z");
    const again = (ago: number) => {
      const restartedAt = new Date(Date.now() - ago).toISOString();
      return sync(handler, [collectionScope(HR)], { checkpoint: { ...checkpoint, restartedAt } }).result;
    };
    await expect(again(60_000)).rejects.toThrow("HTTP 400");
    expect((await again(7_200_000)).artifacts).toHaveLength(2);
  });

  it("reads an empty folder answered with 204, and refuses an unknown answer", async () => {
    const answers = (body: unknown, status: number) => (request: FakeRequest) =>
      request.url.pathname.endsWith("/search/query")
        ? fakeResponse(body, status)
        : fakeResponse({ id: FOLDER });
    const empty = await sync(answers("", 204), [folderScope(FOLDER)]).result;
    expect(empty.completeSnapshotStartedAt).toBe(STARTED);
    await expect(
      sync(answers({ cards: [] }, 200), [folderScope(FOLDER)]).result
    ).rejects.toThrow("unexpected list");
    await expect(
      sync(answers([card("a", { collection: undefined })], 200), [folderScope(FOLDER)]).result
    ).rejects.toThrow("unexpected card");
  });

  it("lets a rate limit, a rejected token and a server error fail the claim", async () => {
    const scopes = [collectionScope(HR)];
    await expect(
      sync(() => fakeResponse("", 429, { "retry-after": "26" }), scopes).result
    ).rejects.toMatchObject({ retryAfterMs: 26_000 });
    await expect(sync(() => fakeResponse("", 401), scopes).result).rejects.toThrow("no longer valid");
    await expect(sync(() => fakeResponse("", 500), scopes).result).rejects.toThrow("HTTP 500");
  });
});
