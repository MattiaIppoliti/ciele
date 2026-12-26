import { describe, expect, it } from "vitest";
import type { ApplicationConnectorResult } from "../application-connectors";
import {
  ApplicationAuthorizationError,
  ApplicationRateLimitError,
} from "../application-provider-http";
import { freshserviceConnector } from "./freshservice";
import {
  fakeConnection,
  fakeHttpClient,
  fakeImport,
  fakeResponse,
  type FakeRequest,
} from "./testing";

const SITE = "https://acme.freshservice.com";
const connection = fakeConnection("freshservice", {
  accessToken: "key",
  expiresAt: undefined,
  baseUrl: SITE,
});

function folder(id: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    name: `Folder ${id}`,
    description: "",
    created_at: "2020-03-29T14:43:28Z",
    updated_at: "2020-03-29T15:30:34Z",
    category_id: 2,
    position: 1,
    visibility: 1,
    approval_settings: null,
    default_folder: false,
    manage_by_group_ids: [],
    workspace_id: 2,
    deleted: false,
    ...extra,
  };
}

function article(id: number, extra: Record<string, unknown> = {}) {
  return {
    description: `<p>Body of <b>${id}</b> &amp; more.</p>`,
    id,
    created_at: "2026-12-16T12:07:54Z",
    updated_at: "2026-12-16T12:07:54Z",
    title: `Article ${id}`,
    status: 2,
    approval_status: null,
    folder_id: 1,
    category_id: 2,
    url: null,
    article_type: 1,
    description_text: ` Body of ${id} & more. `,
    review_date: null,
    workspace_id: 2,
    deleted: false,
    ...extra,
  };
}

function scope(id: number) {
  return {
    id: `folder:${id}`,
    label: `Folder ${id}`,
    kind: "folder" as const,
    metadata: { folderId: String(id) },
  };
}

interface Site {
  folders: Array<Record<string, unknown>>;
  subFolders?: Record<string, Array<{ id: number; ancestry: string }>>;
  articles?: Record<string, Array<Record<string, unknown>>>;
}

/** Answers like the documented v2 API, paginating with `link` as it does. */
function site({ folders, subFolders = {}, articles = {} }: Site) {
  return (request: FakeRequest) => {
    const { pathname, searchParams } = request.url;
    if (pathname === "/api/v2/solutions/articles") {
      const all = articles[searchParams.get("folder_id")!] ?? [];
      const size = Number(searchParams.get("per_page"));
      const page = Number(searchParams.get("page"));
      return fakeResponse(
        { articles: all.slice((page - 1) * size, page * size) },
        200,
        page * size < all.length
          ? { link: `<${SITE}/api/v2/solutions/articles?page=${page + 1}>;rel="next"` }
          : {}
      );
    }
    const match = /^\/api\/v2\/solutions\/folders\/(\d+)(\/sub-folders)?$/.exec(pathname)!;
    if (match[2]) return fakeResponse({ sub_folders: subFolders[match[1]] ?? [] });
    const found = folders.find((item) => String(item.id) === match[1]);
    return found ? fakeResponse({ folder: found }) : fakeResponse("", 404);
  };
}

function sync(
  handler: (request: FakeRequest) => ReturnType<typeof fakeResponse>,
  ids: number[],
  checkpoint: Record<string, unknown> = {},
  knownArtifacts: Record<string, { revision: string | null; contentHash: string }> = {}
) {
  const http = fakeHttpClient(handler);
  return {
    requests: http.requests,
    result: freshserviceConnector(http.client).synchronize({
      connection,
      applicationImport: fakeImport(ids.map(scope), checkpoint),
      syncStartedAt: "2026-12-26T00:00:00.000Z",
      knownArtifacts,
    }),
  };
}

describe("freshservice discovery", () => {
  it("lists requester-readable folders of every workspace, across pages", async () => {
    const http = fakeHttpClient(({ url }) => {
      if (url.pathname === "/api/v2/solutions/categories") {
        return url.searchParams.get("page") === "2"
          ? fakeResponse({ categories: [{ id: 3, name: "HR", workspace_id: 3, deleted: false }] })
          : fakeResponse(
              { categories: [{ id: 2, name: "IT", workspace_id: 2, deleted: false }] },
              200,
              { link: `<${SITE}/api/v2/solutions/categories?page=2>;rel="next"` }
            );
      }
      if (url.searchParams.get("category_id") === "3") {
        return fakeResponse({ folder: [folder(30, { name: "Leave", visibility: 2 })] });
      }
      return url.searchParams.get("page") === "2"
        ? fakeResponse({ folders: [folder(200)] })
        : fakeResponse({
            folders: [
              folder(1, { name: "VPN" }),
              folder(2, { visibility: 3 }),
              folder(4, { visibility: 4, department_ids: [5] }),
              folder(5, { visibility: 5, group_ids: [1] }),
              folder(6, { visibility: 6, requester_group_ids: [1] }),
              folder(7, { visibility: undefined }),
              folder(8, { deleted: true }),
              folder(9, { visibility: 2, applicable_to_workspace_ids: [2, 3] }),
              // Fills the page: the next one must be asked for even without a link header.
              ...Array.from({ length: 92 }, (_, i) => folder(100 + i, { visibility: 3 })),
            ],
          });
    });
    const { scopes } = await freshserviceConnector(http.client).discoverScopes({ connection });

    expect(scopes).toEqual([
      { id: "folder:1", label: "IT / VPN", kind: "folder", parentId: null, metadata: { folderId: "1" } },
      { id: "folder:200", label: "IT / Folder 200", kind: "folder", parentId: null, metadata: { folderId: "200" } },
      { id: "folder:30", label: "HR / Leave (logged-in users only)", kind: "folder", parentId: null, metadata: { folderId: "30" } },
    ]);
    expect(http.requests[0].url.searchParams.get("workspace_id")).toBe("0");
    expect(http.requests[0].headers.authorization).toBe(
      `Basic ${Buffer.from("key:X").toString("base64")}`
    );
    expect(http.requests.every(({ url }) => url.origin === SITE)).toBe(true);
  });

  it("drops the workspace filter for an account that refuses it", async () => {
    const http = fakeHttpClient(({ url }) => {
      if (url.pathname.endsWith("/categories")) {
        return url.searchParams.has("workspace_id")
          ? fakeResponse({ description: "Validation failed" }, 400)
          : fakeResponse({ categories: [{ id: 2, name: "IT" }] });
      }
      return fakeResponse({ folders: [folder(1)] });
    });
    const { scopes } = await freshserviceConnector(http.client).discoverScopes({ connection });
    expect(scopes.map(({ id }) => id)).toEqual(["folder:1"]);
  });
});

describe("freshservice sync", () => {
  it("imports published articles and skips everything else", async () => {
    const { result } = sync(
      site({
        folders: [folder(1)],
        articles: {
          1: [
            article(10),
            article(11, { status: 1 }),
            article(12, { status: 3 }),
            article(13, { deleted: true }),
            article(14, { description: "", url: "https://example.com/guide" }),
            article(15, { description: "<p> </p>" }),
          ],
        },
      }),
      [1]
    );
    const outcome = await result;
    expect(outcome.artifacts).toEqual([
      {
        remoteId: "10",
        title: "Article 10",
        text: expect.stringMatching(/^Body of 10 & more\.$/),
        canonicalUrl: `${SITE}/support/solutions/articles/10`,
        revision: "2026-12-16T12:07:54Z",
        updatedAt: "2026-12-16T12:07:54Z",
        metadata: { folderId: "1", articleType: "permanent" },
      },
    ]);
    expect(outcome.skipped).toEqual([
      { remoteId: "11", reason: "article_not_published" },
      { remoteId: "12", reason: "article_not_published" },
      { remoteId: "13", reason: "article_not_published" },
      { remoteId: "14", reason: "external_article" },
      { remoteId: "15", reason: "empty_article_content" },
    ]);
    expect(outcome.completeSnapshotStartedAt).toBe("2026-12-26T00:00:00.000Z");
    expect(outcome.continuationRequired).toBe(false);
    expect(outcome.refreshedCredentials).toBeUndefined();
    expect(outcome.metrics?.providerCalls).toBe(3);
  });

  it("reports an unchanged article, but not one that was unpublished", async () => {
    const known = { revision: "2026-12-16T12:07:54Z", contentHash: "x" };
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

  it("resumes bounded claims through folders and sub-folders without loss or repeats", async () => {
    const range = (from: number, count: number) =>
      Array.from({ length: count }, (_, i) => article(from + i));
    const handler = site({
      folders: [folder(1), folder(2, { visibility: undefined }), folder(3), folder(4), folder(5)],
      // 3 sits under 1 and is selected too, so 4 is reached through 3 only.
      subFolders: {
        1: [
          { id: 4, ancestry: "1/3" },
          { id: 3, ancestry: "1" },
          { id: 2, ancestry: "1" },
        ],
        3: [{ id: 4, ancestry: "1/3" }],
      },
      articles: {
        1: range(1000, 130),
        2: range(2000, 45),
        3: range(3000, 20),
        4: range(4000, 3),
        5: range(5000, 41),
      },
    });
    const seen: string[] = [];
    let checkpoint: Record<string, unknown> = {};
    let outcome: ApplicationConnectorResult;
    let claims = 0;
    do {
      const run = sync(handler, [1, 3, 5], checkpoint);
      outcome = await run.result;
      claims += 1;
      expect(run.requests.length).toBeLessThanOrEqual(20);
      expect(outcome.artifacts.length).toBeLessThanOrEqual(100);
      if (outcome.continuationRequired) {
        expect(outcome.completeSnapshotStartedAt).toBeUndefined();
      }
      seen.push(...outcome.artifacts.map(({ remoteId }) => remoteId));
      checkpoint = JSON.parse(JSON.stringify(outcome.checkpoint));
    } while (outcome.continuationRequired && claims < 20);

    expect(claims).toBeGreaterThan(2);
    expect(seen).toHaveLength(239);
    expect(new Set(seen).size).toBe(239);
    expect(outcome.completeSnapshotStartedAt).toBe("2026-12-26T00:00:00.000Z");
    // The next daily run starts a scan of its own.
    expect(checkpoint).toEqual({ syncedAt: expect.any(String) });
  });

  it("continues with the next folder when the one it stopped in is gone", async () => {
    const outcome = await sync(
      site({
        folders: [folder(1), folder(5)],
        subFolders: { 1: [{ id: 5, ancestry: "1" }] },
        articles: { 1: [article(10)], 5: [article(50)] },
      }),
      [1],
      { scanStartedAt: "2026-12-25T00:00:00.000Z", scopeIndex: 0, folderId: "4", page: 3 }
    ).result;
    expect(outcome.artifacts.map(({ remoteId }) => remoteId)).toEqual(["50"]);
    expect(outcome.completeSnapshotStartedAt).toBe("2026-12-25T00:00:00.000Z");
  });

  it("reads nothing from a folder that is now restricted, trashed, deleted or refused", async () => {
    const handler = site({
      folders: [
        folder(1, { visibility: 3 }),
        folder(2, { deleted: true }),
        folder(5),
        folder(6, { visibility: 5 }),
      ],
      subFolders: { 5: [{ id: 6, ancestry: "5" }] },
      articles: { 1: [article(10)], 2: [article(20)], 5: [article(50)], 6: [article(60)] },
    });
    const run = sync(
      (request) =>
        request.url.pathname.endsWith("/folders/4")
          ? fakeResponse({ code: "folder_access_denied" }, 403)
          : handler(request),
      [1, 2, 3, 4, 5]
    );
    let outcome = await run.result;
    const skipped = [...(outcome.skipped ?? [])];
    const artifacts = [...outcome.artifacts];
    while (outcome.continuationRequired) {
      outcome = await sync(handler, [1, 2, 3, 4, 5], outcome.checkpoint).result;
      skipped.push(...(outcome.skipped ?? []));
      artifacts.push(...outcome.artifacts);
    }
    expect(artifacts.map(({ remoteId }) => remoteId)).toEqual(["50"]);
    expect(skipped).toEqual([
      { remoteId: "folder:1", reason: "folder_not_readable_by_every_requester" },
      { remoteId: "folder:2", reason: "folder_not_readable_by_every_requester" },
      { remoteId: "folder:3", reason: "folder_not_available" },
      { remoteId: "folder:4", reason: "folder_not_available" },
      { remoteId: "folder:6", reason: "folder_not_readable_by_every_requester" },
    ]);
    expect(outcome.completeSnapshotStartedAt).toBeDefined();
  });

  it("lets a rate limit, a rejected key and a server error fail the claim", async () => {
    await expect(
      sync(() => fakeResponse("", 429, { "retry-after": "26" }), [1]).result
    ).rejects.toMatchObject({ retryAfterMs: 26_000 } satisfies Partial<ApplicationRateLimitError>);
    await expect(sync(() => fakeResponse("", 401), [1]).result).rejects.toBeInstanceOf(
      ApplicationAuthorizationError
    );
    await expect(sync(() => fakeResponse("", 500), [1]).result).rejects.toThrow("HTTP 500");
  });
});
