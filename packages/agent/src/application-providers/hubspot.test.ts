import { describe, expect, it } from "vitest";
import type { SelectedApplicationScope } from "@agent-hub/core";
import type { ApplicationConnectorResult } from "../application-connectors";
import type { ApplicationHttpResponse } from "../application-provider-http";
import { hubSpotConnector } from "./hubspot";
import {
  fakeConnection,
  fakeHttpClient,
  fakeImport,
  fakeResponse,
  type FakeRequest,
} from "./testing";

const START = "2026-12-01T00:00:00.000Z";
const connection = fakeConnection("hubspot");
const POSTS = "/cms/blogs/2026-09/posts";
const SITE = "/cms/pages/2026-09/site-pages";
const LANDING = "/cms/pages/2026-09/landing-pages";
const BLOGS = "/cms/blog-settings/2026-09/settings";

const scope = (id: string): SelectedApplicationScope => ({ id, label: id, kind: "site", metadata: {} });

function post(id: number, extra: Record<string, unknown> = {}) {
  return {
    id: String(id),
    slug: `blog/post-${id}`,
    contentGroupId: "7",
    state: "PUBLISHED",
    currentState: "PUBLISHED",
    currentlyPublished: true,
    archivedInDashboard: false,
    abStatus: "master",
    name: `Post ${id}`,
    htmlTitle: `Post ${id} | Acme Blog`,
    authorName: "John Doe",
    language: "en",
    postBody: `<p>Body ${id}</p>`,
    publicAccessRules: [],
    publicAccessRulesEnabled: false,
    createdAt: "2024-01-15T10:30:00.000Z",
    updatedAt: "2024-01-15T14:45:00.000Z",
    publishDate: "2024-01-15T12:00:00.000Z",
    url: `https://www.example.com/blog/post-${id}`,
    ...extra,
  };
}

const richText = (html: string) => ({
  type: "custom_widget",
  cells: [],
  rows: [],
  name: "dnd_area-module-3",
  params: {
    child_css: {},
    css_class: "dnd-module",
    html,
    path: "@hubspot/rich_text",
    smart_objects: [{ html: "<p>Only for one segment</p>" }],
  },
});

function sitePage(id: number, extra: Record<string, unknown> = {}) {
  return {
    ...post(id, { contentGroupId: undefined, postBody: undefined, currentlyPublished: undefined }),
    name: "internal name",
    htmlTitle: `Page ${id}`,
    published: true,
    state: "PUBLISHED_OR_SCHEDULED",
    url: `https://www.example.com/page-${id}`,
    layoutSections: {
      dnd_area: {
        label: "Main section",
        cells: [],
        params: {},
        rows: [{ "0": richText(`<h2>Section ${id}</h2>`) }],
      },
    },
    widgets: {},
    widgetContainers: {},
    ...extra,
  };
}

function page(results: unknown[], after?: string, total = results.length) {
  return fakeResponse({
    total,
    results,
    ...(after ? { paging: { next: { after, link: `https://api.hubspot.com/x?after=${after}` } } } : {}),
  });
}

const blog = (extra: Record<string, unknown> = {}) => ({
  id: "7",
  name: "Company Blog",
  absoluteUrl: "https://www.example.com/blog",
  language: "en",
  publicAccessRulesEnabled: false,
  ...extra,
});

/** An account whose one blog is `blog()` and whose lists are answered by `lists`. */
function account(lists: (request: FakeRequest) => ApplicationHttpResponse, settings = blog()) {
  return fakeHttpClient((request) =>
    request.url.pathname.startsWith(`${BLOGS}/`) ? fakeResponse(settings) : lists(request)
  );
}

function sync(
  http: ReturnType<typeof fakeHttpClient>,
  ids: string[],
  options: {
    checkpoint?: Record<string, unknown>;
    known?: Record<string, { revision: string | null; contentHash: string }>;
  } = {}
) {
  return hubSpotConnector(http.client).synchronize({
    connection,
    applicationImport: fakeImport(ids.map(scope), options.checkpoint),
    syncStartedAt: START,
    knownArtifacts: options.known ?? {},
  });
}

describe("hubspot discovery", () => {
  it("offers public blogs and the domains that serve pages, across list pages", async () => {
    const { client, requests } = fakeHttpClient(({ url }) => {
      if (url.pathname === BLOGS) {
        return url.searchParams.get("after")
          ? page([blog({ id: "8", language: "es" }), blog({ id: "9", publicAccessRulesEnabled: true })])
          : page([blog()], "Mg%3D%3D");
      }
      return page([
        { id: "1", domain: "www.example.com", isUsedForSitePage: true, isUsedForLandingPage: true },
        { id: "2", domain: "go.example.com", isUsedForSitePage: false, isUsedForLandingPage: true },
        { id: "3", domain: "mail.example.com", isUsedForEmail: true },
      ]);
    });
    const { scopes } = await hubSpotConnector(client).discoverScopes({ connection });
    expect(scopes.map(({ id, label }) => [id, label])).toEqual([
      ["blog:7", "Blog / Company Blog (en)"],
      ["blog:8", "Blog / Company Blog (es)"],
      ["site:www.example.com", "Website pages / www.example.com"],
      ["landing:www.example.com", "Landing pages / www.example.com"],
      ["landing:go.example.com", "Landing pages / go.example.com"],
    ]);
    // The cursor arrives percent-encoded and must not be encoded twice.
    expect(requests[1].url.search).toBe("?limit=100&after=Mg%3D%3D");
    expect(new Set(requests.map(({ url }) => url.hostname))).toEqual(new Set(["api.hubapi.com"]));
  });
});

describe("hubspot sync", () => {
  it("imports the posts of a selected blog", async () => {
    const http = account(() => page([post(1, { postBody: "<p>Hi {{cta('x')}}there</p>" })]));
    const result = await sync(http, ["blog:7"]);
    expect(result.artifacts).toEqual([
      {
        remoteId: "post:1",
        title: "Post 1",
        text: "Hi there",
        canonicalUrl: "https://www.example.com/blog/post-1",
        revision: "2024-01-15T14:45:00.000Z",
        updatedAt: "2024-01-15T14:45:00.000Z",
        metadata: { contentId: "1", language: "en", blogId: "7" },
      },
    ]);
    expect(result).toMatchObject({
      checkpoint: {},
      continuationRequired: false,
      completeSnapshotStartedAt: START,
    });
    const list = http.requests.at(-1)!;
    expect(list.url.pathname).toBe(POSTS);
    expect(Object.fromEntries(list.url.searchParams)).toEqual({
      contentGroupId__eq: "7",
      sort: "createdAt",
      limit: "20",
    });
    expect(list.headers.authorization).toBe("Bearer token");
  });

  it("reads a page's visible module text, in layout order, on the selected domains only", async () => {
    const layoutSections = {
      dnd_area: {
        label: "Main section",
        params: {},
        cells: [],
        rows: [
          { "0": richText("<h2>About</h2><script>track()</script>") },
          {
            "0": { cells: [], params: {}, rows: [{ "0": richText("<p>Left</p>") }], w: 6 },
            "6": {
              params: {
                content: { content: "<h3>Service</h3>" },
                heading_text: "Plain heading",
                button_text: "Book",
                styles: { spacing: { css: "margin: 1px" } },
                intro_copy: "<p>Custom field</p>",
              },
            },
          },
        ],
      },
    };
    const http = account(({ url }) =>
      url.pathname === SITE
        ? page([
            sitePage(1, {
              layoutSections,
              widgets: { module_1: { label: "FAQ", body: { value: "From a widget" } } },
            }),
            sitePage(2, { url: "https://other.example.com/page-2" }),
          ])
        : page([sitePage(3, { url: "https://go.example.com/page-3" })])
    );
    const result = await sync(http, [
      "site:www.example.com",
      "landing:go.example.com",
      "site:docs.example.com",
    ]);
    expect(result.artifacts.map(({ remoteId, title }) => [remoteId, title])).toEqual([
      ["page:1", "Page 1"],
      ["page:3", "Page 3"],
    ]);
    expect(result.artifacts[0].text.replace(/[#\s]+/g, " ").trim()).toBe(
      "About Left Service Plain heading Custom field From a widget"
    );
    expect(result.artifacts[1].canonicalUrl).toBe("https://go.example.com/page-3");
    // Two domains of one page kind are one scan.
    expect(http.requests.map(({ url }) => url.pathname)).toEqual([SITE, LANDING]);
  });

  it.each([
    ["not_published", { currentState: "DRAFT", state: "DRAFT", currentlyPublished: false }],
    ["not_published", { currentState: undefined, state: undefined }],
    ["not_published", { currentlyPublished: false }],
    ["scheduled", { currentState: "SCHEDULED" }],
    ["scheduled", { currentState: "PUBLISHED_OR_SCHEDULED", publishDate: "2999-01-01T00:00:00Z" }],
    ["scheduled", { publishDate: undefined }],
    ["archived", { archivedInDashboard: true }],
    ["password_protected", { password: "hunter2" }],
    ["restricted_audience", { publicAccessRulesEnabled: true }],
    ["audience_not_stated", { publicAccessRulesEnabled: undefined }],
    ["expired", { pageRedirected: true }],
    ["expired", { pageExpiryEnabled: true, pageExpiryDate: 1_700_000_000_000 }],
    ["ab_test_variant", { currentState: "PUBLISHED_AB_VARIANT" }],
    ["ab_test_variant", { abStatus: "mab_variant" }],
    ["empty_content", { postBody: "<p> </p>" }],
  ])("skips an item as %s for %j, even when it was imported before", async (reason, extra) => {
    const known = { "post:1": { revision: "2024-01-15T14:45:00.000Z", contentHash: "h" } };
    const result = await sync(account(() => page([post(1, extra)])), ["blog:7"], {
      // Emptied content comes with a new revision; the audience can change without one.
      known: reason === "empty_content" ? {} : known,
    });
    expect(result.artifacts).toEqual([]);
    expect(result.unchangedRemoteIds).toEqual([]);
    expect(result.skipped).toEqual([{ remoteId: "post:1", reason }]);
  });

  it("reports an unchanged item and imports one with a new revision", async () => {
    const known = { revision: "2024-01-15T14:45:00.000Z", contentHash: "h" };
    const http = account(() => page([post(1), post(2, { updatedAt: "2026-01-01T00:00:00.000Z" })]));
    const result = await sync(http, ["blog:7"], { known: { "post:1": known, "post:2": known } });
    expect(result.unchangedRemoteIds).toEqual(["post:1"]);
    expect(result.artifacts.map((item) => item.remoteId)).toEqual(["post:2"]);
  });

  async function run(http: ReturnType<typeof fakeHttpClient>, ids: string[]) {
    const claims: ApplicationConnectorResult[] = [];
    let checkpoint: Record<string, unknown> = {};
    do {
      claims.push(await sync(http, ids, { checkpoint }));
      checkpoint = JSON.parse(JSON.stringify(claims.at(-1)!.checkpoint));
    } while (claims.at(-1)!.continuationRequired && claims.length < 10);
    return claims;
  }

  /** Seven pages of one post, then one site page. `total` answers each page. */
  const long = (total: (index: number) => number) =>
    account(({ url }) => {
      if (url.pathname === SITE) return page([sitePage(8)]);
      const index = Number(url.searchParams.get("after")?.replace("=", "") ?? 1);
      return page([post(index)], index < 7 ? `${index + 1}%3D` : undefined, total(index));
    });

  it("resumes across claims until every page of every selection is read once", async () => {
    const claims = await run(long(() => 7), ["blog:7", "site:www.example.com"]);
    expect(claims).toHaveLength(2);
    expect(claims[0].checkpoint).toEqual({
      feedIndex: 0,
      cursor: "6=",
      feedTotal: 7,
      shifted: false,
      scanStartedAt: START,
    });
    expect(claims[0].completeSnapshotStartedAt).toBeUndefined();
    expect(claims[1].completeSnapshotStartedAt).toBe(START);
    expect(claims.flatMap((claim) => claim.artifacts.map((item) => item.remoteId))).toEqual([
      ...[1, 2, 3, 4, 5, 6, 7].map((id) => `post:${id}`),
      "page:8",
    ]);
  });

  it("declares no complete snapshot when a deletion shifted the offsets under the scan", async () => {
    const claims = await run(long((index) => (index > 5 ? 6 : 7)), ["blog:7"]);
    expect(claims.at(-1)).toMatchObject({ continuationRequired: false, checkpoint: {} });
    expect(claims.at(-1)!.completeSnapshotStartedAt).toBeUndefined();
  });

  it("drops a blog that was deleted or made private, and reads the rest", async () => {
    const pages = () => page([sitePage(1)]);
    const gone = fakeHttpClient(({ url }) =>
      url.pathname.startsWith(BLOGS) ? fakeResponse({ status: "error" }, 404) : pages()
    );
    const gated = account(pages, blog({ publicAccessRulesEnabled: true }));
    for (const http of [gone, gated]) {
      const result = await sync(http, ["blog:7", "site:www.example.com"]);
      expect(result.artifacts.map((item) => item.remoteId)).toEqual(["page:1"]);
      expect(result.completeSnapshotStartedAt).toBe(START);
      expect(http.requests.map(({ url }) => url.pathname)).not.toContain(POSTS);
    }
  });

  it("throws rather than emptying the import", async () => {
    await expect(sync(account(() => fakeResponse({})), ["blog:7"])).rejects.toThrow("no results list");
    await expect(sync(account(() => fakeResponse({}, 404)), ["blog:7"])).rejects.toThrow("HTTP 404");
    // A 403 is a missing scope, which hides every blog and not just this one.
    await expect(
      sync(fakeHttpClient(() => fakeResponse({ category: "MISSING_SCOPES" }, 403)), ["blog:7"])
    ).rejects.toThrow("refused access");
    await expect(
      sync(account(() => fakeResponse({}, 429, { "retry-after": "5" })), ["blog:7"])
    ).rejects.toMatchObject({ retryAfterMs: 5000 });
  });
});

describe("hubspot tokens", () => {
  const expired = fakeConnection("hubspot", {
    expiresAt: "2020-01-01T00:00:00.000Z",
    refreshToken: "na1-refresh",
    clientId: "client",
    clientSecret: "secret",
  });
  const form = (request: FakeRequest) => Object.fromEntries(new URLSearchParams(request.body));

  it("refreshes with everything in the body", async () => {
    const { client, requests } = fakeHttpClient(({ url }) =>
      url.pathname === "/oauth/2026-09/token"
        ? fakeResponse({ token_type: "bearer", refresh_token: "na1-refresh", access_token: "new", expires_in: 1800 })
        : page([])
    );
    const result = await hubSpotConnector(client).discoverScopes({ connection: expired });
    expect(requests[0].url.toString()).toBe("https://api.hubapi.com/oauth/2026-09/token");
    expect(form(requests[0])).toEqual({
      grant_type: "refresh_token",
      refresh_token: "na1-refresh",
      client_id: "client",
      client_secret: "secret",
    });
    expect(requests[1].headers.authorization).toBe("Bearer new");
    expect(result.refreshedCredentials).toMatchObject({ accessToken: "new" });
  });

  it("revokes the refresh token, and accepts one already revoked", async () => {
    const { client, requests } = fakeHttpClient(() => fakeResponse("", 400));
    await hubSpotConnector(client).revoke!({ connection: expired });
    expect(requests[0].url.toString()).toBe("https://api.hubapi.com/oauth/2026-09/token/revoke");
    expect(form(requests[0])).toEqual({
      client_id: "client",
      client_secret: "secret",
      token: "na1-refresh",
      token_type_hint: "refresh_token",
    });
    await expect(
      hubSpotConnector(fakeHttpClient(() => fakeResponse("", 500)).client).revoke!({ connection: expired })
    ).rejects.toThrow("HTTP 500");
  });
});
