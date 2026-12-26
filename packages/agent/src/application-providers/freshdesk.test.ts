import { describe, expect, it } from "vitest";
import type { ApplicationConnectorResult } from "../application-connectors";
import {
  ApplicationAccessDeniedError,
  ApplicationAuthorizationError,
} from "../application-provider-http";
import { freshdeskConnector } from "./freshdesk";
import {
  fakeConnection,
  fakeHttpClient,
  fakeImport,
  fakeResponse,
  type FakeRequest,
} from "./testing";

const SITE = "https://acme.freshdesk.com";
const connection = fakeConnection("freshdesk", {
  accessToken: "key",
  expiresAt: undefined,
  baseUrl: SITE,
});
const AT = "2016-09-09T07:07:56Z";

type Item = Record<string, unknown>;

function folder(id: number, extra: Item = {}): Item {
  return {
    id,
    name: `Folder ${id}`,
    description: "",
    parent_folder_id: null,
    hierarchy: [],
    articles_count: 5,
    sub_folders_count: 0,
    visibility: 1,
    created_at: AT,
    updated_at: AT,
    ...extra,
  };
}

function article(id: number, extra: Item = {}): Item {
  return {
    id,
    type: 1,
    category_id: 3,
    folder_id: 1,
    hierarchy: [],
    thumbs_up: 0,
    thumbs_down: 0,
    hits: 0,
    tags: [],
    seo_data: {},
    agent_id: 2,
    title: `Article ${id}`,
    description: `Body of <b>${id}</b> &amp; more`,
    description_text: `Body of ${id} & more`,
    status: 2,
    created_at: AT,
    updated_at: AT,
    ...extra,
  };
}

const range = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => article(from + i));

interface Site {
  categories?: Item[];
  /** By category id; the rest of a category's folders are found through their parent. */
  categoryFolders?: Record<string, Item[]>;
  folders?: Item[];
  articles?: Record<string, Item[]>;
}

/** Answers like the documented v2 API: bare arrays, `page`, `per_page` and a `link` header. */
function site({ categories = [], categoryFolders = {}, folders = [], articles = {} }: Site) {
  return ({ url }: FakeRequest) => {
    const list = (all: Item[]) => {
      const size = Number(url.searchParams.get("per_page") ?? 30);
      const page = Number(url.searchParams.get("page") ?? 1);
      return fakeResponse(
        all.slice((page - 1) * size, page * size),
        200,
        page * size < all.length
          ? { link: `<${SITE}${url.pathname}?page=${page + 1}>;rel="next"` }
          : {}
      );
    };
    const [, kind, id, child] =
      /^\/api\/v2\/solutions\/(categories|folders)(?:\/(\d+))?(?:\/(\w+))?$/.exec(url.pathname)!;
    if (kind === "categories") return list(id ? (categoryFolders[id] ?? []) : categories);
    if (child === "articles") return list(articles[id] ?? []);
    if (child === "subfolders") {
      return list(folders.filter((item) => String(item.parent_folder_id) === id));
    }
    const found = folders.find((item) => String(item.id) === id);
    return found ? fakeResponse(found) : fakeResponse("", 404);
  };
}

function sync(
  handler: (request: FakeRequest) => ReturnType<typeof fakeResponse>,
  ids: number[],
  checkpoint: Item = {},
  knownArtifacts: Record<string, { revision: string | null; contentHash: string }> = {}
) {
  const http = fakeHttpClient(handler);
  const scopes = ids.map((id) => ({
    id: `folder:${id}`,
    label: `Folder ${id}`,
    kind: "folder" as const,
    metadata: { folderId: String(id) },
  }));
  return {
    requests: http.requests,
    result: freshdeskConnector(http.client).synchronize({
      connection,
      applicationImport: fakeImport(scopes, checkpoint),
      syncStartedAt: "2026-12-26T00:00:00.000Z",
      knownArtifacts,
    }),
  };
}

/** Runs claims until the scan is complete. */
async function syncAll(handler: Parameters<typeof sync>[0], ids: number[]) {
  const claims: ApplicationConnectorResult[] = [];
  let checkpoint: Item = {};
  do {
    const run = sync(handler, ids, checkpoint);
    const outcome = await run.result;
    expect(run.requests.length).toBeLessThanOrEqual(20);
    expect(outcome.artifacts.length).toBeLessThanOrEqual(100);
    claims.push(outcome);
    checkpoint = JSON.parse(JSON.stringify(outcome.checkpoint));
  } while (claims.at(-1)!.continuationRequired && claims.length < 30);
  return {
    claims,
    last: claims.at(-1)!,
    ids: claims.flatMap(({ artifacts }) => artifacts.map(({ remoteId }) => remoteId)),
    skipped: claims.flatMap(({ skipped }) => skipped ?? []),
  };
}

describe("freshdesk discovery", () => {
  it("lists the folders every customer can read, nested ones included, across pages", async () => {
    const nested = [
      folder(20, { name: "Refunds", parent_folder_id: 1, sub_folders_count: 1 }),
      folder(21, { name: "EU", parent_folder_id: 20, visibility: 2 }),
      folder(22, { parent_folder_id: 2 }),
    ];
    const http = fakeHttpClient(
      site({
        categories: [
          ...Array.from({ length: 100 }, (_, i) => ({ id: 100 + i, name: `Empty ${i}` })),
          { id: 3, name: "Billing" },
        ],
        categoryFolders: {
          3: [
            folder(1, { name: "Payments", sub_folders_count: 1 }),
            folder(2, { visibility: 3, sub_folders_count: 1 }),
            folder(4, { visibility: 4, company_ids: [1] }),
            folder(5, { visibility: 5 }),
            folder(6, { visibility: 6, contact_segment_ids: [1] }),
            folder(7, { visibility: 7, company_segment_ids: [1] }),
            folder(8, { visibility: undefined }),
            ...Array.from({ length: 93 }, (_, i) => folder(200 + i, { visibility: 3 })),
            folder(9, { name: "Last" }),
          ],
        },
        folders: nested,
      })
    );
    const { scopes } = await freshdeskConnector(http.client).discoverScopes({ connection });

    const option = (id: string, label: string, parentId: string | null = null) => ({
      id: `folder:${id}`,
      label,
      kind: "folder",
      parentId,
      metadata: { folderId: id },
    });
    expect(scopes).toEqual([
      option("1", "Billing / Payments"),
      option("20", "Billing / Payments / Refunds", "folder:1"),
      option("21", "Billing / Payments / Refunds / EU (logged-in users only)", "folder:20"),
      option("9", "Billing / Last"),
    ]);
    expect(http.requests[0].headers.authorization).toBe(
      `Basic ${Buffer.from("key:X").toString("base64")}`
    );
    expect(http.requests.every(({ url }) => url.origin === SITE)).toBe(true);
  });

  it("lists a folder once when the category already returns its sub-folders", async () => {
    const all = [
      folder(20, { parent_folder_id: 1 }),
      folder(1, { sub_folders_count: 1 }),
      folder(2, { visibility: 3, sub_folders_count: 1 }),
      folder(22, { parent_folder_id: 2 }),
    ];
    const http = fakeHttpClient(
      site({ categories: [{ id: 3, name: "Help" }], categoryFolders: { 3: all }, folders: all })
    );
    const { scopes } = await freshdeskConnector(http.client).discoverScopes({ connection });
    expect(scopes.map(({ id }) => id).sort()).toEqual(["folder:1", "folder:20"]);
    expect(http.requests).toHaveLength(2);
  });
});

describe("freshdesk sync", () => {
  it("imports published articles and skips drafts and empty ones", async () => {
    const outcome = await sync(
      site({
        folders: [folder(1)],
        articles: {
          1: [
            article(10),
            article(11, { status: 1 }),
            article(12, { status: undefined }),
            article(13, { description: "<p> </p>" }),
          ],
        },
      }),
      [1]
    ).result;
    expect(outcome.artifacts).toEqual([
      {
        remoteId: "10",
        title: "Article 10",
        text: "Body of 10 & more",
        canonicalUrl: `${SITE}/support/solutions/articles/10`,
        revision: AT,
        updatedAt: AT,
        metadata: { folderId: "1" },
      },
    ]);
    expect(outcome.skipped).toEqual([
      { remoteId: "11", reason: "article_not_published" },
      { remoteId: "12", reason: "article_not_published" },
      { remoteId: "13", reason: "empty_article_content" },
    ]);
    expect(outcome.continuationRequired).toBe(false);
    // What the scan did not see, a deleted article for one, is removed by the sync service.
    expect(outcome.completeSnapshotStartedAt).toBe("2026-12-26T00:00:00.000Z");
    expect(outcome.metrics?.providerCalls).toBe(2);
  });

  it("reports an unchanged article, but not one that was unpublished", async () => {
    const known = { revision: AT, contentHash: "x" };
    const outcome = await sync(
      site({
        folders: [folder(1)],
        articles: {
          1: [article(10), article(11, { updated_at: "2026-12-20T00:00:00Z" }), article(12, { status: 1 })],
        },
      }),
      [1],
      {},
      { "10": known, "11": known, "12": known }
    ).result;
    expect(outcome.unchangedRemoteIds).toEqual(["10"]);
    expect(outcome.artifacts.map(({ remoteId }) => remoteId)).toEqual(["11"]);
    expect(outcome.skipped).toEqual([{ remoteId: "12", reason: "article_not_published" }]);
  });

  it("resumes bounded claims through sub-folders without loss or repeats", async () => {
    const { claims, last, ids } = await syncAll(
      site({
        folders: [
          folder(1, { sub_folders_count: 2 }),
          folder(2, { parent_folder_id: 1 }),
          // Selected too, so 4 is reached through it only.
          folder(3, { parent_folder_id: 1, sub_folders_count: 1 }),
          folder(4, { parent_folder_id: 3 }),
          folder(5),
        ],
        articles: {
          1: range(1000, 130),
          2: range(2000, 45),
          3: range(3000, 20),
          4: range(4000, 3),
          5: range(5000, 41),
        },
      }),
      [1, 3, 5]
    );
    expect(claims.length).toBeGreaterThan(2);
    expect(ids).toHaveLength(239);
    expect(new Set(ids).size).toBe(239);
    for (const claim of claims.slice(0, -1)) {
      expect(claim.completeSnapshotStartedAt).toBeUndefined();
    }
    expect(last.completeSnapshotStartedAt).toBe("2026-12-26T00:00:00.000Z");
    // The next daily run starts a scan of its own.
    expect(last.checkpoint).toEqual({ syncedAt: expect.any(String) });
  });

  it("removes nothing when the folder shrank while its pages were read", async () => {
    let count = 41;
    const { last, ids } = await syncAll(
      (request) => {
        const answer = site({
          folders: [folder(1, { articles_count: count })],
          articles: { 1: range(1000, 41).slice(41 - count) },
        })(request);
        if (request.url.searchParams.get("page") === "1") count = 40;
        return answer;
      },
      [1]
    );
    expect(ids).not.toContain("1020");
    expect(last.completeSnapshotStartedAt).toBeUndefined();
  });

  it("ends when the list answers every page with the same articles", async () => {
    const handler = site({ folders: [folder(1)] });
    const { ids, claims } = await syncAll(
      (request) =>
        request.url.pathname.endsWith("/articles")
          ? fakeResponse(range(1000, 20))
          : handler(request),
      [1]
    );
    expect(ids).toHaveLength(20);
    expect(claims).toHaveLength(1);
  });

  it("reads nothing from a folder that is restricted, below a restricted one, or gone", async () => {
    const { ids, skipped, last } = await syncAll(
      site({
        folders: [
          folder(1, { visibility: 3 }),
          folder(2, { visibility: 4, company_ids: [1] }),
          folder(4, { parent_folder_id: 1 }),
          folder(5, { sub_folders_count: 1 }),
          folder(6, { parent_folder_id: 5, visibility: 6 }),
        ],
        articles: { 1: range(10, 1), 2: range(20, 1), 4: range(40, 1), 5: range(50, 1), 6: range(60, 1) },
      }),
      [1, 2, 3, 4, 5]
    );
    expect(ids).toEqual(["50"]);
    expect(skipped).toEqual([
      { remoteId: "folder:1", reason: "folder_not_readable_by_every_customer" },
      { remoteId: "folder:2", reason: "folder_not_readable_by_every_customer" },
      { remoteId: "folder:3", reason: "folder_not_available" },
      { remoteId: "folder:4", reason: "folder_not_readable_by_every_customer" },
      { remoteId: "folder:6", reason: "folder_not_readable_by_every_customer" },
    ]);
    expect(last.completeSnapshotStartedAt).toBeDefined();
  });

  it("checks the parents again when a claim resumes inside a sub-folder", async () => {
    const outcome = await sync(
      site({
        folders: [folder(1, { visibility: 3 }), folder(2, { parent_folder_id: 1 })],
        articles: { 2: range(20, 5) },
      }),
      [1],
      { scanStartedAt: "2026-12-25T00:00:00.000Z", scopeIndex: 0, folderIds: ["2"], page: 1 }
    ).result;
    expect(outcome.artifacts).toEqual([]);
    expect(outcome.completeSnapshotStartedAt).toBe("2026-12-25T00:00:00.000Z");
  });

  it("fails rather than empties the Import when the key lost its access", async () => {
    await expect(sync(() => fakeResponse("", 403), [1]).result).rejects.toBeInstanceOf(
      ApplicationAccessDeniedError
    );
    await expect(sync(() => fakeResponse("", 404), [1]).result).rejects.toThrow("HTTP 404");
    const handler = site({ folders: [folder(1)] });
    await expect(
      sync(
        (request) =>
          request.url.pathname.endsWith("/articles") ? fakeResponse({}) : handler(request),
        [1]
      ).result
    ).rejects.toThrow("unexpected list");
  });

  it("lets a rate limit, a rejected key and a server error fail the claim", async () => {
    await expect(
      sync(() => fakeResponse("", 429, { "retry-after": "34" }), [1]).result
    ).rejects.toMatchObject({ retryAfterMs: 34_000 });
    await expect(sync(() => fakeResponse("", 401), [1]).result).rejects.toBeInstanceOf(
      ApplicationAuthorizationError
    );
    await expect(sync(() => fakeResponse("", 500), [1]).result).rejects.toThrow("HTTP 500");
  });
});
