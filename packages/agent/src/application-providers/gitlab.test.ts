import { describe, expect, it } from "vitest";
import type { SelectedApplicationScope } from "@agent-hub/core";
import type { ApplicationConnectorResult } from "../application-connectors";
import { PROVIDER_PAGE_BUDGET, type ApplicationHttpResponse } from "../application-provider-http";
import { gitLabConnector } from "./gitlab";
import {
  fakeConnection,
  fakeHttpClient,
  fakeImport,
  fakeResponse,
  type FakeRequest,
} from "./testing";

const START = "2026-06-01T00:00:00.000Z";
const COMMIT = "7b5c3cc8be40ee161ae89a06bba6229da1032a0c";
const API = "/api/v4/projects";

const projectBody = (id = 1, extra: Record<string, unknown> = {}) => ({
  id,
  path_with_namespace: `acme/docs/handbook-${id}`,
  web_url: `https://gitlab.com/acme/docs/handbook-${id}`,
  default_branch: "main",
  visibility: "private",
  archived: false,
  empty_repo: false,
  marked_for_deletion_on: null,
  repository_access_level: "enabled",
  wiki_access_level: "enabled",
  ...extra,
});
const scope = (id = 1): SelectedApplicationScope => ({
  id: `project:${id}`,
  label: `acme/docs/handbook-${id}`,
  kind: "project",
  metadata: { projectId: String(id) },
});
const blob = (path: string, id = `sha-${path}`, mode = "100644") => ({
  id,
  name: path.split("/").at(-1),
  type: "blob",
  path,
  mode,
});
const wikiPage = (slug: string, content = `Body of ${slug}`, extra = {}) => ({
  format: "markdown",
  slug,
  title: slug.split("/").at(-1),
  wiki_page_meta_id: 1,
  content,
  encoding: "UTF-8",
  front_matter: {},
  ...extra,
});
const message = (text: string, status: number) => fakeResponse({ message: text }, status);
const forbidden = () => message("403 Forbidden", 403);

interface Fixture {
  project?: Record<string, unknown>;
  tree?: unknown[];
  wiki?: ReturnType<typeof wikiPage>[];
  files?: Record<string, string>;
  /** Answers first; undefined falls through to the fixture. */
  override?: (request: FakeRequest, path: string) => ApplicationHttpResponse | undefined;
}

/** Every project of the fake serves the same tree and wiki. */
function gitLab({ project, tree = [], wiki = [], files = {}, override }: Fixture) {
  return fakeHttpClient((request) => {
    const { pathname, searchParams } = request.url;
    const [, id, path = ""] = new RegExp(`^${API}/(\\d+)/?(.*)$`).exec(pathname) ?? [];
    const answer = override?.(request, path);
    if (answer) return answer;
    if (path === "") return fakeResponse(projectBody(Number(id), project));
    if (path === "repository/branches/main") {
      return fakeResponse({ name: "main", commit: { id: COMMIT } });
    }
    if (path === "repository/tree") {
      expect(searchParams.get("ref")).toBe(COMMIT);
      expect(searchParams.get("recursive")).toBe("true");
      const from = Number(searchParams.get("page_token") ?? 0);
      const size = Number(searchParams.get("per_page"));
      const next = new URL(request.url);
      next.searchParams.set("page_token", String(from + size));
      return fakeResponse(
        tree.slice(from, from + size),
        200,
        from + size < tree.length ? { link: `<${next}>; rel="next"` } : {}
      );
    }
    if (path === "wikis") {
      const withContent = searchParams.get("with_content") === "true";
      return fakeResponse(withContent ? wiki : wiki.map((page) => ({ ...page, content: undefined })));
    }
    const sha = /^repository\/blobs\/(.+)\/raw$/.exec(path)?.[1];
    if (sha) return fakeResponse(files[decodeURIComponent(sha)] ?? `Text of ${sha}`);
    const page = wiki.find(({ slug }) => path === `wikis/${encodeURIComponent(slug)}`);
    return page ? fakeResponse(page) : message("404 Not Found", 404);
  });
}

function sync(
  http: ReturnType<typeof fakeHttpClient>,
  options: {
    scopes?: SelectedApplicationScope[];
    checkpoint?: Record<string, unknown>;
    known?: Record<string, string>;
  } = {}
) {
  return gitLabConnector(http.client).synchronize({
    connection: fakeConnection("gitlab"),
    applicationImport: fakeImport(options.scopes ?? [scope()], options.checkpoint),
    syncStartedAt: START,
    knownArtifacts: Object.fromEntries(
      Object.entries(options.known ?? {}).map(([id, revision]) => [
        id,
        { revision, contentHash: "hash" },
      ])
    ),
  });
}

async function syncAll(http: ReturnType<typeof fakeHttpClient>, scopes?: SelectedApplicationScope[]) {
  const claims: ApplicationConnectorResult[] = [];
  let checkpoint: Record<string, unknown> | undefined;
  do {
    // The stored checkpoint is JSON.
    claims.push(await sync(http, { scopes, checkpoint }));
    checkpoint = JSON.parse(JSON.stringify(claims.at(-1)!.checkpoint));
  } while (claims.at(-1)!.continuationRequired && claims.length < 50);
  return { claims, ids: claims.flatMap((claim) => claim.artifacts.map((item) => item.remoteId)) };
}

const requested = (http: ReturnType<typeof fakeHttpClient>, part: string) =>
  http.requests.filter(({ url }) => url.pathname.includes(part));

describe("gitLabConnector discovery", () => {
  it("pages through the projects the account can read files in", async () => {
    const http = fakeHttpClient(({ url }) =>
      url.searchParams.get("id_before")
        ? fakeResponse([projectBody(1)])
        : fakeResponse(
            [
              projectBody(4, { marked_for_deletion_on: "2026-04-03" }),
              projectBody(3, { repository_access_level: "disabled", wiki_access_level: "disabled" }),
              projectBody(2),
            ],
            200,
            { link: `<https://gitlab.com${API}?membership=true&id_before=2>; rel="next"` }
          )
    );
    const { scopes } = await gitLabConnector(http.client).discoverScopes({
      connection: fakeConnection("gitlab"),
    });
    expect(scopes).toEqual(
      [1, 2].map((id) => ({
        id: `project:${id}`,
        label: `acme/docs/handbook-${id}`,
        kind: "project",
        parentId: null,
        metadata: { projectId: String(id) },
      }))
    );
    expect(Object.fromEntries(http.requests[0]!.url.searchParams)).toMatchObject({
      membership: "true",
      archived: "false",
      min_access_level: "20",
      pagination: "keyset",
      order_by: "id",
    });
  });

  it("fails on a list of another shape and on a next link to another host", async () => {
    const discover = (response: ApplicationHttpResponse) =>
      gitLabConnector(fakeHttpClient(() => response).client).discoverScopes({
        connection: fakeConnection("gitlab"),
      });
    await expect(discover(fakeResponse({}))).rejects.toThrow("unexpected list");
    await expect(
      discover(fakeResponse([], 200, { link: '<https://evil.example/x>; rel="next"' }))
    ).rejects.toThrow("untrusted");
  });
});

describe("gitLabConnector sync", () => {
  it("imports documentation files and wiki pages, leaving code out", async () => {
    const http = gitLab({
      tree: [
        { ...blob("docs"), type: "tree", mode: "040000" },
        blob("docs/set up.md", "a1"),
        blob("docs/api.rst", "a2"),
        blob("README", "a3"),
        ...["src/main.ts", "requirements.txt", "node_modules/x/README.md"].map((path) => blob(path)),
        blob(".gitlab/issue_templates/Bug.md"),
        blob("LINK.md", "l1", "120000"),
      ],
      files: { a1: "---\ntitle: 'Set up'\n---\n# Other\nRun it." },
      wiki: [
        wikiPage("ops/on-call", "Call us.", { front_matter: { title: "On call" } }),
        wikiPage("_sidebar"),
        wikiPage("templates/meeting"),
      ],
    });
    const result = await sync(http);
    expect(result.artifacts).toEqual([
      {
        remoteId: "file:1:docs/set up.md",
        title: "Set up",
        text: expect.stringContaining("Run it."),
        canonicalUrl: "https://gitlab.com/acme/docs/handbook-1/-/blob/HEAD/docs/set%20up.md",
        revision: "a1",
        updatedAt: null,
        metadata: { project: "acme/docs/handbook-1", path: "docs/set up.md" },
      },
      expect.objectContaining({ remoteId: "file:1:docs/api.rst", title: "docs/api.rst" }),
      expect.objectContaining({ remoteId: "file:1:README", title: "README" }),
      {
        remoteId: "wiki:1:ops/on-call",
        title: "On call",
        text: "Call us.",
        canonicalUrl: "https://gitlab.com/acme/docs/handbook-1/-/wikis/ops/on-call",
        revision: expect.stringMatching(/^[0-9a-f]{64}$/),
        updatedAt: null,
        metadata: { project: "acme/docs/handbook-1", slug: "ops/on-call" },
      },
    ]);
    expect(result).toMatchObject({
      skipped: [],
      failed: [],
      checkpoint: {},
      continuationRequired: false,
      completeSnapshotStartedAt: START,
    });
    expect(requested(http, "/raw")).toHaveLength(3);
  });

  it("takes a heading as the title, but not a comment in a code block", async () => {
    const files = { a: "# The [guide](./g.md)\nText", b: "Text\n```sh\n# install\n```" };
    const http = gitLab({ tree: [blob("a.md", "a"), blob("b.md", "b")], files });
    expect((await sync(http)).artifacts.map(({ title }) => title)).toEqual(["The guide", "b.md"]);
  });

  it("does not fetch unchanged files, and sees a wiki change of title or text", async () => {
    const tree = [blob("a.md", "a1"), blob("b.md", "b2")];
    const first = await sync(gitLab({ tree, wiki: [wikiPage("home"), wikiPage("old"), wikiPage("x")] }));
    const known = Object.fromEntries(
      first.artifacts.map(({ remoteId, revision }) => [remoteId, revision!])
    );
    const http = gitLab({
      tree: [blob("a.md", "a1"), blob("b.md", "b3")],
      wiki: [wikiPage("home"), wikiPage("old", "New"), wikiPage("x", undefined, { title: "Renamed" })],
    });
    const result = await sync(http, { known });
    expect(result.unchangedRemoteIds).toEqual(["file:1:a.md", "wiki:1:home"]);
    expect(result.artifacts.map(({ remoteId }) => remoteId)).toEqual([
      "file:1:b.md",
      "wiki:1:old",
      "wiki:1:x",
    ]);
    expect(requested(http, "/raw")).toHaveLength(1);
    expect(requested(http, "/wikis")).toHaveLength(1);
  });

  it("resumes bounded claims to completion without loss or duplicates", async () => {
    const tree = Array.from({ length: 130 }, (_, index) => blob(`docs/${index}.md`));
    const wiki = Array.from({ length: 40 }, (_, index) => wikiPage(`page-${index}`));
    const { claims, ids } = await syncAll(gitLab({ tree, wiki }), [scope(1), scope(2)]);
    expect(ids).toHaveLength(340);
    expect(new Set(ids).size).toBe(340);
    for (const claim of claims) expect(claim.artifacts.length).toBeLessThanOrEqual(25);
    expect(claims.slice(0, -1).every((claim) => !claim.completeSnapshotStartedAt)).toBe(true);
    expect(claims.at(-1)!.completeSnapshotStartedAt).toBe(START);
  });

  it("bounds the list pages of a claim over a repository without documents", async () => {
    const tree = Array.from({ length: 1200 }, (_, index) => blob(`src/${index}.ts`));
    const http = gitLab({ tree });
    expect((await sync(http)).continuationRequired).toBe(true);
    expect(requested(http, "/tree")).toHaveLength(PROVIDER_PAGE_BUDGET);
    expect((await syncAll(http)).claims).toHaveLength(3);
  });

  it("lists a project again when its commit or page token is gone", async () => {
    const step = { kind: "tree", ref: "gone", pageToken: "100", offset: 0 };
    const http = gitLab({
      tree: [blob("a.md")],
      override: ({ url }) =>
        url.searchParams.get("ref") === "gone" ? message("404 Tree Not Found", 404) : undefined,
    });
    const result = await sync(http, { checkpoint: { scanStartedAt: START, scopeIndex: 0, step } });
    expect(result.artifacts).toHaveLength(1);
    expect(result.failed).toEqual([]);
  });

  it("reads a large wiki page by page when GitLab cannot return its content", async () => {
    const wiki = Array.from({ length: 30 }, (_, index) => wikiPage(`dir/page-${index}`));
    const http = gitLab({
      wiki,
      override: ({ url }) =>
        url.searchParams.has("with_content") ? message("500 Internal Server Error", 500) : undefined,
    });
    const { claims, ids } = await syncAll(http);
    expect(new Set(ids).size).toBe(30);
    expect(claims).toHaveLength(2);
    expect(http.requests.filter(({ url }) => url.searchParams.has("with_content"))).toHaveLength(1);
  });

  it("skips empty, binary, LFS and oversize files", async () => {
    const files = { a: " \n", b: "a\0b", c: "version https://git-lfs.github.com/spec/v1\noid x" };
    const http = gitLab({
      tree: ["a", "b", "c", "d"].map((id) => blob(`${id}.md`, id)),
      files,
      override: ({ method }, path) => {
        if (path === "repository/blobs/d/raw") throw new Error("Response exceeded the size limit");
        return method === "HEAD" ? fakeResponse("", 200, { "x-gitlab-size": "7290606" }) : undefined;
      },
    });
    expect((await sync(http)).skipped).toEqual([
      { remoteId: "file:1:a.md", reason: "empty_or_unreadable" },
      { remoteId: "file:1:b.md", reason: "binary_content" },
      { remoteId: "file:1:c.md", reason: "lfs_pointer" },
      { remoteId: "file:1:d.md", reason: "file_too_large" },
    ]);
  });

  it("does not take a dropped connection for an oversize file", async () => {
    const http = gitLab({
      tree: [blob("d.md", "d")],
      override: ({ method }, path) => {
        if (path === "repository/blobs/d/raw") throw new Error("socket hang up");
        return method === "HEAD" ? fakeResponse("", 200, { "x-gitlab-size": "12" }) : undefined;
      },
    });
    await expect(sync(http)).rejects.toThrow("socket hang up");
  });

  it.each([
    [429, "rate limit"],
    [401, "authorization"],
    [503, "503"],
  ])("throws on HTTP %i instead of dropping content", async (status, text) => {
    const at = (part: string) =>
      sync(
        gitLab({
          tree: [blob("a.md")],
          override: (_, path) => (path.includes(part) ? message("x", status) : undefined),
        })
      );
    for (const part of ["tree", "raw", "wikis"]) await expect(at(part)).rejects.toThrow(new RegExp(text, "i"));
  });
});

describe("gitLabConnector access", () => {
  const known = { "file:1:a.md": "a1", "wiki:1:home": "h1", "file:11:b.md": "b1" };

  it("imports nothing from an empty repository or a disabled wiki, without an error", async () => {
    const http = gitLab({ project: { empty_repo: true, default_branch: null, wiki_access_level: "disabled" } });
    expect(await sync(http, { known })).toMatchObject({
      artifacts: [],
      unchangedRemoteIds: [],
      skipped: [],
      failed: [],
      completeSnapshotStartedAt: START,
    });
    expect(http.requests).toHaveLength(1);
  });

  it("removes what the account may no longer read in a project it still sees", async () => {
    const http = gitLab({ override: (_, path) => (/tree|wikis/.test(path) ? forbidden() : undefined) });
    expect(await sync(http, { known })).toMatchObject({
      unchangedRemoteIds: [],
      failed: [],
      skipped: [
        { remoteId: null, reason: "repository_not_readable" },
        { remoteId: null, reason: "wiki_not_readable" },
      ],
    });
    // GitLab hides the default branch from an account without file access.
    const hidden = await sync(gitLab({ project: { default_branch: undefined } }), { known });
    expect(hidden.unchangedRemoteIds).toEqual([]);
    expect(hidden.completeSnapshotStartedAt).toBe(START);
  });

  it("believes an empty wiki only when a known page is gone too", async () => {
    const emptied = await sync(gitLab({}), { known });
    expect(emptied.unchangedRemoteIds).toEqual([]);
    const broken = await sync(
      gitLab({
        wiki: [wikiPage("home")],
        override: (_, path) => (path === "wikis" ? fakeResponse([]) : undefined),
      }),
      { known }
    );
    expect(broken.unchangedRemoteIds).toEqual(["wiki:1:home"]);
  });

  it("leaves members-only parts of a wider project out", async () => {
    const project = {
      visibility: "public",
      repository_access_level: "private",
      wiki_access_level: "private",
    };
    const http = gitLab({ project, tree: [blob("a.md")], wiki: [wikiPage("home")] });
    expect(await sync(http)).toMatchObject({
      artifacts: [],
      skipped: [
        { remoteId: null, reason: "repository_members_only" },
        { remoteId: null, reason: "wiki_members_only" },
      ],
    });
  });

  it("skips a lost or archived project and reads the others", async () => {
    const http = gitLab({
      tree: [blob("a.md")],
      override: ({ url }) => {
        if (url.pathname === `${API}/1`) return message("404 Project Not Found", 404);
        if (url.pathname === `${API}/2`) return fakeResponse(projectBody(2, { archived: true }));
        return undefined;
      },
    });
    expect(await sync(http, { scopes: [scope(1), scope(2), scope(3)] })).toMatchObject({
      artifacts: [{ remoteId: "file:3:a.md" }],
      skipped: [
        { remoteId: "project:1", reason: "project_not_accessible" },
        { remoteId: "project:2", reason: "project_archived" },
      ],
      completeSnapshotStartedAt: START,
    });
  });

  it("reads on after a whole claim of refused projects", async () => {
    const http = gitLab({
      tree: [blob("a.md")],
      override: ({ url }) => (url.pathname.startsWith(`${API}/7`) ? undefined : forbidden()),
    });
    const { ids } = await syncAll(http, [1, 2, 3, 4, 5, 6, 7].map((id) => scope(id)));
    expect(ids).toEqual(["file:7:a.md"]);
  });

  it("leaves out a draft, and the front matter of a published page", async () => {
    const http = gitLab({
      tree: [blob("draft.md"), blob("live.md")],
      files: {
        "sha-draft.md": "---\ntitle: Plan\ndraft: true\n---\nSecret",
        "sha-live.md": "---\ntitle: Live page\n---\nPublic",
      },
    });
    const { artifacts, skipped } = await sync(http);
    expect(artifacts).toMatchObject([{ title: "Live page", text: "Public" }]);
    expect(skipped).toEqual([{ remoteId: "file:1:draft.md", reason: "draft" }]);
  });

  it("fails without deleting when every project is refused", async () => {
    await expect(sync(gitLab({ override: forbidden }), { known })).rejects.toThrow("refused access");
  });
});

describe("gitLabConnector tokens", () => {
  const credentials = { refreshToken: "old", clientId: "id", clientSecret: "secret" };

  it("renews an expired token, saving the rotated pair first", async () => {
    const saved: unknown[] = [];
    const http = fakeHttpClient(({ url }) =>
      url.pathname === "/oauth/token"
        ? fakeResponse({ access_token: "new", token_type: "bearer", expires_in: 7200, refresh_token: "next" })
        : fakeResponse([])
    );
    const result = await gitLabConnector(http.client).discoverScopes({
      connection: fakeConnection("gitlab", { ...credentials, expiresAt: "2020-01-01T00:00:00.000Z" }),
      onCredentialsRefreshed: async (value) => void saved.push(value),
    });
    expect(http.requests[0]).toMatchObject({ method: "POST" });
    expect(http.requests[0]!.url.href).toBe("https://gitlab.com/oauth/token");
    expect(Object.fromEntries(new URLSearchParams(http.requests[0]!.body))).toEqual({
      grant_type: "refresh_token",
      refresh_token: "old",
      client_id: "id",
      client_secret: "secret",
    });
    expect(http.requests[1]!.headers.authorization).toBe("Bearer new");
    expect(saved).toEqual([result.refreshedCredentials]);
    expect(result.refreshedCredentials).toMatchObject({ accessToken: "new", refreshToken: "next" });
  });

  it("revokes the grant, and accepts one that is already gone", async () => {
    const revoke = (status: number) => {
      const http = fakeHttpClient(() => fakeResponse({}, status));
      const connection = fakeConnection("gitlab", credentials);
      return { http, result: gitLabConnector(http.client).revoke!({ connection }) };
    };
    const { http, result } = revoke(200);
    await result;
    expect(http.requests[0]!.url.href).toBe("https://gitlab.com/oauth/revoke");
    expect(Object.fromEntries(new URLSearchParams(http.requests[0]!.body))).toEqual({
      client_id: "id",
      client_secret: "secret",
      token: "old",
    });
    await expect(revoke(400).result).resolves.toBeUndefined();
    await expect(revoke(503).result).rejects.toThrow("503");
  });
});
