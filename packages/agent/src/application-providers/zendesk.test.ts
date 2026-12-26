import { describe, expect, it } from "vitest";
import type { SelectedApplicationScope } from "@agent-hub/core";
import type { ApplicationConnectorResult } from "../application-connectors";
import type { ApplicationHttpResponse } from "../application-provider-http";
import {
  fakeConnection,
  fakeHttpClient,
  fakeImport,
  fakeResponse,
  type FakeRequest,
} from "./testing";
import { zendeskConnector } from "./zendesk";

const BASE = "https://acme.zendesk.com";
const connection = fakeConnection("zendesk", { baseUrl: BASE });

function scope(id: string, baseUrl = BASE): SelectedApplicationScope {
  return { id, label: id, kind: "category", metadata: { baseUrl } };
}

function translation(articleId: number, extra: Record<string, unknown> = {}) {
  return {
    id: articleId * 10,
    html_url: `${BASE}/hc/en-us/articles/${articleId}-Title`,
    source_id: articleId,
    source_type: "Article",
    locale: "en-us",
    title: `Article ${articleId}`,
    body: `<p>Body ${articleId}</p>`,
    outdated: false,
    draft: false,
    hidden: false,
    updated_at: "2026-05-19T15:06:48Z",
    ...extra,
  };
}

function article(id: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    html_url: `${BASE}/hc/en-us/articles/${id}-Title`,
    draft: false,
    section_id: 7,
    title: `Article ${id}`,
    locale: "en-us",
    source_locale: "en-us",
    updated_at: "2026-05-19T15:06:48Z",
    user_segment_id: null,
    user_segment_ids: [],
    translations: [translation(id)],
    ...extra,
  };
}

function page(key: string, items: unknown[], after: string | null = null) {
  return fakeResponse({
    [key]: items,
    meta: { has_more: after !== null, after_cursor: after, before_cursor: null },
    links: { next: null, prev: null },
  });
}

const notFound = () => fakeResponse({ error: "RecordNotFound", description: "Not found" }, 404);

/** A help center whose article lists are answered by `articles`. */
function helpCenter(
  articles: (request: FakeRequest) => ApplicationHttpResponse,
  locales = ["en-us", "it"]
) {
  return fakeHttpClient((request) =>
    request.url.pathname === "/api/v2/help_center/locales"
      ? fakeResponse({ locales, default_locale: "en-us" })
      : articles(request)
  );
}

function sync(
  http: ReturnType<typeof fakeHttpClient>,
  scopes: SelectedApplicationScope[],
  options: {
    checkpoint?: Record<string, unknown>;
    known?: Record<string, { revision: string | null; contentHash: string }>;
  } = {}
) {
  return zendeskConnector(http.client).synchronize({
    connection,
    applicationImport: fakeImport(scopes, options.checkpoint),
    syncStartedAt: "2026-06-01T00:00:00.000Z",
    knownArtifacts: options.known ?? {},
  });
}

describe("zendesk discovery", () => {
  it("lists categories and nested sections of every readable brand", async () => {
    const { client, requests } = fakeHttpClient(({ url }) => {
      if (url.pathname === "/api/v2/brands") {
        const brand = { active: true, has_help_center: true, help_center_state: "enabled" };
        return url.searchParams.get("page[after]")
          ? page("brands", [
              { ...brand, id: 2, name: "Shop", subdomain: "acme-shop" },
              { ...brand, id: 3, name: "Closed", subdomain: "closed", help_center_state: "restricted" },
              { ...brand, id: 4, name: "None", subdomain: "none", has_help_center: false },
              { ...brand, id: 5, name: "Old", subdomain: "old", active: false },
              { ...brand, id: 6, name: "Evil", subdomain: "evil.example/x" },
            ])
          : page("brands", [{ ...brand, id: 1, name: "Acme", subdomain: "acme" }], "b2");
      }
      if (url.hostname === "acme-shop.zendesk.com") {
        return url.pathname.endsWith("/categories")
          ? page("categories", [{ id: 20, name: "Orders" }])
          : page("sections", []);
      }
      if (url.pathname.endsWith("/categories")) {
        return url.searchParams.get("page[after]")
          ? page("categories", [{ id: 11, name: "Billing" }])
          : page("categories", [{ id: 10, name: "Start" }], "c2");
      }
      return page("sections", [
        { id: 31, name: "Deep", category_id: 10, parent_section_id: 30 },
        { id: 30, name: "Setup", category_id: 10, parent_section_id: null },
      ]);
    });

    const { scopes } = await zendeskConnector(client).discoverScopes({ connection });

    expect(scopes.map(({ id, label, parentId }) => [id, label, parentId])).toEqual([
      ["category:10", "Acme / Start", null],
      ["category:11", "Acme / Billing", null],
      ["section:31", "Acme / Start / Setup / Deep", "section:30"],
      ["section:30", "Acme / Start / Setup", "category:10"],
      ["category:20", "Shop / Orders", null],
    ]);
    expect(scopes.at(-1)).toMatchObject({
      kind: "category",
      metadata: { baseUrl: "https://acme-shop.zendesk.com" },
    });
    expect(new Set(requests.map((request) => request.url.hostname))).toEqual(
      new Set(["acme.zendesk.com", "acme-shop.zendesk.com"])
    );
  });

  it("leaves the brand out of the label when there is only one", async () => {
    const { client } = fakeHttpClient(({ url }) => {
      if (url.pathname === "/api/v2/brands") {
        return page("brands", [
          { name: "Acme", subdomain: "acme", active: true, has_help_center: true, help_center_state: "enabled" },
        ]);
      }
      return url.pathname.endsWith("/categories")
        ? page("categories", [{ id: 10, name: "Start" }])
        : page("sections", [{ id: 30, name: "Setup", category_id: 10 }]);
    });
    const { scopes } = await zendeskConnector(client).discoverScopes({ connection });
    expect(scopes.map((option) => option.label)).toEqual(["Start", "Start / Setup"]);
  });
});

describe("zendesk sync", () => {
  it("imports one artifact per locale a reader can open", async () => {
    const http = helpCenter(() =>
      page("articles", [
        article(1, {
          translations: [
            translation(1),
            translation(1, {
              locale: "it",
              title: "Articolo 1",
              body: "<p>Testo</p>",
              // A host-mapped help center: not a Zendesk host, so rebuilt.
              html_url: "https://help.acme.example/hc/it/articles/1",
              updated_at: "2026-05-20T00:00:00Z",
            }),
            translation(1, { locale: "fr" }),
          ],
        }),
      ])
    );
    const result = await sync(http, [scope("section:7")]);

    expect(result.artifacts).toEqual([
      {
        remoteId: "article:1:en-us",
        title: "Article 1",
        text: "Body 1",
        canonicalUrl: `${BASE}/hc/en-us/articles/1-Title`,
        revision: "2026-05-19T15:06:48Z",
        updatedAt: "2026-05-19T15:06:48Z",
        metadata: { articleId: "1", locale: "en-us", sectionId: "7" },
      },
      expect.objectContaining({
        remoteId: "article:1:it",
        title: "Articolo 1",
        text: "Testo",
        canonicalUrl: `${BASE}/hc/it/articles/1`,
        revision: "2026-05-20T00:00:00Z",
      }),
    ]);
    expect(result.skipped).toEqual([{ remoteId: "article:1:fr", reason: "locale_disabled" }]);
    expect(result).toMatchObject({
      continuationRequired: false,
      completeSnapshotStartedAt: "2026-06-01T00:00:00.000Z",
      checkpoint: {},
    });
    const list = http.requests.at(-1)!;
    expect(list.url.pathname).toBe("/api/v2/help_center/sections/7/articles");
    expect(Object.fromEntries(list.url.searchParams)).toEqual({
      include: "translations",
      sort_by: "created_at",
      sort_order: "asc",
      "page[size]": "20",
    });
    expect(list.headers.authorization).toBe("Bearer token");
  });

  it("never imports an article that is not open to everyone", async () => {
    const http = helpCenter(() =>
      page("articles", [
        article(1, { user_segment_id: 12, user_segment_ids: [12] }),
        article(2, { user_segment_ids: [12, 13] }),
        article(3, { user_segment_id: undefined, user_segment_ids: undefined }),
        article(4, { user_segment_ids: undefined }),
      ])
    );
    const result = await sync(http, [scope("category:5")]);
    expect(result.artifacts.map((item) => item.remoteId)).toEqual(["article:4:en-us"]);
    expect(result.skipped).toEqual(
      [1, 2, 3].map((id) => ({
        remoteId: `article:${id}:en-us`,
        reason: "restricted_audience",
      }))
    );
  });

  it("skips drafts, hidden translations and empty bodies", async () => {
    const http = helpCenter(() =>
      page("articles", [
        article(1, { translations: [translation(1, { draft: true })] }),
        article(2, { translations: [translation(2, { hidden: true })] }),
        article(3, { translations: [translation(3, { body: "<p> </p>" })] }),
        article(4, { translations: [translation(4, { body: null })] }),
      ])
    );
    const result = await sync(http, [scope("category:5")]);
    expect(result.artifacts).toEqual([]);
    expect(result.skipped).toEqual([
      { remoteId: "article:1:en-us", reason: "draft" },
      { remoteId: "article:2:en-us", reason: "draft" },
      { remoteId: "article:3:en-us", reason: "empty_article_content" },
      { remoteId: "article:4:en-us", reason: "empty_article_content" },
    ]);
  });

  it("reports unchanged translations, and still removes one that became restricted", async () => {
    const http = helpCenter(() =>
      page("articles", [article(1), article(2, { user_segment_id: 12 })])
    );
    const known = { revision: "2026-05-19T15:06:48Z", contentHash: "hash" };
    const result = await sync(http, [scope("category:5")], {
      known: { "article:1:en-us": known, "article:2:en-us": known },
    });
    expect(result.artifacts).toEqual([]);
    expect(result.unchangedRemoteIds).toEqual(["article:1:en-us"]);
    expect(result.skipped).toEqual([
      { remoteId: "article:2:en-us", reason: "restricted_audience" },
    ]);
  });

  it("resumes across claims until every page of every scope is read once", async () => {
    // Category 5 has 7 pages of one article; section 7 overlaps its last one.
    const http = helpCenter(({ url }) => {
      if (url.pathname.includes("/sections/7/")) return page("articles", [article(7), article(8)]);
      const index = Number(url.searchParams.get("page[after]") ?? 1);
      return page("articles", [article(index)], index < 7 ? String(index + 1) : null);
    });
    const scopes = [scope("category:5"), scope("section:7")];
    const claims: ApplicationConnectorResult[] = [];
    let checkpoint: Record<string, unknown> = {};
    do {
      const result: ApplicationConnectorResult = await sync(http, scopes, { checkpoint });
      claims.push(result);
      checkpoint = JSON.parse(JSON.stringify(result.checkpoint));
    } while (claims.at(-1)!.continuationRequired && claims.length < 10);

    expect(claims).toHaveLength(2);
    expect(claims[0].checkpoint).toEqual({
      scopeIndex: 0,
      cursor: "6",
      scanStartedAt: "2026-06-01T00:00:00.000Z",
    });
    expect(claims[0].completeSnapshotStartedAt).toBeUndefined();
    expect(claims[1].completeSnapshotStartedAt).toBe("2026-06-01T00:00:00.000Z");
    expect(claims.flatMap((claim) => claim.artifacts.map((item) => item.remoteId))).toEqual(
      [1, 2, 3, 4, 5, 6, 7, 8].map((id) => `article:${id}:en-us`)
    );
  });

  it("ends a claim early once it holds enough changed content", async () => {
    const http = helpCenter(({ url }) => {
      const first = Number(url.searchParams.get("page[after]") ?? 1);
      return page(
        "articles",
        Array.from({ length: 20 }, (_, offset) =>
          article(first + offset, {
            translations: ["en-us", "it", "de"].map((locale) =>
              translation(first + offset, { locale })
            ),
          })
        ),
        String(first + 20)
      );
    }, ["en-us", "it", "de"]);
    const result = await sync(http, [scope("category:5")]);
    expect(result.artifacts).toHaveLength(120);
    expect(result).toMatchObject({ continuationRequired: true, checkpoint: { cursor: "41" } });
  });

  it("reads a deleted section as empty, so its articles disappear", async () => {
    const http = helpCenter(({ url }) =>
      url.pathname.includes("/sections/7/") ? notFound() : page("articles", [article(1)])
    );
    const result = await sync(http, [scope("section:7"), scope("category:5")]);
    expect(result.artifacts).toHaveLength(1);
    expect(result.completeSnapshotStartedAt).toBe("2026-06-01T00:00:00.000Z");
  });

  it("fails instead of emptying the import when the help center itself is gone", async () => {
    const http = fakeHttpClient(notFound);
    await expect(sync(http, [scope("section:7")])).rejects.toThrow("HTTP 404");
  });

  it("fails on an unexpected response shape instead of reading it as empty", async () => {
    await expect(sync(helpCenter(() => fakeResponse({})), [scope("section:7")])).rejects.toThrow(
      "no articles list"
    );
    await expect(sync(fakeHttpClient(() => fakeResponse({})), [scope("section:7")])).rejects.toThrow(
      "no locales list"
    );
  });

  it("restarts the scope when the saved cursor is no longer valid", async () => {
    const http = helpCenter(({ url }) =>
      url.searchParams.get("page[after]")
        ? fakeResponse({ errors: [{ code: "InvalidPaginationParameter", title: "Invalid cursor" }] }, 400)
        : page("articles", [article(1)])
    );
    const result = await sync(http, [scope("category:5")], {
      checkpoint: { scopeIndex: 0, cursor: "stale", scanStartedAt: "2026-05-31T00:00:00.000Z" },
    });
    expect(result.artifacts).toHaveLength(1);
    expect(result.completeSnapshotStartedAt).toBe("2026-05-31T00:00:00.000Z");
  });

  it("lets a rate limit and a foreign scope host throw", async () => {
    const limited = helpCenter(() => fakeResponse({}, 429, { "retry-after": "5" }));
    await expect(sync(limited, [scope("category:5")])).rejects.toMatchObject({ retryAfterMs: 5000 });

    const foreign = helpCenter(() => page("articles", []));
    await expect(
      sync(foreign, [scope("category:5", "https://evil.example")])
    ).rejects.toThrow("untrusted");
    expect(foreign.requests).toEqual([]);
  });
});

describe("zendesk tokens", () => {
  const expired = fakeConnection("zendesk", {
    baseUrl: BASE,
    tokenUrl: `${BASE}/oauth/tokens`,
    expiresAt: "2020-01-01T00:00:00.000Z",
    refreshToken: "refresh-1",
    clientId: "client",
    clientSecret: "secret",
  });
  const respond = ({ url }: FakeRequest) => {
    if (url.pathname === "/oauth/tokens") {
      return fakeResponse({
        access_token: "access-2",
        refresh_token: "refresh-2",
        expires_in: 1800,
        refresh_token_expires_in: 2592000,
        scope: "hc:read brands:read",
        token_type: "bearer",
      });
    }
    return url.pathname === "/api/v2/brands" ? page("brands", []) : fakeResponse("", 204);
  };

  it("refreshes at the account's own token endpoint and keeps the rotated token", async () => {
    const { client, requests } = fakeHttpClient(respond);
    const result = await zendeskConnector(client).discoverScopes({ connection: expired });
    expect(requests[0].url.toString()).toBe(`${BASE}/oauth/tokens`);
    expect(Object.fromEntries(new URLSearchParams(requests[0].body))).toEqual({
      grant_type: "refresh_token",
      refresh_token: "refresh-1",
      client_id: "client",
      client_secret: "secret",
    });
    expect(requests[1].headers.authorization).toBe("Bearer access-2");
    expect(result.refreshedCredentials).toMatchObject({ refreshToken: "refresh-2" });
  });

  it("revokes the live token, renewing an expired one first", async () => {
    const { client, requests } = fakeHttpClient(respond);
    await zendeskConnector(client).revoke!({ connection: expired });
    expect(requests.at(-1)).toMatchObject({
      method: "DELETE",
      headers: { authorization: "Bearer access-2" },
    });
    expect(requests.at(-1)!.url.toString()).toBe(`${BASE}/api/v2/oauth/tokens/current`);
  });

  it("treats an already revoked token as revoked and reports a server error", async () => {
    await zendeskConnector(fakeHttpClient(notFound).client).revoke!({ connection });
    await expect(
      zendeskConnector(fakeHttpClient(() => fakeResponse("", 500)).client).revoke!({ connection })
    ).rejects.toThrow("HTTP 500");
  });
});
