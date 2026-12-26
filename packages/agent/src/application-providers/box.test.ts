import { describe, expect, it } from "vitest";
import type { SelectedApplicationScope } from "@agent-hub/core";
import type { ApplicationHttpResponse } from "../application-provider-http";
import { boxConnector } from "./box";
import {
  fakeConnection,
  fakeHttpClient,
  fakeImport,
  fakeResponse,
  type FakeRequest,
} from "./testing";

type Entry = Record<string, unknown> & { type: string; id: string; name: string };

const folder = (id: string, name: string): Entry => ({ type: "folder", id, name });
const file = (id: string, name: string, extra: Record<string, unknown> = {}): Entry => ({
  type: "file",
  id,
  name,
  sha1: `sha-${id}`,
  size: 100,
  item_status: "active",
  content_modified_at: "2026-02-03T10:53:43-08:00",
  permissions: { can_download: true },
  ...extra,
});

const scope = (id: string, label = id): SelectedApplicationScope => ({
  id: `folder:${id}`,
  label,
  kind: "folder",
  metadata: { folderId: id },
});

/** A Box account: folder contents by folder id, with marker pagination. */
function fakeBox(
  folders: Record<string, Entry[]>,
  options: {
    pageSize?: number;
    ancestors?: Record<string, string[]>;
    content?: (fileId: string) => ApplicationHttpResponse;
    override?: (request: FakeRequest) => ApplicationHttpResponse | undefined;
  } = {}
) {
  return fakeHttpClient((request) => {
    const overridden = options.override?.(request);
    if (overridden) return overridden;
    const { url } = request;
    if (url.hostname === "dl.boxcloud.com") {
      const fileId = url.pathname.split("/")[3]!;
      return options.content?.(fileId) ?? fakeResponse(`Text of ${fileId}`);
    }
    const download = url.pathname.match(/^\/2\.0\/files\/(\w+)\/content$/);
    if (download) {
      return fakeResponse("", 302, {
        location: `https://dl.boxcloud.com/d/1/${download[1]}/download`,
      });
    }
    const listing = url.pathname.match(/^\/2\.0\/folders\/(\w+)(\/items)?$/);
    const id = listing?.[1] ?? "";
    const entries = folders[id];
    if (!entries) return fakeResponse({ type: "error", status: 404, code: "not_found" }, 404);
    if (!listing![2]) {
      return fakeResponse({
        type: "folder",
        id,
        item_status: "active",
        path_collection: {
          entries: (options.ancestors?.[id] ?? []).map((ancestor) => ({
            type: "folder",
            id: ancestor,
          })),
        },
      });
    }
    const start = Number(url.searchParams.get("marker") ?? 0);
    const size = options.pageSize ?? Number(url.searchParams.get("limit"));
    return fakeResponse({
      entries: entries.slice(start, start + size),
      limit: size,
      next_marker: start + size < entries.length ? String(start + size) : null,
    });
  });
}

function sync(
  client: ReturnType<typeof fakeBox>["client"],
  scopes: SelectedApplicationScope[],
  options: {
    checkpoint?: Record<string, unknown>;
    known?: Record<string, { revision: string | null; contentHash: string }>;
    credentials?: Parameters<typeof fakeConnection>[1];
  } = {}
) {
  return boxConnector(client).synchronize({
    connection: fakeConnection("box", options.credentials),
    applicationImport: fakeImport(scopes, options.checkpoint),
    syncStartedAt: "2026-03-01T00:00:00.000Z",
    knownArtifacts: options.known ?? {},
  });
}

/** Runs claims until the scan completes, persisting checkpoints as JSON. */
async function syncToEnd(
  client: ReturnType<typeof fakeBox>["client"],
  scopes: SelectedApplicationScope[]
) {
  const results = [];
  let checkpoint: Record<string, unknown> = {};
  do {
    const result = await sync(client, scopes, { checkpoint });
    results.push(result);
    checkpoint = JSON.parse(JSON.stringify(result.checkpoint));
  } while (results.at(-1)!.continuationRequired && results.length < 100);
  return results;
}

const downloads = (requests: FakeRequest[]) =>
  requests.filter((request) => request.url.pathname.endsWith("/content"));

describe("boxConnector discovery", () => {
  it("lists folders breadth first by path, across pages, without files", async () => {
    const { client, requests } = fakeBox(
      {
        "0": [folder("1", "Handbook"), file("9", "a.txt"), folder("2", "Legal")],
        "1": [folder("3", "Policies")],
        "2": [],
        "3": [],
      },
      { pageSize: 1 }
    );
    const { scopes } = await boxConnector(client).discoverScopes({
      connection: fakeConnection("box"),
    });
    expect(scopes.map(({ id, label, parentId }) => [id, label, parentId])).toEqual([
      ["folder:0", "All files", null],
      ["folder:1", "Handbook", "folder:0"],
      ["folder:2", "Legal", "folder:0"],
      ["folder:3", "Handbook / Policies", "folder:1"],
    ]);
    expect(scopes[3]).toMatchObject({ kind: "folder", metadata: { folderId: "3" } });
    expect(requests[0]!.url.searchParams.get("usemarker")).toBe("true");
  });

  it("stops at 500 options and at a bounded number of requests", async () => {
    const wide = fakeBox({
      "0": Array.from({ length: 900 }, (_, index) => folder(`f${index}`, `F${index}`)),
    });
    const { scopes } = await boxConnector(wide.client).discoverScopes({
      connection: fakeConnection("box"),
    });
    expect(scopes).toHaveLength(500);

    const deep = fakeHttpClient((request) => {
      const id = Number(request.url.pathname.split("/")[3]);
      return fakeResponse({ entries: [folder(String(id + 1), "Next")], next_marker: null });
    });
    await boxConnector(deep.client).discoverScopes({ connection: fakeConnection("box") });
    expect(deep.requests.length).toBeLessThanOrEqual(100);
  });

  it("offers the rest when one folder refuses to be listed", async () => {
    const { client } = fakeBox(
      { "0": [folder("1", "Closed"), folder("2", "Open")], "2": [folder("3", "Inner")], "3": [] },
      {
        override: ({ url }) =>
          url.pathname.includes("/folders/1/") ? fakeResponse({}, 403) : undefined,
      }
    );
    const { scopes } = await boxConnector(client).discoverScopes({
      connection: fakeConnection("box"),
    });
    expect(scopes.map((option) => option.label)).toContain("Open / Inner");
  });
});

describe("boxConnector synchronization", () => {
  it("imports files recursively and completes the snapshot", async () => {
    const { client, requests } = fakeBox({
      "1": [file("10", "Welcome.txt"), folder("2", "Policies")],
      "2": [file("20", "Leave.md")],
    });
    const result = await sync(client, [scope("1")]);
    expect(result.artifacts).toEqual([
      {
        remoteId: "file:10",
        title: "Welcome.txt",
        text: "Text of 10",
        canonicalUrl: "https://app.box.com/file/10",
        revision: "sha-10:Welcome.txt",
        updatedAt: "2026-02-03T10:53:43-08:00",
        metadata: { folderId: "1" },
      },
      expect.objectContaining({ remoteId: "file:20", text: "Text of 20" }),
    ]);
    expect(result).toMatchObject({
      continuationRequired: false,
      completeSnapshotStartedAt: "2026-03-01T00:00:00.000Z",
      checkpoint: {},
    });
    expect(requests.every((request) => request.method === "GET")).toBe(true);
    const signed = requests.filter(({ url }) => url.hostname === "dl.boxcloud.com");
    expect(signed).toHaveLength(2);
    expect(signed.every(({ headers }) => !("authorization" in headers))).toBe(true);
  });

  it("does not download unchanged files, and refetches a renamed one", async () => {
    const { client, requests } = fakeBox({ "1": [file("10", "a.txt"), file("11", "new.txt")] });
    const result = await sync(client, [scope("1")], {
      known: {
        "file:10": { revision: "sha-10:a.txt", contentHash: "x" },
        "file:11": { revision: "sha-11:old.txt", contentHash: "x" },
      },
    });
    expect(result.unchangedRemoteIds).toEqual(["file:10"]);
    expect(result.artifacts.map((item) => item.remoteId)).toEqual(["file:11"]);
    expect(downloads(requests)).toHaveLength(1);
  });

  it("resumes bounded claims to completion with nothing lost or duplicated", async () => {
    const files = Array.from({ length: 60 }, (_, index) => file(`a${index}`, `a${index}.txt`));
    const { client, requests } = fakeBox(
      {
        "1": [folder("2", "Sub"), ...files],
        "2": [folder("3", "Deep"), file("b1", "b1.txt")],
        "3": [file("c1", "c1.txt")],
      },
      { pageSize: 40 }
    );
    const results = await syncToEnd(client, [scope("1")]);
    expect(results.length).toBeGreaterThan(2);
    for (const result of results) {
      expect(result.artifacts.length).toBeLessThanOrEqual(25);
      expect(result.completeSnapshotStartedAt).toBe(
        result.continuationRequired ? undefined : "2026-03-01T00:00:00.000Z"
      );
    }
    const ids = results.flatMap((result) => result.artifacts.map((item) => item.remoteId));
    expect(ids).toHaveLength(62);
    expect(new Set(ids).size).toBe(62);
    expect(downloads(requests)).toHaveLength(62);
  });

  it("keeps the scan start of the first claim", async () => {
    const { client } = fakeBox({ "1": [] });
    const result = await sync(client, [scope("1")], {
      checkpoint: {
        scanStartedAt: "2026-02-28T00:00:00.000Z",
        folders: [{ id: "1", marker: "", done: [] }],
      },
    });
    expect(result.completeSnapshotStartedAt).toBe("2026-02-28T00:00:00.000Z");
  });

  it("lists a folder again from its start when Box no longer accepts the marker", async () => {
    const { client } = fakeBox(
      { "1": [file("10", "a.txt")] },
      {
        override: ({ url }) =>
          url.searchParams.get("marker") === "stale" ? fakeResponse({}, 400) : undefined,
      }
    );
    const result = await sync(client, [scope("1")], {
      checkpoint: {
        scanStartedAt: "2026-02-28T00:00:00.000Z",
        folders: [{ id: "1", marker: "stale", done: [] }],
      },
    });
    expect(result.artifacts).toHaveLength(1);
    expect(result.continuationRequired).toBe(false);
  });

  it("reads overlapping selections once", async () => {
    const { client, requests } = fakeBox(
      { "0": [folder("1", "Handbook")], "1": [file("10", "a.txt")] },
      { ancestors: { "1": ["0"] } }
    );
    const result = await sync(client, [scope("1"), scope("0")]);
    expect(result.artifacts).toHaveLength(1);
    expect(downloads(requests)).toHaveLength(1);
  });

  it("completes the snapshot without a folder deleted at Box, so its files go", async () => {
    const { client } = fakeBox({ "1": [file("10", "a.txt")] });
    const result = await sync(client, [scope("1"), scope("gone")]);
    expect(result.artifacts).toHaveLength(1);
    expect(result.completeSnapshotStartedAt).toBeDefined();
  });

  it("reports a folder that refuses to be listed", async () => {
    const { client } = fakeBox(
      { "1": [folder("2", "Closed"), file("10", "a.txt")] },
      { override: ({ url }) => (url.pathname.endsWith("/2/items") ? fakeResponse({}, 403) : undefined) }
    );
    const result = await sync(client, [scope("1")]);
    expect(result.artifacts).toHaveLength(1);
    expect(result.skipped).toEqual([{ remoteId: null, reason: "folder_access_denied" }]);
  });

  it("skips what must not be in knowledge, without downloading it", async () => {
    const { client, requests } = fakeBox({
      "1": [
        file("1", "note.boxnote"),
        file("2", "view-only.pdf", { permissions: { can_download: false } }),
        file("3", "trashed.txt", { item_status: "trashed" }),
        file("4", "huge.pdf", { size: 21 * 1024 * 1024 }),
        { type: "web_link", id: "5", name: "Link" },
      ],
    });
    const result = await sync(client, [scope("1")]);
    expect(result.artifacts).toEqual([]);
    expect(result.skipped).toEqual([
      { remoteId: "file:1", reason: "unsupported_file_type" },
      { remoteId: "file:2", reason: "download_not_permitted" },
      { remoteId: "file:3", reason: "not_active" },
      { remoteId: "file:4", reason: "file_too_large" },
    ]);
    expect(downloads(requests)).toHaveLength(0);
  });

  it("skips an empty file and one whose download is refused", async () => {
    const { client } = fakeBox(
      { "1": [file("10", "empty.txt"), file("11", "refused.txt"), file("12", "ok.txt")] },
      {
        content: (id) => fakeResponse(id === "10" ? "  " : "Body"),
        override: ({ url }) =>
          url.pathname === "/2.0/files/11/content" ? fakeResponse({}, 403) : undefined,
      }
    );
    const result = await sync(client, [scope("1")]);
    expect(result.artifacts.map((item) => item.remoteId)).toEqual(["file:12"]);
    expect(result.skipped?.map((item) => item.remoteId)).toEqual(["file:10", "file:11"]);
  });

  it.each([
    [202, { "retry-after": "5" }],
    [429, { "retry-after": "5" }],
    [500, {}],
    [401, {}],
  ])("fails the claim instead of dropping the file on HTTP %i", async (status, headers) => {
    const { client } = fakeBox(
      { "1": [file("10", "a.txt")] },
      {
        override: ({ url }) =>
          url.pathname.endsWith("/content") ? fakeResponse("", status, headers) : undefined,
      }
    );
    await expect(sync(client, [scope("1")])).rejects.toThrow();
  });
});

describe("boxConnector credentials", () => {
  const expired = {
    expiresAt: "2020-01-01T00:00:00.000Z",
    refreshToken: "refresh-1",
    clientId: "client",
    clientSecret: "secret",
  };
  const tokenResponse = ({ url }: FakeRequest) =>
    url.pathname === "/oauth2/token"
      ? fakeResponse({ access_token: "fresh", expires_in: 3600, refresh_token: "refresh-2" })
      : url.pathname === "/oauth2/revoke"
        ? fakeResponse("")
        : undefined;

  it("rotates the single-use refresh token", async () => {
    const { client, requests } = fakeBox({ "1": [] }, { override: tokenResponse });
    const result = await sync(client, [scope("1")], { credentials: expired });
    expect(requests[0]).toMatchObject({ method: "POST" });
    expect(requests[0]!.url.href).toBe("https://api.box.com/oauth2/token");
    expect(Object.fromEntries(new URLSearchParams(requests[0]!.body))).toEqual({
      grant_type: "refresh_token",
      refresh_token: "refresh-1",
      client_id: "client",
      client_secret: "secret",
    });
    expect(result.refreshedCredentials).toMatchObject({
      accessToken: "fresh",
      refreshToken: "refresh-2",
    });
  });

  it("revokes a live access token, renewing an expired one first", async () => {
    const { client, requests } = fakeBox({}, { override: tokenResponse });
    await boxConnector(client).revoke!({ connection: fakeConnection("box", expired) });
    expect(requests.at(-1)!.url.href).toBe("https://api.box.com/oauth2/revoke");
    expect(Object.fromEntries(new URLSearchParams(requests.at(-1)!.body))).toEqual({
      client_id: "client",
      client_secret: "secret",
      token: "fresh",
    });
  });

  it("treats an already dead grant as revoked, and reports an outage", async () => {
    const answer = (status: number) =>
      boxConnector(fakeHttpClient(() => fakeResponse("{}", status)).client).revoke!({
        connection: fakeConnection("box", { clientId: "client", clientSecret: "secret" }),
      });
    await expect(answer(400)).resolves.toBeUndefined();
    await expect(answer(503)).rejects.toThrow("503");
  });
});
