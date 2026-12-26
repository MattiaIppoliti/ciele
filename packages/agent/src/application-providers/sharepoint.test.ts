import { describe, expect, it } from "vitest";
import type { SelectedApplicationScope } from "@agent-hub/core";
import type { ApplicationConnectorResult } from "../application-connectors";
import {
  ApplicationAccessDeniedError,
  ApplicationAuthorizationError,
  ApplicationRateLimitError,
  type ApplicationHttpResponse,
} from "../application-provider-http";
import { sharePointConnector } from "./sharepoint";
import { fakeConnection, fakeHttpClient, fakeImport, fakeResponse, type FakeRequest } from "./testing";

const WEB_A = "da60e844-ba1d-49bc-b4d4-d5e36bae9019,712a596e-90a1-49e3-9b48-bfa80bee8740";
const SITE_A = `contoso.sharepoint.com,${WEB_A}`;
const KEY_A = WEB_A.replace(",", ":");
const SITE_B = "contoso.sharepoint.com,da60e844-ba1d-49bc-b4d4-d5e36bae9019,0271110f-634f-4300-a841-3a8a2e851851";
const HOME = "7d87eee1-7c77-46b5-b2c4-ad6e4e432a8e";
const NEWS = "f45354cb-d634-45df-8b88-2b4e96a1dc45";
const V1 = "/v1.0";
const T0 = "2026-01-10T00:00:00.000Z";

const siteScope: SelectedApplicationScope = {
  id: `site:contoso.sharepoint.com:${KEY_A}`,
  label: "Team A Site",
  kind: "site",
  metadata: { siteId: SITE_A },
};
const driveScope = (id: string): SelectedApplicationScope => ({
  id: `drive:${id}`,
  label: `Team A Site / ${id}`,
  kind: "drive",
  metadata: { driveId: id },
});

const file = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: `${id}.txt`,
  eTag: `"{${id}},1"`,
  size: 12,
  webUrl: `https://contoso.sharepoint.com/sites/siteA/Docs/${id}.txt`,
  lastModifiedDateTime: "2026-01-02T00:00:00Z",
  file: { mimeType: "text/plain" },
  publication: { level: "published", versionId: "1.0" },
  ...extra,
});
const page = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: "Home.aspx",
  title: "Organization Home",
  eTag: `"{${id}},8"`,
  webUrl: "https://contoso.sharepoint.com/sites/siteA/SitePages/Home.aspx",
  lastModifiedDateTime: "2023-04-16T10:01:41Z",
  publishingState: { level: "published", versionId: "1.0" },
  ...extra,
});
const canvasLayout = {
  horizontalSections: [
    {
      layout: "oneColumn",
      columns: [
        {
          webparts: [
            { "@odata.type": "#oneDrive.textWebPart", innerHtml: "<h1>Opening</h1><p>Nine &amp; five</p>" },
            {
              "@odata.type": "#microsoft.graph.standardWebPart",
              data: {
                title: "Quick links",
                serverProcessedContent: {
                  htmlStrings: [{ key: "a", value: "<b>Rich</b>" }],
                  searchablePlainTexts: [{ key: "title", value: "Campus map" }],
                },
              },
            },
          ],
        },
      ],
    },
  ],
  verticalSection: { webparts: [{ innerHtml: "<p>Side note</p>" }] },
};

/** Answers `/content` like Graph: a redirect to a signed URL, then the bytes. */
function download(request: FakeRequest): ApplicationHttpResponse | null {
  const match = /\/items\/([^/]+)\/content$/.exec(request.url.pathname);
  if (match) {
    return fakeResponse("", 302, {
      location: `https://contoso.sharepoint.com/_layouts/15/download.aspx?UniqueId=${match[1]}`,
    });
  }
  return request.url.hostname === "contoso.sharepoint.com"
    ? fakeResponse(`Text of ${request.url.searchParams.get("UniqueId")}`)
    : null;
}

function sync(
  handler: (request: FakeRequest) => ApplicationHttpResponse,
  scopes: SelectedApplicationScope[],
  options: {
    checkpoint?: Record<string, unknown>;
    known?: Record<string, string>;
    credentials?: Record<string, string>;
    startedAt?: string;
  } = {}
) {
  const http = fakeHttpClient((request) => download(request) ?? handler(request));
  const result = sharePointConnector(http.client).synchronize({
    connection: fakeConnection("sharepoint", options.credentials),
    applicationImport: fakeImport(scopes, options.checkpoint),
    syncStartedAt: options.startedAt ?? T0,
    knownArtifacts: Object.fromEntries(
      Object.entries(options.known ?? {}).map(([id, revision]) => [id, { revision, contentHash: "" }])
    ),
  });
  return { result, requests: http.requests };
}

const deltaLink = (drive: string, token: string) =>
  `https://graph.microsoft.com/v1.0/drives/${drive}/root/delta?token=${token}`;
const isDelta = (request: FakeRequest) => request.url.pathname.endsWith("/root/delta");
const unexpected = (request: FakeRequest): never => {
  throw new Error(`Unexpected request ${request.url}`);
};

describe("SharePoint discovery", () => {
  it("lists followed and searched sites with their libraries, across pages", async () => {
    const http = fakeHttpClient(({ url }) => {
      if (url.pathname === `${V1}/me/followedSites`) {
        return fakeResponse({ value: [{ id: SITE_B, displayName: "Team B Site", webUrl: "https://contoso.sharepoint.com/sites/siteB" }] });
      }
      if (url.pathname === `${V1}/sites` && !url.searchParams.has("$skiptoken")) {
        expect(url.searchParams.get("search")).toBe("*");
        return fakeResponse({
          value: [
            { id: SITE_B, name: "Team B Site", webUrl: "https://contoso.sharepoint.com/sites/siteB" },
            { id: "contoso-my.sharepoint.com,1,2", name: "Megan Bowen", webUrl: "https://contoso-my.sharepoint.com/personal/meganb" },
          ],
          "@odata.nextLink": "https://graph.microsoft.com/v1.0/sites?search=*&$skiptoken=2",
        });
      }
      if (url.pathname === `${V1}/sites`) {
        return fakeResponse({
          value: [
            { id: SITE_A, name: "Team A Site", webUrl: "https://contoso.sharepoint.com/sites/siteA" },
            { id: "contoso.sharepoint.com,9,9", name: "Locked", webUrl: "https://contoso.sharepoint.com/sites/locked" },
          ],
        });
      }
      if (url.pathname === `${V1}/sites/${SITE_A}/drives`) {
        return fakeResponse({ value: [{ id: "b!one", name: "Documents" }], "@odata.nextLink": `https://graph.microsoft.com/v1.0/sites/${SITE_A}/drives?$skiptoken=2` });
      }
      if (url.pathname.includes("9,9")) return fakeResponse({}, 423);
      return fakeResponse({ value: [] });
    });
    // The second drives page shares the path, so answer it before the first.
    const paged: typeof http.client = async (url, options) =>
      url.includes("/drives?$skiptoken=2")
        ? fakeResponse({ value: [{ id: "b!two", name: "Policies" }] })
        : http.client(url, options);

    const { scopes } = await sharePointConnector(paged).discoverScopes({
      connection: fakeConnection("sharepoint"),
    });
    expect(scopes.map(({ label, kind }) => [label, kind])).toEqual([
      ["Team B Site", "site"],
      ["Team A Site", "site"],
      ["Team A Site / Documents", "drive"],
      ["Team A Site / Policies", "drive"],
    ]);
    expect(scopes[1]).toMatchObject({ id: siteScope.id, parentId: null, metadata: { siteId: SITE_A } });
    expect(scopes[2]).toMatchObject({ id: "drive:b!one", parentId: siteScope.id, metadata: { driveId: "b!one" } });
    expect(scopes.every((scope) => !scope.id.includes(","))).toBe(true);
  });

  it("stops at about 500 options", async () => {
    let calls = 0;
    const http = fakeHttpClient(({ url }) => {
      if (url.pathname.endsWith("/drives")) return fakeResponse({ value: [{ id: `b!${url.pathname}`, name: "Documents" }] });
      // An account without OneDrive for Business.
      if (url.pathname.endsWith("/followedSites")) return fakeResponse({}, 404);
      calls += 1;
      return fakeResponse({
        value: Array.from({ length: 200 }, (_, i) => ({ id: `contoso.sharepoint.com,${calls},${i}`, name: `S${calls}-${i}`, webUrl: "https://contoso.sharepoint.com/s" })),
        "@odata.nextLink": "https://graph.microsoft.com/v1.0/sites?search=*&$skiptoken=n",
      });
    });
    const { scopes } = await sharePointConnector(http.client).discoverScopes({ connection: fakeConnection("sharepoint") });
    expect(scopes).toHaveLength(500);
    expect(calls).toBe(2);
  });
});

describe("SharePoint sync", () => {
  it("imports a whole site once: published pages and every library", async () => {
    const { result, requests } = sync(
      (request) => {
        const { pathname } = request.url;
        if (pathname === `${V1}/sites/${SITE_A}/drives`) return fakeResponse({ value: [{ id: "b!one", name: "Documents" }] });
        if (pathname === `${V1}/sites/${SITE_A}/pages/microsoft.graph.sitePage`) {
          return fakeResponse({
            value: [page(HOME), page(NEWS, { publishingState: { level: "draft", versionId: "0.4" } })],
          });
        }
        if (pathname === `${V1}/sites/${SITE_A}/pages/${HOME}/microsoft.graph.sitePage`) {
          expect(request.url.searchParams.get("$expand")).toBe("canvasLayout");
          return fakeResponse(page(HOME, { canvasLayout }));
        }
        if (isDelta(request)) {
          return fakeResponse({ value: [{ id: "root", name: "root", folder: {} }, file("f1")], "@odata.deltaLink": deltaLink("b!one", "d1") });
        }
        return unexpected(request);
      },
      // The library also selected on its own must not import twice.
      [siteScope, driveScope("b!one")]
    );
    const outcome = await result;
    expect(outcome.artifacts).toEqual([
      expect.objectContaining({
        remoteId: `page:${KEY_A}:${HOME}`,
        title: "Organization Home",
        text: "Opening Nine & five\n\nRich\n\nCampus map\n\nSide note",
        canonicalUrl: "https://contoso.sharepoint.com/sites/siteA/SitePages/Home.aspx",
        updatedAt: "2023-04-16T10:01:41Z",
      }),
      expect.objectContaining({
        remoteId: "file:b!one:f1",
        title: "f1.txt",
        text: "Text of f1",
        canonicalUrl: "https://contoso.sharepoint.com/sites/siteA/Docs/f1.txt",
        mimeType: "text/plain",
      }),
    ]);
    expect(outcome.skipped).toEqual([{ remoteId: `page:${KEY_A}:${NEWS}`, reason: "not_published" }]);
    expect(outcome).toMatchObject({
      continuationRequired: false,
      completeSnapshotStartedAt: T0,
      checkpoint: { cursors: { "b!one": deltaLink("b!one", "d1") } },
    });
    expect(requests.filter(isDelta)).toHaveLength(1);
    const signed = requests.find((request) => request.url.hostname === "contoso.sharepoint.com");
    expect(signed?.headers).not.toHaveProperty("authorization");
  });

  it("follows the stored cursor, reports deletions and leaves unchanged files alone", async () => {
    const { result, requests } = sync(
      (request) =>
        isDelta(request) && request.url.searchParams.get("token") === "d1"
          ? fakeResponse({
              value: [
                file("same"),
                file("gone"),
                file("changed", { eTag: '"{changed},2"' }),
                { id: "gone", deleted: { state: "deleted" }, file: {} },
              ],
              "@odata.deltaLink": deltaLink("b!one", "d2"),
            })
          : unexpected(request),
      [driveScope("b!one")],
      {
        checkpoint: { cursors: { "b!one": deltaLink("b!one", "d1") } },
        known: {
          "file:b!one:same": '1.0|"{same},1"',
          "file:b!one:gone": '1.0|"{gone},1"',
          "file:b!one:changed": '1.0|"{changed},1"',
          "file:b!one:untouched": '1.0|"{untouched},1"',
        },
      }
    );
    const outcome = await result;
    expect(outcome.artifacts.map((item) => item.remoteId)).toEqual(["file:b!one:changed"]);
    expect(outcome.unchangedRemoteIds).toEqual(["file:b!one:same"]);
    expect(outcome.deletedRemoteIds).toEqual(["file:b!one:gone"]);
    expect(outcome.completeSnapshotStartedAt).toBeUndefined();
    expect(outcome.checkpoint).toEqual({ cursors: { "b!one": deltaLink("b!one", "d2") } });
    expect(requests.filter((request) => request.url.pathname.endsWith("/content"))).toHaveLength(1);
  });

  it("removes deleted pages and vanished libraries on a delta run", async () => {
    const { result } = sync(
      (request) => {
        const { pathname } = request.url;
        if (pathname.endsWith("/drives")) return fakeResponse({ value: [] });
        if (pathname.endsWith("/pages/microsoft.graph.sitePage")) return fakeResponse({ value: [page(HOME)] });
        return unexpected(request);
      },
      [siteScope],
      {
        checkpoint: { cursors: { "b!old": deltaLink("b!old", "d1") } },
        known: {
          [`page:${KEY_A}:${HOME}`]: `1.0|"{${HOME}},8"`,
          [`page:${KEY_A}:${NEWS}`]: "1.0|x",
          "file:b!old:f1": "1.0|x",
        },
      }
    );
    const outcome = await result;
    expect(outcome.unchangedRemoteIds).toEqual([`page:${KEY_A}:${HOME}`]);
    expect(outcome.deletedRemoteIds).toEqual([`page:${KEY_A}:${NEWS}`, "file:b!old:f1"]);
    expect(outcome.completeSnapshotStartedAt).toBeUndefined();
  });

  it("drops a lost scope and goes on, but keeps everything when the whole grant is refused", async () => {
    const lost = (status: number) => (request: FakeRequest) => {
      if (request.url.pathname.includes("b!lost")) return fakeResponse({}, status);
      if (isDelta(request)) {
        return fakeResponse({ value: [], "@odata.deltaLink": deltaLink("b!one", "d2") });
      }
      return unexpected(request);
    };
    for (const status of [403, 404, 423]) {
      const outcome = await sync(lost(status), [driveScope("b!lost"), driveScope("b!one")], {
        checkpoint: { cursors: { "b!lost": deltaLink("b!lost", "d1"), "b!one": deltaLink("b!one", "d1") } },
        known: { "file:b!lost:f1": "1.0|x", "file:b!one:f2": "1.0|x" },
      }).result;
      expect(outcome.deletedRemoteIds).toEqual(["file:b!lost:f1"]);
      expect(outcome.skipped).toEqual([{ remoteId: "drive:b!lost", reason: "scope_not_accessible" }]);
      expect(outcome.checkpoint).toEqual({ cursors: { "b!one": deltaLink("b!one", "d2") } });
    }
    await expect(sync(lost(403), [driveScope("b!lost")]).result).rejects.toThrow(
      ApplicationAccessDeniedError
    );
  });

  it("detects deleted pages when the listing spans claims", async () => {
    const ids = Array.from({ length: 7 }, (_, i) => `${i}5354cb0-d634-45df-8b88-2b4e96a1dc45`);
    const known = Object.fromEntries(
      [...ids, NEWS].map((id) => [`page:${KEY_A}:${id}`, `1.0|"{${id}},8"`])
    );
    const handler = (request: FakeRequest) => {
      if (request.url.pathname.endsWith("/drives")) return fakeResponse({ value: [] });
      const index = Number(request.url.searchParams.get("$skiptoken") ?? 0);
      return fakeResponse({
        value: [page(ids[index]!)],
        ...(index < 6
          ? { "@odata.nextLink": `https://graph.microsoft.com/v1.0/sites/${SITE_A}/pages/microsoft.graph.sitePage?$skiptoken=${index + 1}` }
          : {}),
      });
    };
    const first = await sync(handler, [siteScope], { checkpoint: { cursors: {} }, known }).result;
    expect(first).toMatchObject({ continuationRequired: true, deletedRemoteIds: [] });
    const second = await sync(handler, [siteScope], { checkpoint: first.checkpoint, known }).result;
    expect(second).toMatchObject({
      continuationRequired: false,
      deletedRemoteIds: [`page:${KEY_A}:${NEWS}`],
      checkpoint: { cursors: {} },
    });
  });

  it("resumes a bounded scan over several libraries with nothing lost or repeated", async () => {
    const PAGES = 4;
    const handler = (request: FakeRequest) => {
      if (!isDelta(request)) return unexpected(request);
      const drive = request.url.pathname.split("/")[3]!;
      const index = Number(request.url.searchParams.get("token") ?? 0);
      return fakeResponse({
        value: Array.from({ length: 10 }, (_, i) => file(`${drive}-${index}-${i}`)),
        ...(index < PAGES - 1
          ? { "@odata.nextLink": deltaLink(drive, String(index + 1)) }
          : { "@odata.deltaLink": deltaLink(drive, "done") }),
      });
    };
    const seen: string[] = [];
    let checkpoint: Record<string, unknown> = {};
    let outcome: ApplicationConnectorResult;
    let claims = 0;
    do {
      const run = sync(handler, [driveScope("d1"), driveScope("d2")], {
        checkpoint,
        startedAt: `2026-01-10T00:0${claims}:00.000Z`,
      });
      outcome = await run.result;
      expect(run.requests.filter(isDelta).length).toBeLessThanOrEqual(5);
      expect(outcome.artifacts.length).toBeLessThanOrEqual(35);
      seen.push(...outcome.artifacts.map((item) => item.remoteId));
      checkpoint = JSON.parse(JSON.stringify(outcome.checkpoint));
      claims += 1;
      if (outcome.continuationRequired) expect(outcome.completeSnapshotStartedAt).toBeUndefined();
    } while (outcome.continuationRequired && claims < 9);
    expect(seen).toHaveLength(2 * PAGES * 10);
    expect(new Set(seen).size).toBe(seen.length);
    expect(outcome.completeSnapshotStartedAt).toBe(T0);
    expect(checkpoint).toEqual({ cursors: { d1: deltaLink("d1", "done"), d2: deltaLink("d2", "done") } });
  });

  it.each([410, 400])("restarts as a full snapshot when a cursor answers %i", async (status) => {
    const handler = (request: FakeRequest) =>
      request.url.searchParams.has("token")
        ? fakeResponse({ error: { code: "resyncChangesApplyDifferences" } }, status)
        : fakeResponse({ value: [file("kept")], "@odata.deltaLink": deltaLink("b!one", "new") });
    const known = { "file:b!one:kept": '1.0|"{kept},1"', "file:b!one:missed": "1.0|x" };
    const first = await sync(handler, [driveScope("b!one")], {
      checkpoint: { cursors: { "b!one": deltaLink("b!one", "old") } },
      known,
    }).result;
    expect(first).toMatchObject({ continuationRequired: true, artifacts: [], checkpoint: { scanStartedAt: T0 } });
    const second = await sync(handler, [driveScope("b!one")], {
      checkpoint: first.checkpoint,
      known,
      startedAt: "2026-01-10T00:05:00.000Z",
    }).result;
    // The snapshot timestamp is what removes `missed`.
    expect(second).toMatchObject({
      unchangedRemoteIds: ["file:b!one:kept"],
      completeSnapshotStartedAt: T0,
      checkpoint: { cursors: { "b!one": deltaLink("b!one", "new") } },
    });
  });

  it("fails instead of restarting forever when a full scan itself is refused", async () => {
    await expect(
      sync(() => fakeResponse({}, 400), [driveScope("b!one")]).result
    ).rejects.toThrow("HTTP 400");
  });

  it("skips what must not be in knowledge and keeps the last published copy of an edited file", async () => {
    const { result } = sync(
      (request) =>
        isDelta(request)
          ? fakeResponse({
              value: [
                file("image", { name: "photo.png" }),
                file("draft", { publication: { level: "published", versionId: "0.3" } }),
                file("checkedout", { publication: { level: "checkout", versionId: "1.0" } }),
                file("edited", { publication: { level: "published", versionId: "2.1" } }),
                file("withdrawn", { publication: { level: "published", versionId: "1.4" } }),
                file("huge", { size: 21 * 1024 * 1024 }),
                file("virus", { malware: { description: "x" } }),
              ],
              "@odata.deltaLink": deltaLink("b!one", "d1"),
            })
          : unexpected(request),
      [driveScope("b!one")],
      { known: { "file:b!one:edited": "2.0|x", "file:b!one:withdrawn": "2.0|x" } }
    );
    const outcome = await result;
    expect(outcome.unchangedRemoteIds).toEqual(["file:b!one:edited"]);
    expect(Object.fromEntries((outcome.skipped ?? []).map((item) => [item.remoteId!.split(":")[2], item.reason]))).toEqual({
      image: "unsupported_file_type",
      draft: "not_published",
      checkedout: "not_published",
      withdrawn: "not_published",
      huge: "file_too_large",
      virus: "malware_detected",
    });
  });

  it("skips an unreadable, missing or empty file and page, one by one", async () => {
    const http = fakeHttpClient((request) => {
      const { pathname, hostname } = request.url;
      if (pathname.endsWith("/items/denied/content")) return fakeResponse({}, 403);
      if (pathname.endsWith("/items/missing/content")) return fakeResponse({}, 404);
      if (pathname.endsWith("/items/blank/content")) return fakeResponse("", 302, { location: "https://contoso.sharepoint.com/dl" });
      if (hostname === "contoso.sharepoint.com") return fakeResponse("   ");
      if (isDelta(request)) return fakeResponse({ value: [file("denied"), file("missing"), file("blank")], "@odata.deltaLink": deltaLink("b!one", "d1") });
      if (pathname.endsWith("/drives")) return fakeResponse({ value: [{ id: "b!one", name: "Documents" }] });
      if (pathname.endsWith("/pages/microsoft.graph.sitePage")) return fakeResponse({ value: [page(HOME), page(NEWS)] });
      return pathname.includes(HOME) ? fakeResponse({}, 403) : fakeResponse(page(NEWS, { canvasLayout: {} }));
    });
    const outcome = await sharePointConnector(http.client).synchronize({
      connection: fakeConnection("sharepoint"),
      applicationImport: fakeImport([siteScope]),
      knownArtifacts: {},
    });
    expect(outcome.artifacts).toEqual([]);
    expect(outcome.skipped?.map((item) => item.reason)).toEqual([
      "access_denied",
      "empty_content",
      "access_denied",
      "access_denied",
      "download_or_extraction_failed",
    ]);
  });

  it("imports the libraries of a site that has no page library", async () => {
    const { result } = sync(
      (request) =>
        request.url.pathname.endsWith("/drives")
          ? fakeResponse({ value: [{ id: "b!one", name: "Documents" }] })
          : isDelta(request)
            ? fakeResponse({ value: [file("f1")], "@odata.deltaLink": deltaLink("b!one", "d1") })
            : fakeResponse({}, 404),
      [siteScope]
    );
    expect((await result).artifacts.map((item) => item.remoteId)).toEqual(["file:b!one:f1"]);
  });

  it("does not import a page that became a draft after it was listed", async () => {
    const { result } = sync(
      ({ url }) =>
        url.pathname.endsWith("/drives")
          ? fakeResponse({ value: [] })
          : url.pathname.endsWith("/pages/microsoft.graph.sitePage")
            ? fakeResponse({ value: [page(HOME)] })
            : fakeResponse(page(HOME, { canvasLayout, publishingState: { level: "draft", versionId: "1.1" } })),
      [siteScope]
    );
    expect(await result).toMatchObject({
      artifacts: [],
      skipped: [{ remoteId: `page:${KEY_A}:${HOME}`, reason: "not_published" }],
    });
  });

  it.each([
    [401, ApplicationAuthorizationError],
    [429, ApplicationRateLimitError],
    [503, Error],
  ])("throws on a transient or authorization failure (%i)", async (status, error) => {
    const http = fakeHttpClient((request) =>
      isDelta(request)
        ? fakeResponse({ value: [file("f1")], "@odata.deltaLink": deltaLink("b!one", "d1") })
        : fakeResponse({}, status)
    );
    await expect(
      sharePointConnector(http.client).synchronize({
        connection: fakeConnection("sharepoint"),
        applicationImport: fakeImport([driveScope("b!one")]),
        knownArtifacts: {},
      })
    ).rejects.toBeInstanceOf(error);
  });

  it("refreshes an expired token at the Entra endpoint", async () => {
    const { result, requests } = sync(
      (request) =>
        request.url.hostname === "login.microsoftonline.com"
          ? fakeResponse({ access_token: "new", refresh_token: "rotated", expires_in: 3600 })
          : fakeResponse({ value: [], "@odata.deltaLink": deltaLink("b!one", "d1") }),
      [driveScope("b!one")],
      {
        credentials: {
          expiresAt: "2020-01-01T00:00:00.000Z",
          refreshToken: "old",
          clientId: "client",
          clientSecret: "secret",
          tenantId: "organizations",
        },
      }
    );
    expect((await result).refreshedCredentials).toMatchObject({ accessToken: "new", refreshToken: "rotated" });
    expect(requests[0]!.url.toString()).toBe("https://login.microsoftonline.com/organizations/oauth2/v2.0/token");
    expect(Object.fromEntries(new URLSearchParams(requests[0]!.body))).toEqual({
      grant_type: "refresh_token",
      refresh_token: "old",
      client_id: "client",
      client_secret: "secret",
    });
    expect(requests[1]!.headers.authorization).toBe("Bearer new");
  });
});
