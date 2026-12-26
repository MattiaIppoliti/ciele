import { describe, expect, it } from "vitest";
import type { ApplicationConnectorResult } from "../application-connectors";
import type { ApplicationHttpResponse } from "../application-provider-http";
import { confluenceConnector } from "./confluence";
import {
  fakeConnection,
  fakeHttpClient,
  fakeImport,
  fakeResponse,
  type FakeRequest,
} from "./testing";

const CLOUD = "1324a887-45db-1bf4-1e99-ef0ff456d421";
const API = `/ex/confluence/${CLOUD}/wiki/api/v2`;
const NOW = "2026-12-26T00:00:00.000Z";

const scope = (spaceId = "10") => ({
  id: `space:${CLOUD}:${spaceId}`,
  label: "Docs (DOCS)",
  kind: "space" as const,
  metadata: { cloudId: CLOUD, siteUrl: "https://acme.atlassian.net", spaceId },
});

interface Content {
  id: string;
  title?: string;
  status?: string;
  version?: number;
  body?: string;
  parentId?: string | null;
  parentType?: string | null;
  state?: string;
}

/** A one-site Confluence whose lists page through `cursor`, as the v2 API does. */
function confluence(
  data: {
    pages?: Content[];
    blogposts?: Content[];
    folders?: Content[];
    spaceStatus?: Record<string, string>;
  },
  override: (request: FakeRequest) => ApplicationHttpResponse | undefined = () => undefined
) {
  const render = (kind: string, item: Content) => ({
    id: item.id,
    status: item.status ?? "current",
    title: item.title ?? `Title ${item.id}`,
    spaceId: "10",
    parentId: item.parentId ?? null,
    parentType: item.parentType ?? null,
    version: { number: item.version ?? 1, createdAt: "2026-01-02T03:04:05.678Z" },
    _links: { webui: `/spaces/DOCS/${kind}/${item.id}/Title` },
  });
  return fakeHttpClient((request) => {
    const answer = override(request);
    if (answer) return answer;
    const path = request.url.pathname.replace(API, "");
    const space = /^\/spaces\/(\d+)$/.exec(path);
    if (space) {
      return fakeResponse({ id: space[1], status: data.spaceStatus?.[space[1]!] ?? "current" });
    }
    const list = /^\/spaces\/\d+\/(pages|blogposts)$/.exec(path);
    if (list) {
      const kind = list[1] as "pages" | "blogposts";
      const all = data[kind] ?? [];
      const start = Number(request.url.searchParams.get("cursor") ?? 0);
      const end = start + Number(request.url.searchParams.get("limit"));
      return fakeResponse({
        results: all.slice(start, end).map((item) => render(kind, item)),
        _links: {
          ...(end < all.length ? { next: `/wiki/api/v2${path}?limit=20&cursor=${end}` } : {}),
          base: "https://acme.atlassian.net/wiki",
        },
      });
    }
    const one = /^\/(pages|blogposts|folders)\/(\d+)(\/restriction-state)?$/.exec(path);
    const kind = one?.[1] as "pages" | "blogposts" | "folders" | undefined;
    const item = kind && data[kind]?.find((candidate) => candidate.id === one?.[2]);
    if (!item) return fakeResponse({ errors: [{ status: 404 }] }, 404);
    if (one?.[3]) return fakeResponse({ state: item.state ?? "OPEN" });
    return fakeResponse({
      ...render(kind!, item),
      body: {
        storage: { representation: "storage", value: item.body ?? `<p>Text ${item.id}</p>` },
      },
    });
  });
}

function sync(
  client: ReturnType<typeof confluence>["client"],
  input: {
    scopes?: ReturnType<typeof scope>[];
    checkpoint?: Record<string, unknown>;
    known?: Record<string, string>;
    now?: string;
  } = {}
) {
  return confluenceConnector(client).synchronize({
    connection: fakeConnection("confluence"),
    applicationImport: fakeImport(input.scopes ?? [scope()], input.checkpoint),
    syncStartedAt: input.now ?? NOW,
    knownArtifacts: Object.fromEntries(
      Object.entries(input.known ?? {}).map(([id, revision]) => [
        id,
        { revision, contentHash: "hash" },
      ])
    ),
  });
}

const pageId = (id: string) => `page:${CLOUD}:${id}`;
const range = (from: number, count: number): Content[] =>
  Array.from({ length: count }, (_, index) => ({ id: String(from + index) }));

describe("discoverScopes", () => {
  const site = (id: string, name: string, scopes: string[]) => ({
    id,
    name,
    url: `https://${name}.atlassian.net`,
    scopes,
    avatarUrl: "https://site-admin-avatar-cdn.prod.public.atl-paas.net/avatars/240/flag.png",
  });
  const space = (id: string, key: string, type = "global") => ({
    id,
    key,
    name: `Space ${key}`,
    type,
    status: "current",
    _links: { webui: `/spaces/${key}` },
  });

  it("lists the current spaces of every Confluence site, following cursors", async () => {
    const { client, requests } = fakeHttpClient(({ url }) => {
      if (url.pathname === "/oauth/token/accessible-resources") {
        return fakeResponse([
          site("c1", "acme", ["read:space:confluence", "read:page:confluence"]),
          site("c1", "acme", ["read:jira-work"]),
          site("c2", "beta", ["read:space:confluence"]),
        ]);
      }
      if (url.pathname.includes("/c2/")) return fakeResponse({ results: [space("3", "C")], _links: {} });
      return url.searchParams.get("cursor") === "a=b"
        ? fakeResponse({ results: [space("2", "B")], _links: {} })
        : fakeResponse({
            results: [space("1", "A"), space("9", "~me", "personal")],
            _links: { next: "/wiki/api/v2/spaces?cursor=a%3Db&limit=250" },
          });
    });

    const { scopes } = await confluenceConnector(client).discoverScopes({
      connection: fakeConnection("confluence"),
    });

    expect(scopes).toEqual([
      {
        id: "space:c1:1",
        label: "acme / Space A (A)",
        kind: "space",
        parentId: null,
        metadata: { cloudId: "c1", siteUrl: "https://acme.atlassian.net", spaceId: "1" },
      },
      expect.objectContaining({ id: "space:c1:2", label: "acme / Space B (B)" }),
      expect.objectContaining({ id: "space:c2:3", label: "beta / Space C (C)" }),
    ]);
    expect(requests).toHaveLength(4);
    expect(requests[1]!.url.href).toBe(
      "https://api.atlassian.com/ex/confluence/c1/wiki/api/v2/spaces?limit=250&sort=id&status=current"
    );
  });

  it("refreshes an expired token with a JSON request and persists the rotated one first", async () => {
    const { client, requests } = fakeHttpClient(({ url }) =>
      url.hostname === "auth.atlassian.com"
        ? fakeResponse({ access_token: "new", refresh_token: "r2", expires_in: 3600, scope: "" })
        : fakeResponse([])
    );
    const persisted: Array<string | undefined> = [];
    const result = await confluenceConnector(client).discoverScopes({
      connection: fakeConnection("confluence", {
        expiresAt: "2020-01-01T00:00:00.000Z",
        refreshToken: "r1",
        clientId: "id",
        clientSecret: "secret",
      }),
      onCredentialsRefreshed: async (credentials) => {
        persisted.push(credentials.refreshToken);
      },
    });

    expect(requests[0]).toMatchObject({ method: "POST" });
    expect(requests[0]!.url.href).toBe("https://auth.atlassian.com/oauth/token");
    expect(requests[0]!.headers["content-type"]).toBe("application/json");
    expect(JSON.parse(requests[0]!.body)).toEqual({
      grant_type: "refresh_token",
      refresh_token: "r1",
      client_id: "id",
      client_secret: "secret",
    });
    expect(persisted).toEqual(["r2"]);
    expect(requests[1]!.headers.authorization).toBe("Bearer new");
    expect(result.refreshedCredentials?.refreshToken).toBe("r2");
  });
});

describe("synchronize", () => {
  it("imports current pages and blog posts with their structure", async () => {
    const { client, requests } = confluence({
      pages: [
        {
          id: "1",
          title: "VPN",
          version: 7,
          body:
            "<h2>Set up &amp; use</h2><ul><li><p>Install</p></li><li>Run</li></ul>" +
            '<ac:structured-macro ac:name="code"><ac:parameter ac:name="language">bash</ac:parameter>' +
            "<ac:plain-text-body><![CDATA[a < b && run\nnext]]></ac:plain-text-body></ac:structured-macro>" +
            "<table><tbody><tr><th>Key</th><th>Value</th></tr></tbody></table>",
        },
      ],
      blogposts: [{ id: "2", title: "News" }],
    });

    const result = await sync(client);

    expect(result.artifacts).toEqual([
      {
        remoteId: pageId("1"),
        title: "VPN",
        text: "## Set up & use\n- Install\n- Run\na < b && run\nnext\nKey | Value |",
        canonicalUrl: "https://acme.atlassian.net/wiki/spaces/DOCS/pages/1/Title",
        revision: "7",
        updatedAt: "2026-01-02T03:04:05.678Z",
        metadata: { spaceId: "10", type: "page" },
      },
      expect.objectContaining({ remoteId: `blogpost:${CLOUD}:2`, title: "News", text: "Text 2" }),
    ]);
    expect(result.completeSnapshotStartedAt).toBe(NOW);
    expect(result.continuationRequired).toBe(false);
    expect(result.checkpoint).not.toHaveProperty("scanStartedAt");
    const lists = requests.filter(({ url }) => /\/spaces\/10\/(pages|blogposts)$/.test(url.pathname));
    expect(lists.map(({ url }) => url.searchParams.get("status"))).toEqual(["current", "current"]);
  });

  it("does not refetch the body of an unchanged page", async () => {
    const { client, requests } = confluence({ pages: [{ id: "1", version: 3 }, { id: "2", version: 4 }] });
    const result = await sync(client, { known: { [pageId("1")]: "3", [pageId("2")]: "3" } });

    expect(result.unchangedRemoteIds).toEqual([pageId("1")]);
    expect(result.artifacts.map((item) => item.remoteId)).toEqual([pageId("2")]);
    expect(requests.some(({ url }) => url.pathname.endsWith("/pages/1"))).toBe(false);
  });

  it("resumes a bounded claim until every item was seen exactly once", async () => {
    const { client } = confluence({ pages: range(1000, 130), blogposts: range(5000, 5) });
    const seen: string[] = [];
    let checkpoint: Record<string, unknown> = {};
    let result: ApplicationConnectorResult;
    let claims = 0;
    do {
      result = await sync(client, {
        checkpoint,
        scopes: [scope("10"), scope("11")],
        now: claims === 0 ? NOW : "2026-12-26T00:05:00.000Z",
      });
      claims += 1;
      expect(result.artifacts.length).toBeLessThanOrEqual(100);
      if (result.continuationRequired) expect(result.completeSnapshotStartedAt).toBeUndefined();
      seen.push(...result.artifacts.map((item) => item.remoteId));
      checkpoint = JSON.parse(JSON.stringify(result.checkpoint));
    } while (result.continuationRequired);

    // The fake serves the same content for both spaces, so each item comes twice.
    expect(seen).toHaveLength(270);
    expect(new Set(seen).size).toBe(135);
    expect(claims).toBeGreaterThan(2);
    expect(result.completeSnapshotStartedAt).toBe(NOW);
  });

  it("starts the next daily run from the beginning", async () => {
    const { client } = confluence({ pages: [{ id: "1" }] });
    const first = await sync(client);
    const later = "2026-12-27T00:00:00.000Z";
    const second = await sync(client, { checkpoint: first.checkpoint, now: later });
    expect(second.artifacts).toHaveLength(1);
    expect(second.completeSnapshotStartedAt).toBe(later);
  });

  it("skips restricted, unpublished and empty content, even when it was imported before", async () => {
    const { client, requests } = confluence({
      pages: [
        { id: "1", state: "VIEW_RESTRICTED" },
        { id: "2", parentId: "1", parentType: "page" },
        { id: "3", parentId: "50", parentType: "folder" },
        { id: "4", state: "EDIT_RESTRICTED" },
        { id: "5", body: "<p> </p>" },
        { id: "6", status: "draft" },
        { id: "7", parentId: "60", parentType: "database" },
      ],
      folders: [
        { id: "50", parentId: "51", parentType: "folder" },
        { id: "51", state: "VIEW_RESTRICTED" },
      ],
    });
    const result = await sync(client, { known: { [pageId("1")]: "1", [pageId("2")]: "1" } });

    expect(result.artifacts.map((item) => item.remoteId)).toEqual([pageId("4")]);
    expect(result.unchangedRemoteIds).toEqual([]);
    expect(result.skipped).toEqual([
      { remoteId: pageId("1"), reason: "view_restricted" },
      { remoteId: pageId("2"), reason: "view_restricted" },
      { remoteId: pageId("3"), reason: "view_restricted" },
      { remoteId: pageId("5"), reason: "empty_content" },
      { remoteId: pageId("6"), reason: "not_published" },
      { remoteId: pageId("7"), reason: "restriction_unverifiable" },
    ]);
    // A page that must not be imported never has its body read.
    expect(requests.some(({ url }) => url.pathname.endsWith("/pages/2"))).toBe(false);
  });

  it("skips one unreadable page but fails the run on a transient error", async () => {
    const pages = [{ id: "1" }, { id: "2" }];
    const failing = (status: number) =>
      confluence({ pages }, ({ url }) =>
        url.pathname.endsWith("/pages/1") ? fakeResponse({}, status) : undefined
      ).client;

    const result = await sync(failing(403));
    expect(result.skipped).toEqual([{ remoteId: pageId("1"), reason: "access_denied" }]);
    expect(result.artifacts).toHaveLength(1);
    await expect(sync(failing(503))).rejects.toThrow("503");
    await expect(sync(failing(429))).rejects.toThrow("rate limit");
    await expect(sync(failing(401))).rejects.toThrow("authorization");
  });

  it("lets an archived or deleted space fall out of the snapshot", async () => {
    const { client } = confluence({ pages: [{ id: "1" }], spaceStatus: { "10": "archived" } });
    const archived = await sync(client);
    expect(archived.artifacts).toEqual([]);
    expect(archived.completeSnapshotStartedAt).toBe(NOW);

    const gone = confluence({}, ({ url }) =>
      url.pathname.endsWith("/spaces/10") ? fakeResponse({}, 404) : undefined
    );
    expect((await sync(gone.client)).completeSnapshotStartedAt).toBe(NOW);
  });

  it("restarts the scan when a stored cursor is refused after a long pause", async () => {
    const { client } = confluence({ pages: [{ id: "1" }] }, ({ url }) =>
      url.searchParams.get("cursor") === "stale" ? fakeResponse({}, 400) : undefined
    );
    const checkpoint = {
      scanStartedAt: "2026-12-20T00:00:00.000Z",
      scopeIndex: 0,
      kind: "pages",
      cursor: "stale",
    };
    const result = await sync(client, { checkpoint });
    expect(result.artifacts).toHaveLength(1);
    expect(result.completeSnapshotStartedAt).toBe(NOW);
    // A refusal minutes into a scan is not an expired cursor: no endless restarts.
    await expect(
      sync(client, { checkpoint: { ...checkpoint, scanStartedAt: NOW } })
    ).rejects.toThrow("400");
  });
});
