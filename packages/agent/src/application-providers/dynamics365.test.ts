import { describe, expect, it } from "vitest";
import type { SelectedApplicationScope } from "@agent-hub/core";
import type { ApplicationHttpResponse } from "../application-provider-http";
import { dynamics365Connector } from "./dynamics365";
import {
  fakeConnection,
  fakeHttpClient,
  fakeImport,
  fakeResponse,
  type FakeRequest,
} from "./testing";

const ORG = "https://contoso.crm4.dynamics.com";
const API = `${ORG}/api/data/v9.2`;
const ENGLISH = "11111111-1111-1111-1111-111111111111";
const BILLING = "22222222-2222-2222-2222-222222222222";
const REFUNDS = "33333333-3333-3333-3333-333333333333";
const NOW = "2026-05-01T00:00:00.000Z";

const ALL: SelectedApplicationScope = {
  id: "all:published",
  label: "All published articles",
  kind: "knowledge_base",
  metadata: {},
};
const LANGUAGE: SelectedApplicationScope = {
  id: `language:${ENGLISH}`,
  label: "Language: English",
  kind: "language",
  metadata: { languageId: ENGLISH },
};
const category = (id: string): SelectedApplicationScope => ({
  id: `category:${id}`,
  label: "Category",
  kind: "category",
  metadata: { categoryId: id },
});

const connection = fakeConnection("dynamics365", { baseUrl: ORG, tenantId: "organizations" });

function article(id: string, extra: Record<string, unknown> = {}) {
  return {
    "@odata.etag": 'W/"80648695"',
    knowledgearticleid: id,
    title: `Title ${id}`,
    articlepublicnumber: `KA-${id}`,
    modifiedon: "2026-04-01T10:00:00Z",
    ...extra,
  };
}

const isBody = (request: FakeRequest) => /knowledgearticles\(/.test(request.url.pathname);
const filterOf = (request: FakeRequest) => request.url.searchParams.get("$filter") ?? "";

function api(
  list: (request: FakeRequest) => unknown,
  body: (id: string) => ApplicationHttpResponse = (id) =>
    fakeResponse({ knowledgearticleid: id, content: `<h1>Head</h1><p>Body ${id}</p>` })
) {
  return fakeHttpClient((request) =>
    isBody(request)
      ? body(/\((.+)\)/.exec(request.url.pathname)![1])
      : fakeResponse(list(request))
  );
}

function sync(
  client: ReturnType<typeof api>["client"],
  scopes: SelectedApplicationScope[],
  options: {
    checkpoint?: Record<string, unknown>;
    known?: Record<string, { revision: string | null; contentHash: string }>;
  } = {}
) {
  return dynamics365Connector(client).synchronize({
    connection,
    applicationImport: fakeImport(scopes, options.checkpoint),
    syncStartedAt: NOW,
    knownArtifacts: options.known ?? {},
  });
}

describe("dynamics365Connector discovery", () => {
  it("lists everything, the languages in use and every category page", async () => {
    const { client, requests } = fakeHttpClient((request) => {
      if (request.url.pathname.endsWith("/languagelocale")) {
        return fakeResponse({
          value: [{ languagelocaleid: ENGLISH, name: "English - United States" }],
        });
      }
      return request.url.searchParams.has("$skiptoken")
        ? fakeResponse({
            value: [{ categoryid: REFUNDS, title: "Refunds", _parentcategoryid_value: BILLING }],
          })
        : fakeResponse({
            value: [{ categoryid: BILLING, title: "Billing", _parentcategoryid_value: null }],
            "@odata.nextLink": `${API}/categories?$select=title&$skiptoken=page2`,
          });
    });
    const { scopes } = await dynamics365Connector(client).discoverScopes({ connection });
    expect(scopes.map(({ id, label, kind, parentId }) => ({ id, label, kind, parentId }))).toEqual([
      { id: ALL.id, label: "All published articles", kind: "knowledge_base", parentId: null },
      {
        id: LANGUAGE.id,
        label: "Language: English - United States",
        kind: "language",
        parentId: null,
      },
      { id: `category:${BILLING}`, label: "Category: Billing", kind: "category", parentId: null },
      {
        id: `category:${REFUNDS}`,
        label: "Category: Billing / Refunds",
        kind: "category",
        parentId: `category:${BILLING}`,
      },
    ]);
    expect(scopes[1].metadata).toEqual({ languageId: ENGLISH });
    expect(scopes[3].metadata).toEqual({ categoryId: REFUNDS });
    expect(filterOf(requests[0])).toContain("knowledgearticle_languagelocaleid/any(a:");
  });
});

describe("dynamics365Connector sync", () => {
  it("imports published external articles only", async () => {
    const { client, requests } = api(() => ({ value: [article("a")] }));
    const result = await sync(client, [ALL]);
    expect(result.artifacts).toEqual([
      {
        remoteId: "a",
        title: "Title a",
        text: expect.stringContaining("Body a"),
        canonicalUrl: `${ORG}/main.aspx?etn=knowledgearticle&pagetype=entityrecord&id=%7Ba%7D`,
        revision: "2026-04-01T10:00:00Z",
        updatedAt: "2026-04-01T10:00:00Z",
        metadata: { number: "KA-a" },
      },
    ]);
    expect(result.artifacts[0].text).not.toContain("<");
    expect(filterOf(requests[0])).toBe(
      "statecode eq 3 and isinternal eq false and isrootarticle eq false" +
        ` and (expirationdate eq null or expirationdate gt ${NOW})`
    );
    expect(requests[0].headers.prefer).toBe("odata.maxpagesize=100");
    expect(requests[0].url.search).not.toContain("+");
    expect(result).toMatchObject({
      continuationRequired: false,
      completeSnapshotStartedAt: NOW,
      metrics: { providerCalls: 2 },
    });
    expect(result.checkpoint).not.toHaveProperty("scanStartedAt");
  });

  it("never reads the body of an unchanged article", async () => {
    const { client, requests } = api(() => ({ value: [article("a"), article("b")] }));
    const result = await sync(client, [ALL], {
      known: { a: { revision: "2026-04-01T10:00:00Z", contentHash: "x" } },
    });
    expect(result.unchangedRemoteIds).toEqual(["a"]);
    expect(result.artifacts.map((item) => item.remoteId)).toEqual(["b"]);
    expect(requests.filter(isBody)).toHaveLength(1);
  });

  it("skips empty and unreadable articles and lets a server error throw", async () => {
    const { client } = api(
      () => ({ value: [article("empty"), article("denied")] }),
      (id) =>
        id === "empty" ? fakeResponse({ content: null }) : fakeResponse({ error: {} }, 403)
    );
    const result = await sync(client, [ALL]);
    expect(result.artifacts).toEqual([]);
    expect(result.skipped).toEqual([
      { remoteId: "empty", reason: "empty_article_content" },
      { remoteId: "denied", reason: "access_denied" },
    ]);
    const failing = api(
      () => ({ value: [article("a")] }),
      () => fakeResponse({}, 503)
    );
    await expect(sync(failing.client, [ALL])).rejects.toThrow("503");
  });

  it("reads languages, then categories without the articles already covered", async () => {
    const { client, requests } = api((request) => ({
      value: filterOf(request).includes("any(") ? [article("b")] : [article("a")],
    }));
    const result = await sync(client, [category(BILLING), LANGUAGE, category(REFUNDS)]);
    expect(result.artifacts.map((item) => item.remoteId)).toEqual(["a", "b"]);
    const [languages, categories] = requests.filter((request) => !isBody(request)).map(filterOf);
    expect(languages).toMatch(new RegExp(`and \\(_languagelocaleid_value eq ${ENGLISH}\\)$`));
    expect(categories).toContain(
      `knowledgearticle_category/any(c:c/categoryid eq ${BILLING} or c/categoryid eq ${REFUNDS})`
    );
    expect(categories).toContain(`_languagelocaleid_value ne ${ENGLISH}`);
  });

  it("scans once without a scope filter when everything is selected too", async () => {
    const { client, requests } = api(() => ({ value: [] }));
    await sync(client, [LANGUAGE, ALL]);
    expect(requests).toHaveLength(1);
    expect(filterOf(requests[0])).not.toContain("_languagelocaleid_value");
  });

  it("resumes a budget-bounded scan across both passes without loss or repeats", async () => {
    const pages = 7;
    const { client } = api((request) => {
      const filter = filterOf(request);
      const token = request.url.searchParams.get("$skiptoken");
      const [pass, page] = token
        ? [token.split("-")[0], Number(token.split("-")[1])]
        : [filter.includes("any(") ? "c" : "l", 0];
      return {
        value: Array.from({ length: 10 }, (_, index) => article(`${pass}${page}x${index}`)),
        ...(page + 1 < pages
          ? { "@odata.nextLink": `${API}/knowledgearticles?$skiptoken=${pass}-${page + 1}` }
          : {}),
      };
    });
    const seen: string[] = [];
    let checkpoint: Record<string, unknown> = {};
    let claims = 0;
    for (;;) {
      claims += 1;
      const result = await sync(client, [LANGUAGE, category(BILLING)], { checkpoint });
      expect(result.metrics!.providerCalls).toBeLessThanOrEqual(55);
      seen.push(...result.artifacts.map((item) => item.remoteId));
      checkpoint = JSON.parse(JSON.stringify(result.checkpoint));
      if (!result.continuationRequired) {
        expect(result.completeSnapshotStartedAt).toBe(NOW);
        break;
      }
      expect(result.completeSnapshotStartedAt).toBeUndefined();
      expect(checkpoint.scanStartedAt).toBe(NOW);
    }
    expect(claims).toBe(3);
    expect(seen).toHaveLength(pages * 2 * 10);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("ends the claim once enough bodies were downloaded", async () => {
    const { client, requests } = api(() => ({
      value: Array.from({ length: 100 }, (_, index) => article(`a${index}`)),
      "@odata.nextLink": `${API}/knowledgearticles?$skiptoken=next`,
    }));
    const result = await sync(client, [ALL]);
    expect(requests).toHaveLength(101);
    expect(result.continuationRequired).toBe(true);
  });

  it("refuses a next link on another host", async () => {
    const { client } = api(() => ({
      value: [],
      "@odata.nextLink": "https://evil.test/api/data/v9.2/knowledgearticles",
    }));
    await expect(sync(client, [ALL])).rejects.toThrow("untrusted provider URL");
  });

  it("refreshes an expired token at the Microsoft endpoint", async () => {
    const { client, requests } = fakeHttpClient((request) =>
      request.url.hostname === "login.microsoftonline.com"
        ? fakeResponse({ access_token: "new", refresh_token: "rotated", expires_in: 3599 })
        : fakeResponse({ value: [] })
    );
    const result = await dynamics365Connector(client).synchronize({
      connection: fakeConnection("dynamics365", {
        baseUrl: ORG,
        tenantId: "organizations",
        expiresAt: "2020-01-01T00:00:00.000Z",
        refreshToken: "old",
        clientId: "client",
        clientSecret: "secret",
      }),
      applicationImport: fakeImport([ALL]),
      knownArtifacts: {},
    });
    expect(requests[0].url.toString()).toBe(
      "https://login.microsoftonline.com/organizations/oauth2/v2.0/token"
    );
    expect(Object.fromEntries(new URLSearchParams(requests[0].body))).toEqual({
      grant_type: "refresh_token",
      refresh_token: "old",
      client_id: "client",
      client_secret: "secret",
    });
    expect(requests[1].headers.authorization).toBe("Bearer new");
    expect(result.refreshedCredentials).toMatchObject({ refreshToken: "rotated", baseUrl: ORG });
  });
});
