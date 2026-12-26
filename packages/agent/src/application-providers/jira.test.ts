import { describe, expect, it } from "vitest";
import type { ApplicationConnectorResult } from "../application-connectors";
import { ApplicationRateLimitError } from "../application-provider-http";
import { adfToText, jiraConnector } from "./jira";
import {
  fakeConnection,
  fakeHttpClient,
  fakeImport,
  fakeResponse,
  type FakeRequest,
} from "./testing";

const CLOUD = "1324a887-45db-1bf4-1e99-ef0ff456d421";
const API = `/ex/jira/${CLOUD}/rest/api/3`;
const NOW = "2026-02-01T00:00:00.000Z";

const doc = (text: string) => ({
  type: "doc",
  version: 1,
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
const comment = (id: string, text: string, extra: Record<string, unknown> = {}) => ({
  id,
  author: { accountId: "5b10a2844c20165700ede21g", active: false, displayName: "Mia Krystof" },
  body: doc(text),
  created: "2021-01-17T12:34:00.000+0000",
  updated: "2021-01-18T23:45:00.000+0000",
  jsdPublic: true,
  ...extra,
});
const site = (id = CLOUD, name = "Acme", scopes = ["read:jira-work"]) => ({
  id,
  name,
  url: `https://${name.toLowerCase()}.atlassian.net`,
  scopes,
  avatarUrl: "https://site-admin-avatar-cdn.prod.public.atl-paas.net/avatars/240/flag.png",
});
const scope = (projectId = "10000") => ({
  id: `project:${CLOUD}:${projectId}`,
  label: "Example (EX)",
  kind: "project" as const,
  metadata: { cloudId: CLOUD, siteUrl: "https://acme.atlassian.net", projectId },
});

interface FakeIssue {
  id: string;
  key: string;
  fields: Record<string, unknown>;
}
const issue = (n: number, fields: Record<string, unknown> = {}): FakeIssue => ({
  id: String(20000 + n),
  key: `EX-${n}`,
  fields: {
    summary: `Issue ${n}`,
    issuetype: { name: "Bug" },
    status: { name: "Done" },
    resolution: { name: "Fixed" },
    project: { id: "10000", key: "EX", projectTypeKey: "software" },
    description: doc(`Description ${n}`),
    security: null,
    updated: "2026-01-10T11:40:30.010+0200",
    comment: { comments: [], maxResults: 0, startAt: 0, total: 0 },
    ...fields,
  },
});

/** A site that pages, filters by project and honours the bulk fetch contract. */
function jiraSite(issues: FakeIssue[], override?: (request: FakeRequest) => ReturnType<typeof fakeResponse> | null) {
  return fakeHttpClient((request) => {
    const overridden = override?.(request);
    if (overridden) return overridden;
    const body = request.body ? JSON.parse(request.body) : {};
    if (request.url.pathname === `${API}/search/jql`) {
      const project = /project = (\d+)/.exec(body.jql)?.[1];
      const matching = issues.filter(
        (item) => (item.fields.project as { id: string }).id === project
      );
      const start = Number(body.nextPageToken ?? 0);
      const end = start + body.maxResults;
      return fakeResponse({
        issues: matching.slice(start, end).map(({ id, key, fields }) => ({
          id,
          key,
          fields: { updated: fields.updated, security: fields.security },
        })),
        ...(end < matching.length ? { nextPageToken: String(end) } : { isLast: true }),
      });
    }
    if (request.url.pathname === `${API}/issue/bulkfetch`) {
      return fakeResponse({
        issueErrors: [],
        issues: issues.filter((item) => body.issueIdsOrKeys.includes(item.id)),
      });
    }
    throw new Error(`Unexpected request ${request.url}`);
  });
}

async function run(
  client: ReturnType<typeof fakeHttpClient>["client"],
  options: {
    scopes?: ReturnType<typeof scope>[];
    checkpoint?: Record<string, unknown>;
    known?: Record<string, { revision: string | null; contentHash: string }>;
  } = {}
): Promise<ApplicationConnectorResult> {
  return jiraConnector(client).synchronize({
    connection: fakeConnection("jira"),
    applicationImport: fakeImport(options.scopes ?? [scope()], options.checkpoint),
    syncStartedAt: NOW,
    knownArtifacts: options.known ?? {},
  });
}

const known = (id: string, revision = "2026-01-10T09:40:30.010Z") => ({
  [`${CLOUD}:${id}`]: { revision, contentHash: "h" },
});

describe("jira discovery", () => {
  it("lists every page of browsable projects on each site granted for Jira", async () => {
    const other = "8594f221-9797-5f78-1fa4-485e198d7cd0";
    const { client, requests } = fakeHttpClient(({ url }) => {
      if (url.pathname === "/oauth/token/accessible-resources") {
        return fakeResponse([
          site(),
          site(CLOUD, "Acme", ["read:confluence-content.all"]),
          site(other, "Beta"),
        ]);
      }
      if (url.pathname.includes(other)) {
        return fakeResponse({ isLast: true, startAt: 0, total: 1, values: [{ id: "1", key: "B", name: "Beta, one" }] });
      }
      return url.searchParams.get("startAt") === "0"
        ? fakeResponse({ isLast: false, startAt: 0, total: 2, values: [{ id: "10000", key: "EX", name: "Example" }] })
        : fakeResponse({ isLast: true, startAt: 1, total: 2, values: [{ id: "10001", key: "ABC", name: "Alphabetical" }] });
    });
    const { scopes } = await jiraConnector(client).discoverScopes({ connection: fakeConnection("jira") });
    expect(scopes.map(({ id, label }) => [id, label])).toEqual([
      [`project:${CLOUD}:10000`, "Acme / Example (EX)"],
      [`project:${CLOUD}:10001`, "Acme / Alphabetical (ABC)"],
      [`project:${other}:1`, "Beta / Beta, one (B)"],
    ]);
    expect(scopes[0]).toMatchObject({
      kind: "project",
      metadata: { cloudId: CLOUD, siteUrl: "https://acme.atlassian.net", projectId: "10000" },
    });
    expect(requests[1].url.searchParams.get("action")).toBe("browse");
    expect(requests.every(({ url }) => url.hostname === "api.atlassian.com")).toBe(true);
  });

  it("treats a site with no visible project as empty and stops at 500 options", async () => {
    const empty = "8594f221-9797-5f78-1fa4-485e198d7cd0";
    const { client } = fakeHttpClient(({ url }) => {
      if (url.pathname === "/oauth/token/accessible-resources") {
        return fakeResponse([site(empty, "Empty"), site()]);
      }
      if (url.pathname.includes(empty)) return fakeResponse({ errorMessages: [] }, 404);
      const startAt = Number(url.searchParams.get("startAt"));
      return fakeResponse({
        isLast: false,
        startAt,
        values: Array.from({ length: 100 }, (_, n) => ({ id: String(startAt + n), key: `P${startAt + n}`, name: "P" })),
      });
    });
    const { scopes } = await jiraConnector(client).discoverScopes({ connection: fakeConnection("jira") });
    expect(scopes).toHaveLength(500);
  });

  it("refreshes the rotating token with a JSON request and hands over the new one first", async () => {
    const { client, requests } = fakeHttpClient(({ url }) =>
      url.hostname === "auth.atlassian.com"
        ? fakeResponse({ access_token: "new", refresh_token: "r2", expires_in: 3600, scope: "read:jira-work" })
        : fakeResponse([])
    );
    const saved: unknown[] = [];
    const result = await jiraConnector(client).discoverScopes({
      connection: fakeConnection("jira", {
        expiresAt: "2020-01-01T00:00:00.000Z",
        refreshToken: "r1",
        clientId: "id",
        clientSecret: "secret",
      }),
      onCredentialsRefreshed: async (credentials) => void saved.push(credentials.refreshToken),
    });
    expect(requests[0].url.href).toBe("https://auth.atlassian.com/oauth/token");
    expect(requests[0].headers["content-type"]).toBe("application/json");
    expect(JSON.parse(requests[0].body)).toEqual({
      grant_type: "refresh_token",
      client_id: "id",
      client_secret: "secret",
      refresh_token: "r1",
    });
    expect(requests[1].headers.authorization).toBe("Bearer new");
    expect(saved).toEqual(["r2"]);
    expect(result.refreshedCredentials?.refreshToken).toBe("r2");
  });
});

describe("jira synchronization", () => {
  it("imports an issue with its fields, description and comments", async () => {
    const { client, requests } = jiraSite([
      issue(1, { comment: { comments: [comment("1", "Restart it")], total: 1 } }),
    ]);
    const result = await run(client);
    expect(result.artifacts).toEqual([
      {
        remoteId: `${CLOUD}:20001`,
        title: "EX-1: Issue 1",
        text: [
          "Type: Bug\nStatus: Done\nResolution: Fixed",
          "Description 1",
          "## Comments",
          "### Mia Krystof, 2021-01-17",
          "Restart it",
        ].join("\n\n"),
        canonicalUrl: "https://acme.atlassian.net/browse/EX-1",
        revision: "2026-01-10T09:40:30.010Z",
        updatedAt: "2026-01-10T09:40:30.010Z",
        metadata: { key: "EX-1", projectKey: "EX", type: "Bug", status: "Done", resolution: "Fixed" },
      },
    ]);
    expect(result.completeSnapshotStartedAt).toBe(NOW);
    expect(result.continuationRequired).toBe(false);
    expect(result.checkpoint).not.toHaveProperty("scanStartedAt");
    expect(result.metrics?.providerCalls).toBe(2);
    expect(JSON.parse(requests[0].body)).toMatchObject({
      jql: "project = 10000 ORDER BY key ASC",
      fields: ["updated", "security", "softArchived"],
    });
  });

  it("does not fetch an unchanged issue, whatever offset the timestamp is written in", async () => {
    const { client, requests } = jiraSite([
      issue(1, { updated: "2026-01-10T10:40:30.010+0100" }),
      issue(2),
    ]);
    const result = await run(client, { known: { ...known("20001"), ...known("20002", "old") } });
    expect(result.unchangedRemoteIds).toEqual([`${CLOUD}:20001`]);
    expect(result.artifacts.map((item) => item.title)).toEqual(["EX-2: Issue 2"]);
    expect(JSON.parse(requests[1].body).issueIdsOrKeys).toEqual(["20002"]);
  });

  it("never imports an issue with a security level, even one already known or set since the search", async () => {
    const level = { id: "10021", name: "Reporter only" };
    const { client } = jiraSite([issue(1, { security: level }), issue(2), issue(3)], ({ url, body }) =>
      url.pathname.endsWith("/bulkfetch")
        ? fakeResponse({
            issueErrors: [],
            issues: [issue(2, { security: level }), issue(3)].filter(({ id }) =>
              JSON.parse(body).issueIdsOrKeys.includes(id)
            ),
          })
        : null
    );
    const result = await run(client, { known: known("20001") });
    expect(result.artifacts.map((item) => item.title)).toEqual(["EX-3: Issue 3"]);
    expect(result.unchangedRemoteIds).toEqual([]);
    expect(result.skipped).toEqual([
      { remoteId: `${CLOUD}:20001`, reason: "restricted_issue" },
      { remoteId: `${CLOUD}:20002`, reason: "restricted_issue" },
    ]);
  });

  it("removes an archived issue", async () => {
    const { client } = jiraSite([issue(1)], ({ url }) =>
      url.pathname.endsWith("/bulkfetch")
        ? fakeResponse({ issueErrors: [], issues: [issue(1, { softArchived: { isArchived: true } })] })
        : null
    );
    expect((await run(client)).skipped).toEqual([
      { remoteId: `${CLOUD}:20001`, reason: "archived_issue" },
    ]);
  });

  it("leaves out restricted and internal comments", async () => {
    const { jsdPublic: _flag, ...unflagged } = comment("4", "unflagged");
    const comments = [
      comment("1", "public"),
      comment("2", "role only", { visibility: { type: "role", value: "Administrators", identifier: "Administrators" } }),
      comment("3", "internal note", { jsdPublic: false }),
      unflagged,
    ];
    const { client } = jiraSite([
      issue(1, { comment: { comments, total: 4 } }),
      issue(2, {
        project: { id: "10000", key: "EX", projectTypeKey: "service_desk" },
        comment: { comments, total: 4 },
      }),
    ]);
    const [software, serviceDesk] = (await run(client)).artifacts;
    expect(software.text).toContain("public");
    expect(software.text).toContain("unflagged");
    expect(serviceDesk.text).toContain("public");
    expect(serviceDesk.text).not.toContain("unflagged");
    for (const { text } of [software, serviceDesk]) {
      expect(text).not.toContain("role only");
      expect(text).not.toContain("internal note");
    }
  });

  it("reads the newest comments when the issue embeds only some, and says what is missing", async () => {
    const { client, requests } = jiraSite(
      [issue(1, { comment: { comments: [comment("1", "first")], total: 140 } })],
      ({ url }) =>
        url.pathname === `${API}/issue/20001/comment`
          ? fakeResponse({
              comments: [comment("140", "newest"), comment("139", "before that"), comment("138", "secret", { jsdPublic: false })],
              maxResults: 100,
              startAt: 0,
              total: 140,
            })
          : null
    );
    const [{ text }] = (await run(client)).artifacts;
    expect(requests.at(-1)?.url.searchParams.get("orderBy")).toBe("-created");
    expect(text.indexOf("before that")).toBeLessThan(text.indexOf("newest"));
    expect(text).not.toContain("secret");
    expect(text).toContain("Older comments on this issue are not included.");
  });

  it("resumes a budget-bounded scan to completion without losing or repeating an issue", async () => {
    const issues = [
      ...Array.from({ length: 620 }, (_, n) => issue(n + 1)),
      ...Array.from({ length: 30 }, (_, n) =>
        issue(n + 1000, { project: { id: "10001", key: "ABC", projectTypeKey: "software" } })
      ),
    ];
    const { client, requests } = jiraSite(issues);
    const seen: string[] = [];
    let checkpoint: Record<string, unknown> = {};
    let claims = 0;
    for (;;) {
      const before = requests.length;
      const result: ApplicationConnectorResult = await run(client, {
        scopes: [scope(), scope("10001")],
        checkpoint,
      });
      claims += 1;
      expect(requests.length - before).toBeLessThanOrEqual(10);
      expect(result.artifacts.length).toBeLessThan(150);
      seen.push(...result.artifacts.map((item) => item.remoteId));
      checkpoint = JSON.parse(JSON.stringify(result.checkpoint));
      if (!result.continuationRequired) {
        expect(result.completeSnapshotStartedAt).toBe(NOW);
        break;
      }
      expect(result.completeSnapshotStartedAt).toBeUndefined();
      expect(checkpoint.scanStartedAt).toBe(NOW);
    }
    expect(claims).toBeGreaterThan(1);
    expect(seen).toHaveLength(650);
    expect(new Set(seen).size).toBe(650);
  });

  it("stops at the page budget when nothing changed", async () => {
    const issues = Array.from({ length: 620 }, (_, n) => issue(n + 1));
    const { client, requests } = jiraSite(issues);
    const result = await run(client, {
      known: Object.assign({}, ...issues.map(({ id }) => known(id))),
    });
    expect(requests).toHaveLength(5);
    expect(result.unchangedRemoteIds).toHaveLength(500);
    expect(result.continuationRequired).toBe(true);
  });

  it("restarts a project whose saved page token Jira no longer accepts", async () => {
    const { client } = jiraSite([issue(1)], ({ body }) =>
      body.includes("expired") ? fakeResponse({ errorMessages: ["Invalid token"] }, 400) : null
    );
    const result = await run(client, {
      checkpoint: { scanStartedAt: "2026-01-20T00:00:00.000Z", scopeIndex: 0, pageToken: "expired" },
    });
    expect(result.artifacts).toHaveLength(1);
    expect(result.completeSnapshotStartedAt).toBe("2026-01-20T00:00:00.000Z");
  });

  it("completes past a project that was deleted, so its issues are removed", async () => {
    const { client } = jiraSite([issue(1)], ({ url, body }) => {
      if (body.includes("project = 999 ")) return fakeResponse({ errorMessages: ["no such project"] }, 400);
      return url.pathname === `${API}/project/999` ? fakeResponse({ errorMessages: [] }, 404) : null;
    });
    const result = await run(client, { scopes: [scope("999"), scope()] });
    expect(result.artifacts).toHaveLength(1);
    expect(result.completeSnapshotStartedAt).toBe(NOW);
  });

  it("fails a refused query for a project that still exists", async () => {
    const { client } = jiraSite([], ({ url }) =>
      url.pathname === `${API}/project/10000` ? fakeResponse({ id: "10000" }) : fakeResponse({}, 400)
    );
    await expect(run(client)).rejects.toThrow("HTTP 400");
  });

  it("drops an issue that is gone or left the selected projects since the search", async () => {
    const moved = { id: "777", key: "HR", projectTypeKey: "software" };
    const { client } = jiraSite([issue(1), issue(2)], ({ url }) =>
      url.pathname.endsWith("/bulkfetch")
        ? fakeResponse({ issueErrors: [], issues: [issue(2, { project: moved })] })
        : null
    );
    const result = await run(client);
    expect(result.artifacts).toEqual([]);
    expect(result.skipped).toEqual([
      { remoteId: `${CLOUD}:20001`, reason: "issue_not_readable" },
      { remoteId: `${CLOUD}:20002`, reason: "outside_selected_projects" },
    ]);
  });

  it("throws on a rate limit and on issues Jira could not load", async () => {
    const limited = jiraSite([issue(1)], () => fakeResponse({}, 429, { "retry-after": "30" }));
    await expect(run(limited.client)).rejects.toBeInstanceOf(ApplicationRateLimitError);
    const broken = jiraSite([issue(1)], ({ url }) =>
      url.pathname.endsWith("/bulkfetch")
        ? fakeResponse({ issues: [], issueErrors: [{ id: "20001", errorMessage: "timeout" }] })
        : null
    );
    await expect(run(broken.client)).rejects.toThrow("could not load");
  });
});

describe("adfToText", () => {
  const text = (value: string, marks?: unknown[]) => ({ type: "text", text: value, ...(marks ? { marks } : {}) });
  const paragraph = (...content: unknown[]) => ({ type: "paragraph", content });

  it("keeps the structure and the inline nodes that carry words", () => {
    const item = (...content: unknown[]) => ({ type: "listItem", content });
    expect(
      adfToText({
        type: "doc",
        version: 1,
        content: [
          { type: "heading", attrs: { level: 2 }, content: [text("Steps")] },
          paragraph(
            text("Ask "),
            { type: "mention", attrs: { id: "1", text: "@Mia" } },
            { type: "hardBreak" },
            text("docs", [{ type: "link", attrs: { href: "https://example.com" } }]),
            text(" "),
            { type: "status", attrs: { text: "On track", color: "green" } },
            text(" "),
            { type: "date", attrs: { timestamp: "1582152559000" } },
            text(" "),
            { type: "emoji", attrs: { shortName: ":smile:" } }
          ),
          {
            type: "orderedList",
            attrs: { order: 3 },
            content: [
              item(paragraph(text("three")), { type: "bulletList", content: [item(paragraph(text("nested")))] }),
              item(paragraph(text("four"))),
            ],
          },
          { type: "codeBlock", attrs: { language: "sh" }, content: [text("ls")] },
          { type: "panel", content: [paragraph(text("note"))] },
          { type: "blockCard", attrs: { url: "https://example.com/card" } },
          {
            type: "table",
            content: [
              { type: "tableRow", content: [{ type: "tableHeader", content: [paragraph(text("A"))] }, { type: "tableHeader", content: [paragraph(text("B"))] }] },
              { type: "tableRow", content: [{ type: "tableCell", content: [paragraph(text("1"))] }, { type: "tableCell", content: [paragraph(text("2"))] }] },
            ],
          },
        ],
      })
    ).toBe(
      [
        "## Steps",
        "Ask @Mia\n[docs](https://example.com) On track 2020-02-19 :smile:",
        "3. three\n   - nested\n4. four",
        "```sh\nls\n```",
        "note",
        "https://example.com/card",
        "| A | B |\n| --- | --- |\n| 1 | 2 |",
      ].join("\n\n")
    );
  });

  it("is empty for a missing document", () => {
    expect(adfToText(null)).toBe("");
  });
});
