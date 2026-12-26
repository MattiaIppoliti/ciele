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
import { zohoDeskConnector } from "./zoho-desk";

const BASE = "https://desk.zoho.eu";
const ORG = "3981311";
const MODIFIED = "2026-05-07T06:04:27.000Z";
const connection = fakeConnection("zoho_desk", { baseUrl: BASE });

function scope(categoryId: string, rootCategoryId = "10"): SelectedApplicationScope {
  return {
    id: `category:${ORG}:${categoryId}`,
    label: categoryId,
    kind: "category",
    metadata: { organizationId: ORG, rootCategoryId, categoryId },
  };
}

function category(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    name: `Category ${id}`,
    status: "SHOW_IN_HELPCENTER",
    visibility: "ALL_USERS",
    isTrashed: false,
    children: [],
    ...extra,
  };
}

function translation(id: number, extra: Record<string, unknown> = {}) {
  return {
    id: String(id),
    translationId: `${id}9`,
    locale: "en",
    title: `Article ${id}`,
    status: "Published",
    permission: "ALL",
    isTrashed: false,
    isTemplate: false,
    latestVersion: "1.0",
    latestVersionStatus: "Published",
    latestPublishedVersion: "1.0",
    modifiedTime: MODIFIED,
    createdTime: "2026-02-05T06:09:59.000Z",
    categoryId: "10",
    rootCategoryId: "10",
    portalUrl: `${BASE}/portal/zylker/en/kb/articles/article-${id}`,
    ...extra,
  };
}

const list = (items: unknown[]) =>
  items.length ? fakeResponse({ data: items }) : fakeResponse("", 204);
const denied = (errorCode: string) => fakeResponse({ errorCode, message: "No" }, 403);

/** A knowledge base with category trees and the translations of its articles. */
function desk(
  rows: Array<Record<string, unknown>>,
  options: {
    trees?: Array<ReturnType<typeof category>>;
    body?: (request: FakeRequest) => ApplicationHttpResponse;
    override?: (request: FakeRequest) => ApplicationHttpResponse | undefined;
  } = {}
) {
  const trees = options.trees ?? [category("10")];
  return fakeHttpClient((request) => {
    const { pathname, searchParams } = request.url;
    const overridden = options.override?.(request);
    if (overridden) return overridden;
    if (pathname === "/api/v1/kbRootCategories") return list(trees);
    if (pathname.endsWith("/categoryTree")) {
      return fakeResponse(trees.find((tree) => tree.id === pathname.split("/")[4])!);
    }
    if (pathname === "/api/v1/articleTranslations") {
      const from = Number(searchParams.get("from"));
      return list(rows.slice(from - 1, from - 1 + Number(searchParams.get("limit"))));
    }
    if (options.body) return options.body(request);
    const [, , , , id, , locale] = pathname.split("/");
    return fakeResponse({ id, locale, title: `Article ${id}`, answer: `<p>Body ${id} ${locale}</p>` });
  });
}

function sync(
  http: ReturnType<typeof fakeHttpClient>,
  scopes: SelectedApplicationScope[] = [scope("10")],
  options: {
    checkpoint?: Record<string, unknown>;
    known?: Record<string, { revision: string | null; contentHash: string }>;
  } = {}
) {
  return zohoDeskConnector(http.client).synchronize({
    connection,
    applicationImport: fakeImport(scopes, options.checkpoint),
    syncStartedAt: "2026-06-01T00:00:00.000Z",
    knownArtifacts: options.known ?? {},
  });
}

const bodyRequests = (requests: FakeRequest[]) =>
  requests.filter(({ url }) => url.pathname.startsWith("/api/v1/articles/"));

describe("zoho desk discovery", () => {
  const organizations = [{ id: ORG, companyName: "Zylker INC." }];
  const trees = [
    category("10", {
      primaryDepartmentId: "1",
      children: [
        category("11", { children: [category("12")] }),
        category("13", { visibility: "AGENTS", children: [category("14")] }),
      ],
    }),
    category("20", { visibility: "NONE", primaryDepartmentId: "2" }),
    category("30", { visibility: "GROUP_USERS" }),
    category("40", { status: "HIDE_IN_HELPCENTER" }),
    category("50", { isTrashed: true }),
  ];
  const discover = (orgs: unknown[], departments: unknown[]) => {
    const http = desk([], {
      trees,
      override: ({ url }) => {
        if (url.pathname.endsWith("/accessibleOrganizations")) return list(orgs);
        return url.pathname.endsWith("/departments") ? list(departments) : undefined;
      },
    });
    return { http, result: zohoDeskConnector(http.client).discoverScopes({ connection }) };
  };

  it("lists the categories and sections help center readers can open", async () => {
    const { http, result } = discover(organizations, [
      { id: "1", name: "Support" },
      { id: "2", name: "Sales" },
    ]);
    const { scopes } = await result;
    expect(scopes.map(({ id, label, parentId }) => [id, label, parentId])).toEqual([
      [`category:${ORG}:10`, "Support / Category 10", null],
      [`category:${ORG}:11`, "Support / Category 10 / Category 11", `category:${ORG}:10`],
      [`category:${ORG}:12`, "Support / Category 10 / Category 11 / Category 12", `category:${ORG}:11`],
      [`category:${ORG}:20`, "Sales / Category 20", null],
    ]);
    expect(scopes[2]).toMatchObject({
      kind: "category",
      metadata: { organizationId: ORG, rootCategoryId: "10", categoryId: "12" },
    });
    expect(http.requests[0].headers.orgId).toBeUndefined();
    expect(http.requests.slice(1).every((request) => request.headers.orgId === ORG)).toBe(true);
  });

  it("names the organization only when there are several", async () => {
    const one = await discover(organizations, [{ id: "1", name: "Support" }]).result;
    expect(one.scopes[0].label).toBe("Category 10");
    const two = await discover([...organizations, { id: "77", companyName: "Other" }], []).result;
    expect(two.scopes[0].label).toBe("Zylker INC. / Category 10");
    expect(new Set(two.scopes.map((option) => option.id)).size).toBe(8);
  });

  it("stops at 500 options", async () => {
    const children = Array.from({ length: 600 }, (_, index) => category(`${index + 100}`));
    const http = desk([], {
      trees: [category("10", { children })],
      override: ({ url }) =>
        url.pathname.endsWith("/accessibleOrganizations")
          ? list(organizations)
          : url.pathname.endsWith("/departments")
            ? list([])
            : undefined,
    });
    const { scopes } = await zohoDeskConnector(http.client).discoverScopes({ connection });
    expect(scopes).toHaveLength(500);
  });
});

describe("zoho desk sync", () => {
  it("imports the latest published version of every translation", async () => {
    const http = desk([
      translation(1, { latestVersion: "2.1", latestVersionStatus: "Draft", latestPublishedVersion: "2.0" }),
      translation(1, { locale: "it-IT", permission: "REGISTEREDUSERS", isTrashed: "false" }),
      translation(2, { portalUrl: "https://help.acme.example/portal/en/kb/articles/a" }),
      translation(3, { categoryId: "99" }),
    ]);
    const result = await sync(http);
    expect(result.artifacts[0]).toEqual({
      remoteId: "article:1:en",
      title: "Article 1",
      text: "Body 1 en",
      canonicalUrl: `${BASE}/portal/zylker/en/kb/articles/article-1`,
      revision: `2.0:${MODIFIED}`,
      updatedAt: MODIFIED,
      metadata: { articleId: "1", locale: "en", categoryId: "10", organizationId: ORG },
    });
    expect(result.artifacts.slice(1)).toMatchObject([
      { remoteId: "article:1:it-IT", text: "Body 1 it-IT" },
      { remoteId: "article:2:en", canonicalUrl: null },
    ]);
    expect(result).toMatchObject({
      skipped: [],
      checkpoint: {},
      continuationRequired: false,
      completeSnapshotStartedAt: "2026-06-01T00:00:00.000Z",
    });
    const body = bodyRequests(http.requests)[0];
    expect(body.url.toString()).toBe(`${BASE}/api/v1/articles/1/translations/en?version=2.0`);
    expect(body.headers).toMatchObject({ orgId: ORG, authorization: "Bearer token" });
  });

  it("skips what readers cannot open, without fetching it, even when already imported", async () => {
    const http = desk([
      translation(1, { permission: "AGENTS" }),
      translation(2, { permission: undefined }),
      translation(3, { status: "Draft", latestPublishedVersion: null }),
      translation(4, { status: "Unpublished" }),
      translation(5, { status: "Expired" }),
      translation(6, { isTrashed: "true" }),
      translation(7, { isTemplate: true }),
    ]);
    const known = { "article:1:en": { revision: `1.0:${MODIFIED}`, contentHash: "hash" } };
    const result = await sync(http, undefined, { known });
    expect(result.artifacts).toEqual([]);
    expect(result.unchangedRemoteIds).toEqual([]);
    expect(result.skipped?.map((item) => item.reason)).toEqual([
      "restricted_audience",
      "restricted_audience",
      "not_published",
      "not_published",
      "not_published",
      "trashed",
      "template",
    ]);
    expect(bodyRequests(http.requests)).toEqual([]);
  });

  it("skips empty, refused and vanished bodies but lets an outage throw", async () => {
    const answers = [fakeResponse({ answer: "<p> </p>" }), denied("FORBIDDEN"), fakeResponse({}, 404)];
    const rows = [translation(1), translation(2), translation(3)];
    const http = desk(rows, { body: ({ url }) => answers[Number(url.pathname.split("/")[4]) - 1] });
    expect((await sync(http)).skipped?.map((item) => item.reason)).toEqual([
      "empty_article_content",
      "access_denied",
      "not_found",
    ]);
    await expect(sync(desk(rows, { body: () => fakeResponse({}, 500) }))).rejects.toThrow("HTTP 500");
  });

  it("does not refetch an unchanged translation, and does when its version moves", async () => {
    const known = {
      "article:1:en": { revision: `1.0:${MODIFIED}`, contentHash: "hash" },
      "article:2:en": { revision: `0.9:${MODIFIED}`, contentHash: "hash" },
    };
    const http = desk([translation(1), translation(2)]);
    const result = await sync(http, undefined, { known });
    expect(result.unchangedRemoteIds).toEqual(["article:1:en"]);
    expect(result.artifacts.map((item) => item.remoteId)).toEqual(["article:2:en"]);
    expect(bodyRequests(http.requests)).toHaveLength(1);
  });

  it("covers the sections below a selection, never a restricted one", async () => {
    const trees = [
      category("10", {
        children: [
          category("11", { children: [category("12"), category("13", { visibility: "GROUP_USERS" })] }),
          category("14"),
        ],
      }),
    ];
    const rows = ["10", "11", "12", "13", "14"].map((categoryId, index) =>
      translation(index + 1, { categoryId })
    );
    const result = await sync(desk(rows, { trees }), [scope("11"), scope("12")]);
    expect(result.artifacts.map((item) => item.remoteId)).toEqual(["article:2:en", "article:3:en"]);
  });

  it("resumes across claims until every translation is read once", async () => {
    const rows = Array.from({ length: 170 }, (_, index) => translation(index + 1));
    const claims: ApplicationConnectorResult[] = [];
    let checkpoint: Record<string, unknown> = {};
    do {
      claims.push(await sync(desk(rows), undefined, { checkpoint }));
      checkpoint = JSON.parse(JSON.stringify(claims.at(-1)!.checkpoint));
    } while (claims.at(-1)!.continuationRequired && claims.length < 10);

    expect(claims).toHaveLength(2);
    expect(claims[0].checkpoint).toEqual({
      organizationIndex: 0,
      from: 100,
      previous: "99:en",
      shifted: false,
      answered: true,
      scanStartedAt: "2026-06-01T00:00:00.000Z",
    });
    expect(claims[0].completeSnapshotStartedAt).toBeUndefined();
    expect(claims[1].completeSnapshotStartedAt).toBe("2026-06-01T00:00:00.000Z");
    expect(claims.flatMap((claim) => claim.artifacts.map((item) => item.remoteId))).toEqual(
      rows.map((row) => `article:${row.id}:en`)
    );
  });

  it("reads at most five list pages in one claim", async () => {
    const http = desk(Array.from({ length: 300 }, (_, i) => translation(i + 1, { categoryId: "99" })));
    const result = await sync(http);
    expect(result.checkpoint).toMatchObject({ from: 247 });
    expect(
      http.requests.filter(({ url }) => url.pathname === "/api/v1/articleTranslations")
    ).toHaveLength(5);
  });

  it("removes nothing when an article disappears behind the cursor", async () => {
    const rows = Array.from({ length: 120 }, (_, index) => translation(index + 1));
    const first = await sync(desk(rows));
    const last = await sync(desk(rows.filter((_, index) => index !== 3)), undefined, { checkpoint: first.checkpoint });
    expect(last.continuationRequired).toBe(false);
    expect(last.completeSnapshotStartedAt).toBeUndefined();
  });

  it("reads the other organizations when one refuses the token", async () => {
    const other = scope("10");
    const lost = { ...other, id: "category:77:10", metadata: { ...other.metadata, organizationId: "77" } };
    const http = desk([translation(1)], {
      override: ({ headers }) => (headers.orgId === "77" ? denied("OAUTH_ORG_MISMATCH") : undefined),
    });
    for (const scopes of [[lost, other], [other, lost]]) {
      const result = await sync(http, scopes);
      expect(result.artifacts.map((item) => item.remoteId)).toEqual(["article:1:en"]);
      expect(result.skipped).toEqual([{ remoteId: "organization:77", reason: "access_denied" }]);
    }
  });

  it("reads a deleted or refused category as empty and keeps the others", async () => {
    const http = desk([translation(1), translation(2, { categoryId: "20" })], {
      trees: [category("10"), category("20")],
      override: ({ url }) =>
        url.pathname.includes("/20/categoryTree") ? denied("FORBIDDEN") : undefined,
    });
    const result = await sync(http, [scope("10"), scope("20", "20"), scope("30", "30")]);
    expect(result.artifacts.map((item) => item.remoteId)).toEqual(["article:1:en"]);
    expect(result.completeSnapshotStartedAt).toBe("2026-06-01T00:00:00.000Z");
  });

  it("fails instead of emptying the import when the organization refuses the token", async () => {
    const http = fakeHttpClient(() => denied("OAUTH_ORG_MISMATCH"));
    await expect(sync(http)).rejects.toMatchObject({ name: "ApplicationAccessDeniedError" });
  });

  it.each(["/api/v1/kbRootCategories", "/api/v1/kbRootCategories/10/categoryTree", "/api/v1/articleTranslations"])(
    "fails on an unexpected %s response",
    async (pathname) => {
      const http = desk([translation(1)], {
        override: ({ url }) => (url.pathname === pathname ? fakeResponse({}) : undefined),
      });
      await expect(sync(http)).rejects.toThrow("Zoho Desk returned no");
    }
  );
});

describe("zoho desk tokens", () => {
  const credentials = {
    baseUrl: BASE,
    expiresAt: "2020-01-01T00:00:00.000Z",
    refreshToken: "refresh-1",
    clientId: "client",
    clientSecret: "secret",
  };
  const expired = fakeConnection("zoho_desk", credentials);
  const discover = (http: ReturnType<typeof fakeHttpClient>, target = expired) =>
    zohoDeskConnector(http.client).discoverScopes({ connection: target });

  it("renews at the data center's account server and keeps the refresh token", async () => {
    const http = fakeHttpClient(({ url }) =>
      url.hostname === "accounts.zoho.eu"
        ? fakeResponse({
            access_token: "access-2",
            api_domain: "https://api.zoho.eu",
            token_type: "Bearer",
            expires_in: 3600,
          })
        : list([])
    );
    const result = await discover(http);
    expect(http.requests[0].url.toString()).toBe("https://accounts.zoho.eu/oauth/v2/token");
    expect(Object.fromEntries(new URLSearchParams(http.requests[0].body))).toEqual({
      grant_type: "refresh_token",
      refresh_token: "refresh-1",
      client_id: "client",
      client_secret: "secret",
    });
    expect(http.requests[1].headers.authorization).toBe("Bearer access-2");
    expect(result.refreshedCredentials).toMatchObject({ refreshToken: "refresh-1" });
  });

  it("waits out the token throttle, but asks to reconnect after a revoked grant", async () => {
    const throttled = { error_description: "You have made too many requests", error: "Access Denied" };
    await expect(
      discover(fakeHttpClient(() => fakeResponse(throttled, 400)))
    ).rejects.toMatchObject({ retryAfterMs: 600_000 });
    await expect(
      discover(fakeHttpClient(() => fakeResponse({ error: "invalid_code" })))
    ).rejects.toMatchObject({ name: "ApplicationAuthorizationError" });
  });

  it("never sends credentials outside the known data centers", async () => {
    const http = fakeHttpClient(() => list([]));
    const foreign = fakeConnection("zoho_desk", { ...credentials, baseUrl: "https://desk.evil.example" });
    await expect(discover(http, foreign)).rejects.toThrow("unknown Zoho data center");
    await expect(zohoDeskConnector(http.client).revoke!({ connection: foreign })).rejects.toThrow();
    expect(http.requests).toEqual([]);
  });

  it("revokes the refresh token, and accepts one that is already gone", async () => {
    const http = fakeHttpClient(() => fakeResponse({}, 400));
    await zohoDeskConnector(http.client).revoke!({ connection: expired });
    expect(http.requests).toHaveLength(1);
    expect(http.requests[0].url.toString()).toBe("https://accounts.zoho.eu/oauth/v2/revoke/token");
    expect(http.requests[0].body).toBe("token=refresh-1&token_type=refresh_token");
    expect(http.requests[0].headers.authorization).toBe(`Basic ${btoa("client:secret")}`);
    await expect(
      zohoDeskConnector(fakeHttpClient(() => fakeResponse("", 500)).client).revoke!({ connection: expired })
    ).rejects.toThrow("HTTP 500");
  });
});
