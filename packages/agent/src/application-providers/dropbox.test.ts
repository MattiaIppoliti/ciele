import type { SelectedApplicationScope } from "@agent-hub/core";
import { describe, expect, it } from "vitest";
import type { ApplicationConnectorResult } from "../application-connectors";
import { dropboxConnector } from "./dropbox";
import {
  fakeConnection,
  fakeHttpClient,
  fakeImport,
  fakeResponse,
  type FakeRequest,
} from "./testing";

const ROOT = "3235641";
const STARTED = "2026-02-01T00:00:00.000Z";

// Entry shapes copied from the /2/files/list_folder reference.
const file = (path: string, over: Record<string, unknown> = {}) => ({
  ".tag": "file",
  client_modified: "2015-05-12T15:50:38Z",
  content_hash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  id: `id:${path.toLowerCase().replace(/[^a-z0-9]/g, "_")}`,
  is_downloadable: true,
  name: path.split("/").at(-1),
  path_display: path,
  path_lower: path.toLowerCase(),
  rev: "a1c10ce0dd78",
  server_modified: "2015-05-12T15:50:38Z",
  size: 7212,
  ...over,
});
const folder = (path: string, id: string) => ({
  ".tag": "folder",
  id,
  name: path.split("/").at(-1),
  path_display: path,
  path_lower: path.toLowerCase(),
});
const deleted = (path: string) => ({
  ".tag": "deleted",
  name: path.split("/").at(-1),
  path_display: path,
  path_lower: path.toLowerCase(),
});
const page = (entries: unknown[], cursor: string, has_more = false) =>
  fakeResponse({ entries, cursor, has_more });
const endpointError = (summary: string, error: unknown) =>
  fakeResponse({ error_summary: summary, error }, 409);
const NOT_FOUND = endpointError("path/not_found/..", {
  ".tag": "path",
  path: { ".tag": "not_found" },
});
const RESET = endpointError("reset/..", { ".tag": "reset" });

const scope = (path: string, folderId: string): SelectedApplicationScope => ({
  id: `folder:${folderId || "root"}`,
  label: path || "All files",
  kind: "folder",
  metadata: { folderId, path },
});
const POLICIES = scope("/policies", "id:policies");
const revision = (name: string) => `a1c10ce0dd78:${name}`;

/** A Dropbox whose listings are answered by `list`; downloads echo their argument. */
function dropbox(
  list: (body: Record<string, unknown>, request: FakeRequest) => ReturnType<typeof fakeResponse>,
  download: (arg: { path: string }) => ReturnType<typeof fakeResponse> = (arg) =>
    fakeResponse(`Body of ${arg.path}`)
) {
  const http = fakeHttpClient((request) => {
    if (request.url.pathname === "/2/users/get_current_account") {
      return fakeResponse({
        account_id: "dbid:AAH4f99T0taONIb-OurWxbNQ6ywGRopQngc",
        root_info: { ".tag": "user", home_namespace_id: ROOT, root_namespace_id: ROOT },
      });
    }
    if (request.url.hostname === "content.dropboxapi.com") {
      return download(JSON.parse(request.headers["dropbox-api-arg"]!));
    }
    return list(JSON.parse(request.body), request);
  });
  const calls = (path: string) => http.requests.filter((r) => r.url.pathname === path);
  return { ...http, calls, connector: dropboxConnector(http.client) };
}

function sync(
  connector: ReturnType<typeof dropboxConnector>,
  scopes: SelectedApplicationScope[],
  checkpoint: Record<string, unknown> = {},
  known: Record<string, string> = {},
  syncStartedAt = STARTED
): Promise<ApplicationConnectorResult> {
  return connector.synchronize({
    connection: fakeConnection("dropbox"),
    applicationImport: fakeImport(scopes, checkpoint),
    syncStartedAt,
    knownArtifacts: Object.fromEntries(
      Object.entries(known).map(([id, rev]) => [id, { revision: rev, contentHash: "" }])
    ),
  });
}

/** The checkpoint a finished run leaves for one selected folder. */
const finished = (...scopes: SelectedApplicationScope[]) => ({
  rootNamespaceId: ROOT,
  cursors: Object.fromEntries(scopes.map((item) => [item.id, `cursor-${item.id}`])),
});

describe("dropbox discovery", () => {
  it("lists folders breadth first across pages, rooted at the team space", async () => {
    const { connector, calls } = dropbox((body) => {
      if (body.cursor === "top-2") return page([folder("/Sales", "id:sales")], "end");
      if (body.path === "") {
        return page([folder("/HR", "id:hr"), file("/readme.txt")], "top-2", true);
      }
      if (body.path === "id:hr") return page([folder("/HR/Leave", "id:leave")], "end");
      return page([], "end");
    });

    const { scopes } = await connector.discoverScopes({ connection: fakeConnection("dropbox") });

    expect(scopes.map(({ id, label, parentId }) => [id, label, parentId])).toEqual([
      ["folder:root", "All files", null],
      ["folder:id:hr", "/HR", "folder:root"],
      ["folder:id:sales", "/Sales", "folder:root"],
      ["folder:id:leave", "/HR/Leave", "folder:id:hr"],
    ]);
    expect(scopes[1]!.metadata).toEqual({ folderId: "id:hr", path: "/hr" });
    const [first] = calls("/2/files/list_folder");
    expect(first!.method).toBe("POST");
    expect(first!.headers["dropbox-api-path-root"]).toBe(`{".tag":"root","root":"${ROOT}"}`);
  });

  it("stops at 500 options and 100 requests", async () => {
    let made = 0;
    const wide = dropbox(() =>
      page(Array.from({ length: 300 }, () => folder(`/f${made}`, `id:${made++}`)), "c", true)
    );
    const result = await wide.connector.discoverScopes({ connection: fakeConnection("dropbox") });
    expect(result.scopes).toHaveLength(500);

    let depth = 0;
    const deep = dropbox(() => page([folder(`/f${depth}`, `id:${depth++}`)], "c"));
    await deep.connector.discoverScopes({ connection: fakeConnection("dropbox") });
    expect(deep.calls("/2/files/list_folder")).toHaveLength(100);
  });
});

describe("dropbox synchronize", () => {
  it("imports the files of a folder tree and leaves a cursor for the next run", async () => {
    const { connector, calls } = dropbox(() =>
      page(
        [
          folder("/Policies", "id:policies"),
          file("/Policies/Città.txt", { id: "id:citta", preview_url: "https://www.dropbox.com/p/1" }),
        ],
        "after"
      )
    );

    const result = await sync(connector, [POLICIES]);

    expect(result.artifacts).toEqual([
      {
        remoteId: "/policies/città.txt",
        title: "Città.txt",
        text: "Body of id:citta",
        canonicalUrl: "https://www.dropbox.com/p/1",
        revision: revision("Città.txt"),
        updatedAt: "2015-05-12T15:50:38Z",
        metadata: { fileId: "id:citta", path: "/Policies/Città.txt" },
      },
    ]);
    expect(JSON.parse(calls("/2/files/list_folder")[0]!.body)).toEqual({
      path: "id:policies",
      recursive: true,
      limit: 25,
    });
    const [download] = calls("/2/files/download");
    expect(download!.method).toBe("POST");
    expect(download!.headers).toMatchObject({
      authorization: "Bearer token",
      "dropbox-api-arg": '{"path":"id:citta"}',
      "dropbox-api-path-root": `{".tag":"root","root":"${ROOT}"}`,
    });
    expect(result.checkpoint).toEqual({
      rootNamespaceId: ROOT,
      cursors: { "folder:id:policies": "after" },
    });
    expect(result.continuationRequired).toBe(false);
    expect(result.completeSnapshotStartedAt).toBe(STARTED);
  });

  it("does not download an unchanged file, and does after a rename in place", async () => {
    const { connector, calls } = dropbox(() =>
      page([file("/Policies/a.txt"), file("/Policies/B.txt")], "after")
    );

    const result = await sync(connector, [POLICIES], {}, {
      "/policies/a.txt": revision("a.txt"),
      "/policies/b.txt": revision("b.txt"),
    });

    expect(result.unchangedRemoteIds).toEqual(["/policies/a.txt"]);
    expect(result.artifacts.map((item) => item.title)).toEqual(["B.txt"]);
    expect(calls("/2/files/download")).toHaveLength(1);
  });

  it("exports Paper docs as Markdown and skips what it cannot read", async () => {
    const online = { is_downloadable: false };
    const { connector, calls } = dropbox(
      () =>
        page(
          [
            file("/Policies/Plan.paper", {
              ...online,
              id: "id:plan",
              export_info: { export_as: "html", export_options: ["html", "markdown"] },
            }),
            file("/Policies/Form.gform", online),
            file("/Policies/photo.jpg"),
            file("/Policies/huge.pdf", { size: 21 * 1024 * 1024 }),
            file("/Policies/blank.txt", { id: "id:blank" }),
            file("/Policies/gone.txt", { id: "id:gone" }),
          ],
          "after"
        ),
      (arg) =>
        arg.path === "id:blank"
          ? fakeResponse("  \n")
          : arg.path === "id:gone"
            ? NOT_FOUND
            : fakeResponse("# Plan")
    );

    const result = await sync(connector, [POLICIES]);

    expect(result.artifacts).toMatchObject([
      { title: "Plan.paper", text: "# Plan", canonicalUrl: null },
    ]);
    expect(calls("/2/files/export")[0]!.headers["dropbox-api-arg"]).toBe(
      '{"path":"id:plan","export_format":"markdown"}'
    );
    expect(result.skipped).toEqual([
      { remoteId: "/policies/form.gform", reason: "unsupported_file_type" },
      { remoteId: "/policies/photo.jpg", reason: "unsupported_file_type" },
      { remoteId: "/policies/huge.pdf", reason: "file_too_large" },
      { remoteId: "/policies/blank.txt", reason: expect.any(String) },
      { remoteId: "/policies/gone.txt", reason: "download_or_extraction_failed" },
    ]);
    expect(calls("/2/files/download")).toHaveLength(2);
  });

  it("lets a rate limit fail the claim instead of dropping the file", async () => {
    const { connector } = dropbox(
      () => page([file("/Policies/a.txt")], "after"),
      () => fakeResponse({ error_summary: "too_many_requests/.." }, 429, { "retry-after": "7" })
    );
    await expect(sync(connector, [POLICIES])).rejects.toMatchObject({ retryAfterMs: 7000 });
  });

  it("resumes a bounded scan of several folders with nothing lost or repeated", async () => {
    const other = scope("/other", "id:other");
    const nested = scope("/policies/old", "id:old");
    // Three pages of 20 files in one folder, one page in the other.
    const { connector, calls } = dropbox((body) => {
      if (body.path === "id:other") return page([file("/Other/z.txt")], "other-end");
      const index = body.path === "id:policies" ? 0 : Number(String(body.cursor).split("-")[1]);
      return page(
        Array.from({ length: 20 }, (_, n) => file(`/Policies/${index}-${n}.txt`)),
        `p-${index + 1}`,
        index < 2
      );
    });

    const seen: string[] = [];
    let checkpoint: Record<string, unknown> = {};
    let result: ApplicationConnectorResult;
    let claims = 0;
    do {
      claims += 1;
      result = await sync(connector, [POLICIES, other, nested], checkpoint, {}, `claim-${claims}`);
      seen.push(...result.artifacts.map((item) => item.remoteId));
      checkpoint = JSON.parse(JSON.stringify(result.checkpoint)) as Record<string, unknown>;
      if (result.continuationRequired) expect(result.completeSnapshotStartedAt).toBeUndefined();
    } while (result.continuationRequired);

    expect(claims).toBe(2);
    expect(seen).toHaveLength(61);
    expect(new Set(seen).size).toBe(61);
    expect(result.completeSnapshotStartedAt).toBe("claim-1");
    expect(checkpoint).toEqual({
      rootNamespaceId: ROOT,
      cursors: { "folder:id:policies": "p-3", "folder:id:other": "other-end" },
    });
    // The nested folder is covered by its parent.
    expect(calls("/2/files/list_folder").map((r) => JSON.parse(r.body).path)).toEqual([
      "id:policies",
      "id:other",
    ]);
  });

  it("reads only changes on the next run, removing deleted files and folders", async () => {
    const { connector, calls } = dropbox(() =>
      page(
        [
          deleted("/Policies/a.txt"),
          deleted("/Policies/Old"),
          file("/Policies/Old/kept.txt"),
          deleted("/Policies/moved.txt"),
          file("/Policies/moved.txt"),
          file("/Policies/new.txt"),
          deleted("/Policies/new.txt"),
        ],
        "later"
      )
    );

    const result = await sync(connector, [POLICIES], finished(POLICIES), {
      "/policies/a.txt": revision("a.txt"),
      "/policies/old/one.txt": revision("one.txt"),
      "/policies/old/deep/two.txt": revision("two.txt"),
      "/policies/older.txt": revision("older.txt"),
    });

    expect(JSON.parse(calls("/2/files/list_folder/continue")[0]!.body)).toEqual({
      cursor: "cursor-folder:id:policies",
    });
    expect([...result.deletedRemoteIds!].sort()).toEqual([
      "/policies/a.txt",
      "/policies/new.txt",
      "/policies/old",
      "/policies/old/deep/two.txt",
      "/policies/old/one.txt",
    ]);
    expect(result.artifacts.map((item) => item.remoteId).sort()).toEqual([
      "/policies/moved.txt",
      "/policies/old/kept.txt",
    ]);
    expect(result.completeSnapshotStartedAt).toBeUndefined();
    expect(result.checkpoint).toEqual({
      rootNamespaceId: ROOT,
      cursors: { "folder:id:policies": "later" },
    });
  });

  it.each([
    ["an expired cursor", RESET],
    ["a moved or deleted folder", NOT_FOUND],
  ])("rescans everything after %s", async (_, refusal) => {
    const { connector } = dropbox((body) =>
      body.cursor ? refusal : page([file("/Policies/a.txt")], "fresh")
    );
    const known = { "/policies/a.txt": revision("a.txt"), "/policies/b.txt": revision("b.txt") };

    const interrupted = await sync(connector, [POLICIES], finished(POLICIES), known);
    expect(interrupted).toMatchObject({
      continuationRequired: true,
      checkpoint: {},
      artifacts: [],
      deletedRemoteIds: [],
    });

    const rescan = await sync(connector, [POLICIES], interrupted.checkpoint, known, "claim-2");
    expect(rescan).toMatchObject({
      unchangedRemoteIds: ["/policies/a.txt"],
      continuationRequired: false,
      // The sync service removes b.txt: this scan never saw it.
      completeSnapshotStartedAt: "claim-2",
    });
  });

  it("empties a folder that is gone, and looks for it again next time", async () => {
    let exists = false;
    const { connector } = dropbox(() =>
      exists ? page([file("/Policies/a.txt")], "fresh") : NOT_FOUND
    );

    const gone = await sync(connector, [POLICIES]);
    expect(gone).toMatchObject({
      skipped: [{ remoteId: null, reason: "folder_not_found" }],
      continuationRequired: false,
      completeSnapshotStartedAt: STARTED,
    });

    exists = true;
    const back = await sync(connector, [POLICIES], gone.checkpoint);
    expect(back.artifacts).toHaveLength(1);
  });

  it("starts over when the account moves to another root namespace", async () => {
    const { connector, calls } = dropbox(() => page([], "fresh"));
    const result = await sync(connector, [POLICIES], {
      ...finished(POLICIES),
      rootNamespaceId: "7",
    });
    expect(calls("/2/files/list_folder")).toHaveLength(1);
    expect(result.completeSnapshotStartedAt).toBe(STARTED);
  });
});

describe("dropbox tokens", () => {
  const expired = fakeConnection("dropbox", {
    expiresAt: "2020-01-01T00:00:00.000Z",
    refreshToken: "refresh",
    clientId: "key",
    clientSecret: "secret",
  });
  const refreshing = (answer: (request: FakeRequest) => ReturnType<typeof fakeResponse>) =>
    fakeHttpClient((request) =>
      request.url.pathname === "/oauth2/token"
        ? fakeResponse({ access_token: "sl.new", expires_in: 14400, token_type: "bearer" })
        : answer(request)
    );

  it("refreshes an expired token and keeps the refresh token", async () => {
    const http = refreshing((request) =>
      request.url.pathname.endsWith("get_current_account")
        ? fakeResponse({ root_info: { root_namespace_id: ROOT } })
        : page([], "end")
    );
    const result = await dropboxConnector(http.client).discoverScopes({ connection: expired });

    const [refresh, account] = http.requests;
    expect(refresh!.url.href).toBe("https://api.dropboxapi.com/oauth2/token");
    expect(Object.fromEntries(new URLSearchParams(refresh!.body))).toEqual({
      grant_type: "refresh_token",
      refresh_token: "refresh",
      client_id: "key",
      client_secret: "secret",
    });
    expect(account!.headers.authorization).toBe("Bearer sl.new");
    expect(result.refreshedCredentials).toMatchObject({
      accessToken: "sl.new",
      refreshToken: "refresh",
    });
  });

  it("revokes with a live token, and accepts one already revoked", async () => {
    const http = refreshing(() => fakeResponse("null"));
    await dropboxConnector(http.client).revoke!({ connection: expired });
    expect(http.requests.at(-1)).toMatchObject({
      method: "POST",
      body: "",
      headers: { authorization: "Bearer sl.new" },
    });
    expect(http.requests.at(-1)!.url.href).toBe("https://api.dropboxapi.com/2/auth/token/revoke");

    const revoke = (status: number) =>
      dropboxConnector(fakeHttpClient(() => fakeResponse({}, status)).client).revoke!({
        connection: fakeConnection("dropbox"),
      });
    await expect(revoke(401)).resolves.toBeUndefined();
    await expect(revoke(500)).rejects.toThrow("HTTP 500");
  });
});
