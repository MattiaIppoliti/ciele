import { beforeEach, describe, expect, it } from "vitest";
import type { SelectedApplicationScope } from "@agent-hub/core";
import type { ApplicationConnectorResult } from "../application-connectors";
import { ApplicationAccessDeniedError, ApplicationRateLimitError } from "../application-provider-http";
import { gitHubConnector } from "./github";
import { fakeConnection, fakeHttpClient, fakeImport, fakeResponse, type FakeRequest } from "./testing";

const START = "2026-12-01T00:00:00.000Z";
const NAME = "octocat/Hello-World";
const REPO = {
  id: 1296269,
  name: "Hello-World",
  full_name: NAME,
  private: true,
  archived: false,
  disabled: false,
  default_branch: "main",
};
const scope = (repositoryId = REPO.id, fullName = NAME): SelectedApplicationScope => ({
  id: `repository:${repositoryId}`,
  label: fullName,
  kind: "repository",
  metadata: { repositoryId, fullName },
});

/** A repository's files by path; the path stands in for the blob hash. */
let files: Record<string, string>;
let modes: Record<string, string>;
let sizes: Record<string, number>;
/** Entries above which a recursive listing is cut short, as GitHub does. */
let treeLimit: number;
let override: (request: FakeRequest) => ReturnType<typeof fakeResponse> | undefined;

function tree(directory: string, recursive: boolean) {
  const entries = new Map<string, Record<string, unknown>>();
  for (const path of Object.keys(files).sort()) {
    if (!path.startsWith(directory)) continue;
    const parts = path.slice(directory.length).split("/");
    for (let depth = 1; depth <= (recursive ? parts.length : 1); depth += 1) {
      const name = parts.slice(0, depth).join("/");
      const blob = depth === parts.length;
      entries.set(name, {
        path: name,
        mode: blob ? (modes[path] ?? "100644") : "040000",
        type: blob ? "blob" : "tree",
        sha: Buffer.from(blob ? path : `${directory}${name}/`).toString("hex"),
        ...(blob ? { size: sizes[path] ?? files[path]!.length } : {}),
      });
    }
  }
  const all = [...entries.values()];
  const truncated = recursive && all.length > treeLimit;
  return { sha: "root", tree: truncated ? all.slice(0, treeLimit) : all, truncated };
}

function gitHub(request: FakeRequest) {
  const special = override(request);
  if (special) return special;
  const { pathname, searchParams } = request.url;
  const base = `/repos/${NAME}`;
  if (pathname === base) return fakeResponse(REPO);
  if (pathname === `${base}/branches/main`) {
    return fakeResponse({ name: "main", commit: { sha: "c0", commit: { tree: { sha: "root" } } } });
  }
  const [, kind, sha] = /\/git\/(trees|blobs)\/(\w+)$/.exec(pathname) ?? [];
  const path = sha === "root" ? "" : Buffer.from(sha ?? "", "hex").toString();
  if (kind === "trees") return fakeResponse(tree(path, searchParams.has("recursive")));
  if (kind === "blobs") {
    const content = Buffer.from(files[path]!).toString("base64").replace(/.{60}/g, "$&\n");
    return fakeResponse({ content, encoding: "base64", sha, size: files[path]!.length });
  }
  return fakeResponse({ message: "Not Found" }, 404);
}

function setup() {
  const { client, requests } = fakeHttpClient(gitHub);
  const connector = gitHubConnector(client);
  const sync = (
    options: {
      scopes?: SelectedApplicationScope[];
      checkpoint?: Record<string, unknown>;
      known?: string[];
    } = {}
  ) =>
    connector.synchronize({
      connection: fakeConnection("github"),
      applicationImport: fakeImport(options.scopes ?? [scope()], options.checkpoint),
      syncStartedAt: START,
      knownArtifacts: Object.fromEntries(
        (options.known ?? []).map((path) => [
          `${REPO.id}:${path}`,
          { revision: Buffer.from(path).toString("hex"), contentHash: "" },
        ])
      ),
    });
  const runAll = async (options: Parameters<typeof sync>[0] = {}) => {
    const claims: ApplicationConnectorResult[] = [];
    let checkpoint: Record<string, unknown> = {};
    do {
      const claim = await sync({ ...options, checkpoint });
      claims.push(claim);
      checkpoint = JSON.parse(JSON.stringify(claim.checkpoint));
    } while (claims.at(-1)!.continuationRequired && claims.length < 100);
    return claims;
  };
  return { connector, requests, sync, runAll };
}

const paths = (claims: ApplicationConnectorResult[]) =>
  claims.flatMap((claim) => claim.artifacts.map((item) => String(item.metadata.path)));

beforeEach(() => {
  files = {};
  modes = {};
  sizes = {};
  treeLimit = Infinity;
  override = () => undefined;
});

describe("GitHub discovery", () => {
  const installation = { id: 1, permissions: { contents: "read", metadata: "read" }, suspended_at: null };

  it("lists the repositories of every usable installation, page by page", async () => {
    const many = Array.from({ length: 100 }, (_, index) => ({
      ...REPO, id: index + 1, full_name: `octocat/r${index}`,
    }));
    override = ({ url }) => {
      if (url.pathname === "/user/installations") {
        return fakeResponse({
          total_count: 4,
          installations: [
            installation,
            { ...installation, id: 2, suspended_at: "2026-01-01T00:00:00Z" },
            { ...installation, id: 3, permissions: { metadata: "read" } },
            { ...installation, id: 4 },
          ],
        });
      }
      if (url.pathname === "/user/installations/4/repositories") {
        return fakeResponse({ message: "Resource protected by organization SAML enforcement." }, 403);
      }
      return fakeResponse({
        total_count: 102,
        repositories:
          url.searchParams.get("page") === "1" ? many : [REPO, { ...REPO, id: 9, archived: true }],
      });
    };
    const { connector, requests } = setup();
    const { scopes } = await connector.discoverScopes({ connection: fakeConnection("github") });
    expect(scopes).toHaveLength(101);
    expect(scopes.at(-1)).toEqual({ ...scope(), parentId: null });
    expect(requests.map(({ url }) => url.pathname + url.search)).toEqual([
      "/user/installations?per_page=100&page=1",
      "/user/installations/1/repositories?per_page=100&page=1",
      "/user/installations/1/repositories?per_page=100&page=2",
      "/user/installations/4/repositories?per_page=100&page=1",
    ]);
    expect(requests[0]!.headers).toMatchObject({ authorization: "Bearer token", "user-agent": "Ciele" });
  });

  it("is empty when the app is installed nowhere, and fails on an unknown shape", async () => {
    override = () => fakeResponse({ total_count: 0, installations: [] });
    const discover = () =>
      setup().connector.discoverScopes({ connection: fakeConnection("github") });
    await expect(discover()).resolves.toMatchObject({ scopes: [] });
    override = () => fakeResponse({});
    await expect(discover()).rejects.toThrow("no installations list");
  });
});

describe("GitHub synchronization", () => {
  it("imports documentation and leaves code, dependencies and hidden files alone", async () => {
    files = {
      "README.md": "# Hello World #\n\nWelcome.",
      "docs/a b#1.mdx": '---\ntitle: "Set up"\nid: x\n---\nSteps',
      "docs/guide.rst": "Guide\n=====\n\nText",
      "docs/intro.adoc": "= Introduction\n\nText",
      "docs/rule.md": "---\nJust a rule\n---\nBelow",
      "src/main.ts": "code",
      "requirements-dev.txt": "pytest",
      ".github/pull_request_template.md": "# Template",
      "web/node_modules/lib/README.md": "# Library",
      "docs/link.md": "../README.md",
    };
    modes["docs/link.md"] = "120000";
    const result = await setup().sync();
    expect(result.artifacts.map((item) => [item.title, item.text])).toEqual([
      ["Hello World", "# Hello World #\n\nWelcome."],
      ["Set up", "Steps"],
      ["docs/guide.rst", "Guide\n=====\n\nText"],
      ["Introduction", "= Introduction\n\nText"],
      ["docs/rule.md", "---\nJust a rule\n---\nBelow"],
    ]);
    expect(result.artifacts[1]).toMatchObject({
      remoteId: "1296269:docs/a b#1.mdx",
      canonicalUrl: "https://github.com/octocat/Hello-World/blob/main/docs/a%20b%231.mdx",
      revision: Buffer.from("docs/a b#1.mdx").toString("hex"),
    });
    expect(result).toMatchObject({
      skipped: [],
      checkpoint: {},
      continuationRequired: false,
      completeSnapshotStartedAt: START,
    });
  });

  it("does not download unchanged documents again", async () => {
    files = { "a.md": "A", "b.md": "B" };
    const { sync, requests } = setup();
    const result = await sync({ known: ["a.md"] });
    expect(result.unchangedRemoteIds).toEqual(["1296269:a.md"]);
    expect(paths([result])).toEqual(["b.md"]);
    expect(requests.filter(({ url }) => url.pathname.includes("/blobs/"))).toHaveLength(1);
  });

  it("skips drafts, empty, binary, oversize and unreadable documents", async () => {
    files = {
      "a.md": "---\ntitle: A\ndraft: true\n---\nText",
      "b.md": "---\npublished: false\n---\nText",
      "c.md": "---\ntitle: C\n---\n",
      "d.txt": "a\0b",
      "e.txt": "large",
      "f.md": "denied",
    };
    sizes["e.txt"] = 2_000_000;
    const denied = Buffer.from("f.md").toString("hex");
    override = ({ url }) => (url.pathname.endsWith(denied) ? fakeResponse({}, 403) : undefined);
    const result = await setup().sync();
    expect(result.artifacts).toEqual([]);
    expect(result.skipped?.map((item) => item.reason)).toEqual([
      "draft", "draft", "empty_content", "not_text", "file_too_large", "access_denied",
    ]);
  });

  it("resumes a bounded claim on the same tree without losing or repeating a document", async () => {
    for (let index = 0; index < 60; index += 1) files[`docs/${index}.md`] = `Text ${index}`;
    const { runAll, requests } = setup();
    const claims = await runAll();
    expect(claims.map((claim) => claim.artifacts.length)).toEqual([25, 25, 10]);
    expect(new Set(paths(claims)).size).toBe(60);
    expect(claims.map((claim) => claim.completeSnapshotStartedAt)).toEqual([undefined, undefined, START]);
    expect(requests.filter(({ url }) => url.pathname.includes("/branches/"))).toHaveLength(1);
  });

  it("reads a truncated tree directory by directory", async () => {
    files = { "README.md": "Root", "a.md": "A", "a/x.md": "AX", "z.md": "Z", "node_modules/m/a.md": "no" };
    for (let index = 0; index < 12; index += 1) {
      files[`docs/d${index}/one.md`] = "One";
      files[`docs/d${index}/two.md`] = "Two";
    }
    treeLimit = 6;
    const { runAll, requests } = setup();
    const claims = await runAll();
    expect(claims.length).toBeGreaterThan(1);
    const expected = Object.keys(files).filter((path) => !path.startsWith("node_modules"));
    expect(paths(claims).sort()).toEqual(expected.sort());
    const trees = requests.filter(({ url }) => url.pathname.includes("/trees/"));
    expect(trees.some(({ url }) => url.pathname.endsWith(Buffer.from("node_modules/").toString("hex")))).toBe(false);
  });

  it("starts the repository again when a force push discarded its tree", async () => {
    files = { "a.md": "A", "b.md": "B" };
    override = ({ url }) => (url.pathname.endsWith("/trees/deadbeef") ? fakeResponse({}, 404) : undefined);
    const result = await setup().sync({
      checkpoint: { scanStartedAt: START, scopeIndex: 0, treeSha: "deadbeef", after: "a.md" },
    });
    expect(paths([result])).toEqual(["a.md", "b.md"]);
  });

  it("follows a renamed repository, but not another one that took its name", async () => {
    files = { "a.md": "A" };
    override = ({ url, headers }) => {
      if (url.pathname === "/repos/octocat/old") {
        return fakeResponse({}, 301, { location: "https://api.github.com/repositories/1296269" });
      }
      if (url.pathname !== "/repositories/1296269") return undefined;
      expect(headers.authorization).toBe("Bearer token");
      return fakeResponse(REPO);
    };
    const { sync } = setup();
    expect(paths([await sync({ scopes: [scope(REPO.id, "octocat/old")] })])).toEqual(["a.md"]);
    expect(paths([await sync({ scopes: [scope(7, NAME)] })])).toEqual([]);
  });

  it("passes over a repository that is gone, refused or empty", async () => {
    files = { "a.md": "A" };
    override = ({ url }) => {
      if (url.pathname === "/repos/octocat/refused") return fakeResponse({}, 403);
      return url.pathname === "/repos/octocat/empty"
        ? fakeResponse({ ...REPO, id: 4, full_name: "octocat/empty" })
        : undefined;
    };
    const others = [scope(2, "octocat/gone"), scope(3, "octocat/refused"), scope(4, "octocat/empty")];
    const result = await setup().sync({ scopes: [...others, scope()] });
    expect(paths([result])).toEqual(["a.md"]);
    expect(result.completeSnapshotStartedAt).toBe(START);
  });

  it("asks for authorization when every repository refuses the token", async () => {
    override = () => fakeResponse({ message: "Resource not accessible by integration" }, 403);
    await expect(setup().sync()).rejects.toBeInstanceOf(ApplicationAccessDeniedError);
  });

  it("treats a 403 rate limit as a wait, never as a refusal", async () => {
    const reset = String(Math.floor(Date.now() / 1000) + 600);
    override = () =>
      fakeResponse({}, 403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset });
    const primary: unknown = await setup().sync().catch((error: unknown) => error);
    expect(primary).toBeInstanceOf(ApplicationRateLimitError);
    expect((primary as ApplicationRateLimitError).retryAfterMs).toBeGreaterThan(590_000);
    override = () => fakeResponse({ message: "You have exceeded a secondary rate limit." }, 403);
    await expect(setup().sync()).rejects.toMatchObject({ retryAfterMs: 60_000 });
  });

  it("fails instead of deleting when a listing has an unexpected shape", async () => {
    override = ({ url }) => (url.pathname.includes("/trees/") ? fakeResponse({ sha: "root" }) : undefined);
    await expect(setup().sync()).rejects.toThrow("no tree list");
  });
});

describe("GitHub tokens", () => {
  const expired = fakeConnection("github", {
    accessToken: "ghu_old", refreshToken: "ghr_old", clientId: "Iv1.app", clientSecret: "secret",
    expiresAt: "2020-01-01T00:00:00.000Z",
  });
  const token = {
    access_token: "ghu_new", expires_in: 28800, refresh_token: "ghr_new",
    refresh_token_expires_in: 15897600, scope: "", token_type: "bearer",
  };

  it("renews an expired token and keeps the rotated refresh token", async () => {
    override = ({ url }) =>
      url.hostname === "github.com" ? fakeResponse(token) : fakeResponse({ installations: [] });
    const { connector, requests } = setup();
    const result = await connector.discoverScopes({ connection: expired });
    expect(requests[0]).toMatchObject({ method: "POST", headers: { accept: "application/json" } });
    expect(requests[0]!.url.href).toBe("https://github.com/login/oauth/access_token");
    expect(Object.fromEntries(new URLSearchParams(requests[0]!.body))).toEqual({
      grant_type: "refresh_token", refresh_token: "ghr_old", client_id: "Iv1.app", client_secret: "secret",
    });
    expect(result.refreshedCredentials).toMatchObject({ accessToken: "ghu_new", refreshToken: "ghr_new" });
  });

  it("revokes the renewed token as the app", async () => {
    let status = 204;
    override = ({ url }) =>
      url.hostname === "github.com" ? fakeResponse(token) : fakeResponse("", status);
    const { connector, requests } = setup();
    await connector.revoke!({ connection: expired });
    expect(requests[1]).toMatchObject({
      method: "DELETE",
      headers: { authorization: `Basic ${Buffer.from("Iv1.app:secret").toString("base64")}` },
      body: '{"access_token":"ghu_new"}',
    });
    expect(requests[1]!.url.href).toBe("https://api.github.com/applications/Iv1.app/token");
    status = 404;
    await expect(connector.revoke!({ connection: expired })).resolves.toBeUndefined();
    status = 500;
    await expect(connector.revoke!({ connection: expired })).rejects.toThrow("HTTP 500");
  });
});
