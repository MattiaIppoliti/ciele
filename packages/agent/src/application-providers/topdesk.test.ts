import { describe, expect, it } from "vitest";
import {
  ApplicationAccessDeniedError,
  ApplicationAuthorizationError,
  ApplicationRateLimitError,
} from "../application-provider-http";
import {
  fakeConnection,
  fakeHttpClient,
  fakeImport,
  fakeResponse,
  type FakeRequest,
} from "./testing";
import { topdeskConnector } from "./topdesk";

const connection = fakeConnection("topdesk", {
  accessToken: "app-password",
  username: "api-user",
  baseUrl: "https://acme.topdesk.net",
  expiresAt: undefined,
});
const LIST = "/services/knowledge-base-v1/knowledgeItems";
const scope = (language: string) => ({
  id: `language:${language}`,
  label: language,
  kind: "language" as const,
  metadata: { language },
});

type Json = Record<string, unknown>;
interface Item {
  id: string;
  visibility?: Json;
  modified?: string;
  content?: Json;
  languages?: string[];
  answeredLanguage?: string;
}

const visible = {
  sspVisibility: "VISIBLE",
  sspVisibilityFilteredOnBranches: false,
  operatorVisibilityFilteredOnBranches: false,
  publicKnowledgeItem: false,
};

/** A TOPdesk holding `items`, answering in the shape its Knowledge Base API uses. */
function topdesk(items: Item[], override?: (request: FakeRequest) => ReturnType<typeof fakeResponse> | null) {
  return fakeHttpClient((request) => {
    const answer = override?.(request);
    if (answer) return answer;
    const { pathname, searchParams } = request.url;
    const language = searchParams.get("language") ?? "en";
    const modified = (item: Item) => item.modified ?? "2026-01-24T02:28:00.000+0000";
    if (pathname === LIST) {
      const start = Number(searchParams.get("start"));
      const end = start + Number(searchParams.get("page_size"));
      const page = items.slice(start, end);
      if (page.length === 0) return fakeResponse("", 204);
      return fakeResponse({
        item: page.map((item) => ({
          id: item.id,
          number: `KI ${item.id}`,
          visibility: item.visibility ?? visible,
          availableTranslations: item.languages ?? ["en"],
          modificationDate: "2026-01-01T00:00:00.000+0000",
          translation: { modificationDate: modified(item) },
        })),
        ...(end < items.length ? { next: `https://acme.topdesk.net${LIST}?start=${end}` } : {}),
      });
    }
    const id = pathname.slice(LIST.length + 1);
    const item = items.find((candidate) => candidate.id === id)!;
    return fakeResponse({
      id,
      number: `KI ${id}`,
      urls: {
        operator: `https://acme.topdesk.net/tas/secure/knowledgeitem?unid=${id}`,
        ssp: `https://acme.topdesk.net/tas/public/ssp/content/detail/knowledgeitem?unid=${id}`,
        public: `https://acme.topdesk.net/solutions/open-knowledge-items/item/KI%20${id}`,
      },
      translation: {
        language: item.answeredLanguage ?? language,
        content: item.content ?? { title: `Title ${id} ${language}`, content: `<p>Body ${id}</p>` },
      },
    });
  });
}

const many = (count: number, item: Partial<Item> = {}): Item[] =>
  Array.from({ length: count }, (_, index) => ({ id: String(index), ...item }));

function run(
  client: ReturnType<typeof topdesk>["client"],
  options: {
    languages?: string[];
    checkpoint?: Json;
    known?: Record<string, { revision: string | null; contentHash: string }>;
  } = {}
) {
  return topdeskConnector(client).synchronize({
    connection,
    applicationImport: fakeImport((options.languages ?? ["en"]).map(scope), options.checkpoint),
    syncStartedAt: "2026-02-01T00:00:00.000Z",
    knownArtifacts: options.known ?? {},
  });
}

async function runToEnd(client: ReturnType<typeof topdesk>["client"], languages = ["en"]) {
  const results = [await run(client, { languages })];
  while (results.at(-1)!.continuationRequired) {
    results.push(await run(client, { languages, checkpoint: results.at(-1)!.checkpoint }));
  }
  return results;
}

describe("topdeskConnector discovery", () => {
  it("offers each language that a portal item has, across pages", async () => {
    const { client, requests } = topdesk([
      ...many(100),
      { id: "nl", languages: ["en", "nl"] },
      { id: "hidden", languages: ["de"], visibility: { ...visible, sspVisibility: "NOT_VISIBLE" } },
    ]);
    const { scopes } = await topdeskConnector(client).discoverScopes({ connection });
    expect(scopes).toEqual([
      {
        id: "language:en",
        label: "Knowledge items in English (en)",
        kind: "language",
        parentId: null,
        metadata: { language: "en" },
      },
      {
        id: "language:nl",
        label: "Knowledge items in Dutch (nl)",
        kind: "language",
        parentId: null,
        metadata: { language: "nl" },
      },
    ]);
    expect(requests.map(({ url }) => url.searchParams.get("start"))).toEqual(["0", "100"]);
    expect(requests[0].url.origin).toBe("https://acme.topdesk.net");
    expect(requests[0].headers.authorization).toBe(
      `Basic ${Buffer.from("api-user:app-password").toString("base64")}`
    );
  });

  it("offers nothing when the knowledge base is empty", async () => {
    const { client } = topdesk([]);
    expect((await topdeskConnector(client).discoverScopes({ connection })).scopes).toEqual([]);
  });

  it("stops after a bounded number of pages", async () => {
    const { client, requests } = topdesk(many(2_500));
    await topdeskConnector(client).discoverScopes({ connection });
    expect(requests).toHaveLength(20);
  });
});

describe("topdeskConnector synchronize", () => {
  it("imports an item as text, without the comments for operators", async () => {
    const { client, requests } = topdesk([
      {
        id: "a1",
        content: {
          title: " Reset your password ",
          description: "For staff &amp; students",
          content: "<p>Open the portal.</p>",
          commentsForOperators: "Internal secret",
        },
      },
    ]);
    const result = await run(client);
    expect(result.artifacts).toEqual([
      {
        remoteId: "a1:en",
        title: "Reset your password",
        text: expect.stringMatching(/^For staff & students\s+Open the portal\.$/),
        canonicalUrl:
          "https://acme.topdesk.net/tas/public/ssp/content/detail/knowledgeitem?unid=a1",
        revision: "2026-01-24T02:28:00.000+0000|2026-01-01T00:00:00.000+0000",
        updatedAt: "2026-01-24T02:28:00.000Z",
        metadata: { number: "KI a1", language: "en" },
      },
    ]);
    expect(result).toMatchObject({
      continuationRequired: false,
      completeSnapshotStartedAt: "2026-02-01T00:00:00.000Z",
      metrics: { providerCalls: 2 },
    });
    expect(result.checkpoint).toEqual({ syncedAt: expect.any(String) });
    expect(requests[0].url.searchParams.get("query")).toBe("archived==false");
    for (const { url } of requests) {
      const fields = url.searchParams.get("fields")!.split(",");
      expect(fields).not.toContain("commentsForOperators");
      // TOPdesk refuses these three as fields.
      for (const refused of ["id", "number", "archived"]) expect(fields).not.toContain(refused);
    }
  });

  it("links a public item to its public page, and never off the TOPdesk site", async () => {
    const items = [{ id: "a", visibility: { ...visible, publicKnowledgeItem: true } }];
    expect((await run(topdesk(items).client)).artifacts[0].canonicalUrl).toBe(
      "https://acme.topdesk.net/solutions/open-knowledge-items/item/KI%20a"
    );
    const elsewhere = topdesk(items, ({ url }) =>
      url.pathname === LIST
        ? null
        : fakeResponse({
            urls: { public: "https://evil.test/a" },
            translation: { language: "en", content: { title: "T", content: "Body" } },
          })
    );
    expect((await run(elsewhere.client)).artifacts[0].canonicalUrl).toBeNull();
  });

  it("imports each selected translation as its own text", async () => {
    const { client } = topdesk([
      { id: "a", languages: ["en", "nl"] },
      { id: "b", languages: ["en"] },
    ]);
    const result = await run(client, { languages: ["en", "nl"] });
    expect(result.artifacts.map(({ remoteId, title }) => [remoteId, title])).toEqual([
      ["a:en", "Title a en"],
      ["b:en", "Title b en"],
      ["a:nl", "Title a nl"],
    ]);
    expect(result.skipped).toEqual([]);
  });

  it("does not read the body of an unchanged item again", async () => {
    const { client, requests } = topdesk([
      { id: "a" },
      { id: "b", modified: "2026-01-30T00:00:00.000+0000" },
    ]);
    const revision = "2026-01-24T02:28:00.000+0000|2026-01-01T00:00:00.000+0000";
    const known = { revision, contentHash: "hash" };
    const result = await run(client, { known: { "a:en": known, "b:en": known } });
    expect(result.unchangedRemoteIds).toEqual(["a:en"]);
    expect(result.artifacts.map(({ remoteId }) => remoteId)).toEqual(["b:en"]);
    expect(requests.map(({ url }) => url.pathname)).toEqual([LIST, `${LIST}/b`]);
  });

  it.each([
    [{ ...visible, sspVisibility: "NOT_VISIBLE" }, "item_not_in_self_service_portal"],
    [{ ...visible, sspVisibility: "SOMETHING_NEW" }, "item_not_in_self_service_portal"],
    [
      { ...visible, publicKnowledgeItem: true, sspVisibilityFilteredOnBranches: true },
      "item_limited_to_branches",
    ],
    [
      { ...visible, sspVisibility: "VISIBLE_IN_PERIOD", sspVisibleUntil: "2020-01-01T00:00:00.000+0000" },
      "item_outside_visibility_period",
    ],
    [
      { ...visible, sspVisibility: "VISIBLE_IN_PERIOD", sspVisibleFrom: "2999-01-01T00:00:00.000+0000" },
      "item_outside_visibility_period",
    ],
    [{ ...visible, sspVisibleUntil: "not a date" }, "item_outside_visibility_period"],
  ])("removes a restricted item, even when unchanged, without reading it: %j", async (visibility, reason) => {
    const { client, requests } = topdesk([{ id: "a", visibility }]);
    const result = await run(client, {
      known: {
        "a:en": {
          revision: "2026-01-24T02:28:00.000+0000|2026-01-01T00:00:00.000+0000",
          contentHash: "hash",
        },
      },
    });
    expect(result.skipped).toEqual([{ remoteId: "a:en", reason }]);
    expect(result.unchangedRemoteIds).toEqual([]);
    expect(requests).toHaveLength(1);
  });

  it("imports an item inside its visibility period", async () => {
    const { client } = topdesk([
      {
        id: "a",
        visibility: {
          ...visible,
          sspVisibility: "VISIBLE_IN_PERIOD",
          sspVisibleFrom: "2020-01-01T00:00:00.000+0000",
          sspVisibleUntil: "2999-01-01T00:00:00.000+0000",
        },
      },
    ]);
    expect((await run(client)).artifacts).toHaveLength(1);
  });

  it("skips an empty item, one that is gone or refused, and a fallback translation", async () => {
    const { client } = topdesk(
      [
        { id: "empty", content: { title: "Empty", content: "<p> </p>" } },
        { id: "gone" },
        { id: "refused" },
        { id: "fallback", answeredLanguage: "nl" },
        { id: "good" },
      ],
      ({ url }) =>
        url.pathname.endsWith("/gone")
          ? fakeResponse({}, 404)
          : url.pathname.endsWith("/refused")
            ? fakeResponse({}, 403)
            : null
    );
    const result = await run(client);
    expect(result.skipped).toEqual([
      { remoteId: "empty:en", reason: "empty_item_content" },
      { remoteId: "gone:en", reason: "item_not_available" },
      { remoteId: "refused:en", reason: "item_not_available" },
      { remoteId: "fallback:en", reason: "translation_not_available" },
    ]);
    expect(result.artifacts.map(({ remoteId }) => remoteId)).toEqual(["good:en"]);
  });

  it("resumes inside a page and across languages with nothing lost or repeated", async () => {
    const { client } = topdesk(many(130, { languages: ["en", "nl"] }));
    const results = await runToEnd(client, ["en", "nl"]);
    const ids = results.flatMap(({ artifacts }) => artifacts.map(({ remoteId }) => remoteId));
    expect(ids).toHaveLength(260);
    expect(new Set(ids).size).toBe(260);
    expect(results.map(({ artifacts }) => artifacts.length)).toEqual([100, 100, 60]);
    expect(results[1].checkpoint).toEqual({
      scanStartedAt: "2026-02-01T00:00:00.000Z",
      shifted: false,
      scopeIndex: 1,
      start: 70,
      previous: "69",
    });
    expect(results.map((result) => result.completeSnapshotStartedAt)).toEqual([
      undefined,
      undefined,
      "2026-02-01T00:00:00.000Z",
    ]);
  });

  it("reads at most five list pages a claim when nothing changed", async () => {
    const { client, requests } = topdesk(
      many(620, { visibility: { ...visible, sspVisibility: "NOT_VISIBLE" } })
    );
    const first = await run(client);
    expect(requests).toHaveLength(5);
    expect(first.checkpoint).toMatchObject({ scopeIndex: 0, start: 496, previous: "495" });
    const last = await run(client, { checkpoint: first.checkpoint });
    expect(last.skipped).toHaveLength(124);
    expect(last.continuationRequired).toBe(false);
  });

  it("removes nothing when an item disappears behind the cursor", async () => {
    const items = many(130);
    const { client } = topdesk(items);
    const first = await run(client);
    items.splice(3, 1);
    const last = await run(client, { checkpoint: first.checkpoint });
    expect(last.continuationRequired).toBe(false);
    expect(last.completeSnapshotStartedAt).toBeUndefined();
    expect((await runToEnd(client)).at(-1)!.completeSnapshotStartedAt).toBeDefined();
  });

  it("starts the next daily run from the beginning, so a removed item goes", async () => {
    const { client } = topdesk([{ id: "a" }]);
    const first = await run(client);
    const next = await run(client, { checkpoint: first.checkpoint });
    expect(next.artifacts.map(({ remoteId }) => remoteId)).toEqual(["a:en"]);
    expect(next.completeSnapshotStartedAt).toBe("2026-02-01T00:00:00.000Z");
  });

  it.each([
    ["no list", {}],
    ["an empty page that promises more", { item: [], next: "https://acme.topdesk.net/more" }],
    ["no visibility", { item: [{ id: "a", availableTranslations: ["en"] }] }],
    ["no branch flag", { item: [{ id: "a", availableTranslations: ["en"], visibility: { sspVisibility: "VISIBLE" } }] }],
    ["no translations", { item: [{ id: "a", visibility: visible }] }],
  ])("throws rather than delete everything on an answer with %s", async (_name, body) => {
    const { client } = topdesk([], () => fakeResponse(body));
    await expect(run(client)).rejects.toThrow(/TOPdesk returned/);
  });

  it("throws on an item answer without its translation", async () => {
    const { client } = topdesk([{ id: "a" }], ({ url }) =>
      url.pathname === LIST ? null : fakeResponse({ id: "a" })
    );
    await expect(run(client)).rejects.toThrow(/without its translation/);
  });

  it.each([
    [401, ApplicationAuthorizationError],
    [403, ApplicationAccessDeniedError],
    [429, ApplicationRateLimitError],
    [500, /HTTP 500/],
  ])("lets HTTP %i on the list stop the run", async (status, error) => {
    const { client } = topdesk([], () => fakeResponse({}, status));
    await expect(run(client)).rejects.toThrow(error);
  });

  it("lets a failing item request stop the run instead of deleting the item", async () => {
    const { client } = topdesk([{ id: "a" }], ({ url }) =>
      url.pathname === LIST ? null : fakeResponse({}, 503)
    );
    await expect(run(client)).rejects.toThrow("HTTP 503");
  });
});
