import { describe, expect, it } from "vitest";
import type { SelectedApplicationScope } from "@agent-hub/core";
import type { ApplicationConnectorResult } from "../application-connectors";
import type { ApplicationHttpResponse } from "../application-provider-http";
import { intercomConnector } from "./intercom";
import {
  fakeConnection,
  fakeHttpClient,
  fakeImport,
  fakeResponse,
  type FakeRequest,
} from "./testing";

const connection = fakeConnection("intercom", {
  expiresAt: undefined,
  baseUrl: "https://api.eu.intercom.io",
});
const STARTED = "2026-12-01T00:00:00.000Z";
const T0 = 1734537283;

const scope = (id: string): SelectedApplicationScope => ({
  id: `collection:${id}`,
  label: id,
  kind: "category",
  metadata: {},
});

function helpCenter(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    workspace_id: "hfi1bx4l",
    identifier: `hc-${id}`,
    website_turned_on: true,
    display_name: `Center ${id}`,
    url: "https://help.acme.example",
    custom_domain: "help.acme.example",
    default: true,
    locales: ["en", "fr"],
    ...extra,
  };
}

function collection(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    type: "collection",
    workspace_id: "hfi1bx4l",
    name: `Collection ${id}`,
    parent_id: null,
    help_center_id: 79,
    ...extra,
  };
}

function article(id: number, extra: Record<string, unknown> = {}) {
  return {
    id: String(id),
    type: "article",
    workspace_id: "hfi1bx4l",
    parent_ids: [159],
    help_center_audience: "everyone",
    title: `Article ${id}`,
    description: "",
    body: `<h1>Head</h1><p>Body ${id}</p>`,
    body_markdown: `# Head\n\nBody ${id}\n`,
    author_id: 991267492,
    state: "published",
    created_at: T0,
    updated_at: T0 - id,
    url: `https://help.acme.example/en/articles/${id}-article`,
    audience_ids: [],
    has_unpublished_changes: false,
    ...extra,
  };
}

function paged(items: unknown[], request: FakeRequest) {
  const page = Number(request.url.searchParams.get("page"));
  const perPage = Number(request.url.searchParams.get("per_page"));
  return fakeResponse({
    type: "list",
    data: items.slice((page - 1) * perPage, page * perPage),
    total_count: items.length,
    pages: {
      type: "pages",
      page,
      per_page: perPage,
      total_pages: Math.max(1, Math.ceil(items.length / perPage)),
    },
  });
}

/** A workspace; `articles` is read again on every request, so a test may change it. */
function workspace(options: {
  helpCenters?: unknown[];
  collections?: unknown[];
  articles?: () => unknown[];
  onArticles?: (request: FakeRequest) => ApplicationHttpResponse | undefined;
}) {
  return fakeHttpClient((request) => {
    switch (request.url.pathname) {
      case "/help_center/help_centers":
        return fakeResponse({ type: "list", data: options.helpCenters ?? [helpCenter("79")] });
      case "/help_center/collections":
        return paged(options.collections ?? [collection("159")], request);
      case "/articles":
        return options.onArticles?.(request) ?? paged(options.articles?.() ?? [], request);
      default:
        return fakeResponse({ type: "error.list" }, 404);
    }
  });
}

function sync(
  http: ReturnType<typeof fakeHttpClient>,
  options: {
    scopes?: SelectedApplicationScope[];
    checkpoint?: Record<string, unknown>;
    known?: Record<string, { revision: string | null; contentHash: string }>;
  } = {}
) {
  return intercomConnector(http.client).synchronize({
    connection,
    applicationImport: fakeImport(options.scopes ?? [scope("159")], options.checkpoint),
    syncStartedAt: STARTED,
    knownArtifacts: options.known ?? {},
  });
}

async function syncToEnd(
  http: ReturnType<typeof fakeHttpClient>,
  betweenClaims?: (claim: number) => void
) {
  const claims: ApplicationConnectorResult[] = [];
  let checkpoint: Record<string, unknown> = {};
  do {
    const result = await sync(http, { checkpoint });
    claims.push(result);
    checkpoint = JSON.parse(JSON.stringify(result.checkpoint));
    betweenClaims?.(claims.length);
  } while (claims.at(-1)!.continuationRequired && claims.length < 20);
  return { claims, ids: claims.flatMap((claim) => claim.artifacts.map((item) => item.remoteId)) };
}

const range = (count: number) => Array.from({ length: count }, (_, index) => article(index + 1));
const pagesRead = (http: ReturnType<typeof fakeHttpClient>) =>
  http.requests
    .filter(({ url }) => url.pathname === "/articles")
    .map(({ url }) => Number(url.searchParams.get("page")));

describe("intercom discovery", () => {
  it("lists nested collections across pages, only from help centers that are on", async () => {
    const filler = Array.from({ length: 150 }, (_, index) => collection(`9${index}`));
    const { client, requests } = workspace({
      helpCenters: [
        helpCenter("79"),
        helpCenter("80", { display_name: "Partners" }),
        helpCenter("81", { website_turned_on: false }),
      ],
      collections: [
        collection("160", { name: "Setup", parent_id: "159", help_center_id: null }),
        ...filler,
        collection("159", { name: "Start" }),
        collection("200", { name: "Resale", help_center_id: 80 }),
        collection("300", { help_center_id: 81 }),
        collection("301", { parent_id: "300", help_center_id: null }),
      ],
    });

    const { scopes } = await intercomConnector(client).discoverScopes({ connection });

    expect(scopes).toHaveLength(153);
    expect(scopes[0]).toEqual({
      id: "collection:160",
      label: "Center 79 / Start / Setup",
      kind: "category",
      parentId: "collection:159",
      metadata: {},
    });
    expect(scopes.at(-1)).toMatchObject({ label: "Partners / Resale", parentId: null });
    expect(new Set(requests.map(({ url }) => url.origin))).toEqual(
      new Set(["https://api.eu.intercom.io"])
    );
    expect(requests[0].headers).toMatchObject({
      authorization: "Bearer token",
      "intercom-version": "2.19",
    });
  });

  it("refuses a base address outside Intercom", async () => {
    const { client, requests } = workspace({});
    await expect(
      intercomConnector(client).discoverScopes({
        connection: fakeConnection("intercom", { baseUrl: "https://intercom.io.evil.example" }),
      })
    ).rejects.toThrow("untrusted");
    expect(requests).toEqual([]);
  });
});

describe("intercom synchronization", () => {
  it("imports the articles under a selected collection and its children, once each", async () => {
    const http = workspace({
      collections: [
        collection("159"),
        collection("160", { parent_id: "159", help_center_id: null }),
        collection("170"),
      ],
      articles: () => [
        article(1, { parent_ids: [159, 160] }),
        article(2, { parent_ids: [160] }),
        article(3, { parent_ids: [170] }),
        article(4, { parent_ids: [] }),
      ],
    });

    const result = await sync(http, { scopes: [scope("159"), scope("160"), scope("999")] });

    expect(result.artifacts.map((item) => item.remoteId)).toEqual(["article:1", "article:2"]);
    expect(result.artifacts[0]).toEqual({
      remoteId: "article:1",
      title: "Article 1",
      text: "Head Body 1",
      canonicalUrl: "https://help.acme.example/en/articles/1-article",
      revision: expect.stringMatching(/^[0-9a-f]{64}$/),
      updatedAt: new Date((T0 - 1) * 1000).toISOString(),
      metadata: { articleId: "1", locale: null },
    });
    expect(result).toMatchObject({
      skipped: [{ remoteId: "collection:999", reason: "collection_not_available" }],
      checkpoint: {},
      continuationRequired: false,
      completeSnapshotStartedAt: STARTED,
      metrics: { providerCalls: 3 },
    });
  });

  it("imports each published translation in a language the help center offers", async () => {
    const content = (locale: string, extra: Record<string, unknown> = {}) => ({
      type: "article_content",
      title: `Title ${locale}`,
      body: `<p>Body ${locale}</p>`,
      state: "published",
      updated_at: T0,
      url: `https://help.acme.example/${locale}/articles/1`,
      audience_ids: [],
      ...extra,
    });
    const result = await sync(
      workspace({
        helpCenters: [helpCenter("79", { locales: ["en", "fr", "it", "es"] })],
        articles: () => [
          article(1, {
            default_locale: "en",
            audience_ids: undefined,
            translated_content: {
              type: "article_translated_content",
              en: content("en"),
              fr: content("fr"),
              it: content("it", { state: "draft" }),
              es: content("es", { audience_ids: [7] }),
              de: content("de"),
              ja: null,
            },
          }),
        ],
      })
    );

    expect(result.artifacts.map((item) => [item.remoteId, item.title, item.text])).toEqual([
      ["article:1:en", "Title en", "Body en"],
      ["article:1:fr", "Title fr", "Body fr"],
    ]);
    expect(result.skipped).toEqual([
      { remoteId: "article:1:it", reason: "draft" },
      { remoteId: "article:1:es", reason: "restricted_audience" },
      { remoteId: "article:1:de", reason: "locale_disabled" },
    ]);
  });

  it.each([
    ["all_users", "restricted_audience"],
    ["all_visitors", "restricted_audience"],
    ["restricted", "restricted_audience"],
    [undefined, "restricted_audience"],
    [null, null],
    ["everyone", null],
  ])("treats help center audience %s as %s", async (audience, reason) => {
    const result = await sync(
      workspace({ articles: () => [article(1, { help_center_audience: audience })] })
    );
    expect(result.skipped).toEqual(reason ? [{ remoteId: "article:1", reason }] : []);
    expect(result.artifacts).toHaveLength(reason ? 0 : 1);
  });

  it("skips drafts, empty bodies and articles targeted at an audience", async () => {
    const result = await sync(
      workspace({
        articles: () => [
          article(1, { state: "draft", url: null }),
          article(2, { body: "<p></p>" }),
          article(3, { audience_ids: [1, 2] }),
        ],
      })
    );
    expect(result.artifacts).toEqual([]);
    expect(result.skipped!.map((item) => item.reason)).toEqual([
      "draft",
      "empty_article_content",
      "restricted_audience",
    ]);
  });

  it("reports an article as unchanged until its title or text changes", async () => {
    const first = await sync(workspace({ articles: () => [article(1), article(2)] }));
    const known = Object.fromEntries(
      first.artifacts.map((item) => [item.remoteId, { revision: item.revision, contentHash: "" }])
    );
    const second = await sync(
      workspace({ articles: () => [article(1), article(2, { title: "Renamed" })] }),
      { known }
    );
    expect(second.unchangedRemoteIds).toEqual(["article:1"]);
    expect(second.artifacts.map((item) => item.title)).toEqual(["Renamed"]);
  });

  it("removes everything of a help center that was switched off", async () => {
    const result = await sync(
      workspace({
        helpCenters: [helpCenter("79", { website_turned_on: false })],
        articles: () => [article(1)],
      })
    );
    expect(result).toMatchObject({ artifacts: [], completeSnapshotStartedAt: STARTED });
  });

  it("resumes a bounded claim to the end with nothing lost or repeated", async () => {
    const all = range(160);
    const http = workspace({ articles: () => all });
    const { claims, ids } = await syncToEnd(http);

    expect(claims[0].checkpoint).toEqual({
      page: 6,
      total: 160,
      newest: T0 - 1,
      rechecking: false,
      scanStartedAt: STARTED,
    });
    expect(claims[0].completeSnapshotStartedAt).toBeUndefined();
    expect(claims[1].completeSnapshotStartedAt).toBe(STARTED);
    expect(pagesRead(http)).toEqual([1, 2, 3, 4, 5, 6, 7, 1]);
    expect(new Set(ids).size).toBe(160);
  });

  it("goes back for articles that moved up when others were deleted", async () => {
    let all = range(160);
    const { ids } = await syncToEnd(workspace({ articles: () => all }), (claim) => {
      if (claim === 1) all = all.slice(30);
    });
    expect(new Set(ids).size).toBe(160);
  });

  it("reads again an unread article that was updated and jumped to the first page", async () => {
    let all = range(160);
    const { claims } = await syncToEnd(workspace({ articles: () => all }), (claim) => {
      if (claim !== 1) return;
      all = [article(150, { updated_at: T0 + 5, title: "Moved" }), ...all.filter((a) => a.id !== "150")];
    });
    const seen = claims.flatMap((claim) => claim.artifacts).filter((a) => a.remoteId === "article:150");
    expect(seen.map((item) => item.title)).toEqual(["Moved"]);
  });

  it("starts the scan again when the page to resume from is refused", async () => {
    const http = workspace({
      articles: () => range(2),
      onArticles: ({ url }) =>
        url.searchParams.get("page") === "9" ? fakeResponse({ type: "error.list" }, 400) : undefined,
    });
    const result = await sync(http, { checkpoint: { page: 9, total: 210, scanStartedAt: "earlier" } });
    expect(result.artifacts).toHaveLength(2);
    expect(result.completeSnapshotStartedAt).toBe("earlier");
  });

  it.each([{ type: "list" }, { type: "list", data: [] }, { data: {}, total_count: 0 }])(
    "fails on an unexpected article list %j",
    async (body) => {
      await expect(sync(workspace({ onArticles: () => fakeResponse(body) }))).rejects.toThrow(
        "Intercom returned no"
      );
    }
  );

  it.each([401, 429, 500])("fails the run on HTTP %i", async (status) => {
    await expect(
      sync(workspace({ onArticles: () => fakeResponse({ type: "error.list" }, status) }))
    ).rejects.toThrow();
  });
});

describe("intercom revocation", () => {
  it.each([200, 401, 404])("uninstalls the app and accepts HTTP %i", async (status) => {
    const { client, requests } = fakeHttpClient(() => fakeResponse({}, status));
    await intercomConnector(client).revoke!({ connection });
    expect(requests[0]).toMatchObject({ method: "POST", headers: { authorization: "Bearer token" } });
    expect(requests[0].url.href).toBe("https://api.intercom.io/auth/uninstall");
  });

  it("reports an outage", async () => {
    const { client } = fakeHttpClient(() => fakeResponse({}, 503));
    await expect(intercomConnector(client).revoke!({ connection })).rejects.toThrow("503");
  });
});
