import { describe, expect, it } from "vitest";
import type { SelectedApplicationScope } from "@agent-hub/core";
import {
  ApplicationAccessDeniedError,
  ApplicationRateLimitError,
} from "../application-provider-http";
import { microsoftTeamsConnector } from "./microsoft-teams";
import {
  fakeConnection,
  fakeHttpClient,
  fakeImport,
  fakeResponse,
  type FakeRequest,
} from "./testing";

const TEAM = "fbe2bf47-16c8-47cf-b4a5-4b9b187c508b";
const CHANNEL = "19:4a95f7d8db4c4e7fae857bcebe0623e6@thread.tacv2";
const OTHER = "19:561fbdbbfca848a484f0a6f00ce9dbbd@thread.tacv2";
const T0 = "2026-05-01T00:00:00.000Z";

function scope(channelId = CHANNEL, name = "General"): SelectedApplicationScope {
  return {
    id: `channel:${channelId}`,
    label: `Contoso Team / #${name}`,
    kind: "channel",
    metadata: { teamId: TEAM, channelId, private: false },
  };
}

function message(id: string, content: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    replyToId: null,
    etag: id,
    messageType: "message",
    createdDateTime: "2021-03-28T20:29:37.068Z",
    lastModifiedDateTime: "2021-03-28T20:29:37.068Z",
    lastEditedDateTime: null,
    deletedDateTime: null,
    subject: null,
    webUrl: `https://teams.microsoft.com/l/message/${encodeURIComponent(CHANNEL)}/${id}?groupId=${TEAM}`,
    policyViolation: null,
    eventDetail: null,
    from: {
      application: null,
      device: null,
      user: { id: "8ea0e38b", displayName: "Robin Kline", userIdentityType: "aadUser" },
    },
    body: { contentType: "html", content },
    attachments: [],
    mentions: [],
    reactions: [],
    "replies@odata.count": 0,
    replies: [],
    ...extra,
  };
}

const next = (skip: string) =>
  `https://graph.microsoft.com/v1.0/teams/${TEAM}/channels/${CHANNEL}/messages?$skiptoken=${skip}`;
const skipToken = (request: FakeRequest) => request.url.searchParams.get("$skiptoken");

function sync(
  handler: (request: FakeRequest) => ReturnType<typeof fakeResponse>,
  options: {
    scopes?: SelectedApplicationScope[];
    checkpoint?: Record<string, unknown>;
    known?: Record<string, { revision: string | null; contentHash: string }>;
    credentials?: Parameters<typeof fakeConnection>[1];
    now?: string;
  } = {}
) {
  const { client, requests } = fakeHttpClient(handler);
  return {
    requests,
    result: microsoftTeamsConnector(client, 0).synchronize({
      connection: fakeConnection("microsoft_teams", options.credentials),
      applicationImport: fakeImport(options.scopes ?? [scope()], options.checkpoint),
      knownArtifacts: options.known ?? {},
      syncStartedAt: options.now ?? T0,
    }),
  };
}

describe("microsoft teams discovery", () => {
  it("lists live channels of joined teams across pages and labels restricted ones", async () => {
    const teamsNext = "https://graph.microsoft.com/v1.0/me/joinedTeams?$skiptoken=t2";
    const { client, requests } = fakeHttpClient((request) => {
      if (request.url.pathname.endsWith("/joinedTeams")) {
        return fakeResponse(
          skipToken(request)
            ? {
                value: [
                  { id: "old", displayName: "Old", isArchived: true },
                  { id: "refused", displayName: "Refused", isArchived: false },
                ],
              }
            : {
                "@odata.nextLink": teamsNext,
                value: [{ id: TEAM, displayName: "Contoso Team", isArchived: false }],
              }
        );
      }
      if (request.url.pathname.includes("/refused/")) {
        return fakeResponse({ error: { code: "Forbidden" } }, 403);
      }
      if (skipToken(request)) {
        return fakeResponse({
          value: [
            { id: "19:p", displayName: "Board", membershipType: "private", isArchived: false },
            { id: "19:s", displayName: "Partners", membershipType: "shared", isArchived: false },
            { id: "19:a", displayName: "Past", membershipType: "standard", isArchived: true },
          ],
        });
      }
      return fakeResponse({
        "@odata.nextLink": `https://graph.microsoft.com/v1.0/teams/${TEAM}/channels?$skiptoken=c2`,
        value: [
          { id: OTHER, displayName: "General", membershipType: "standard", isArchived: false },
        ],
      });
    });
    const { scopes } = await microsoftTeamsConnector(client).discoverScopes({
      connection: fakeConnection("microsoft_teams"),
    });
    expect(scopes.map((option) => option.label)).toEqual([
      "Contoso Team / #General",
      "Contoso Team / #Board (private)",
      "Contoso Team / #Partners (private, shared)",
    ]);
    expect(scopes[0]).toEqual({
      id: `channel:${OTHER}`,
      label: "Contoso Team / #General",
      kind: "channel",
      parentId: null,
      metadata: { teamId: TEAM, channelId: OTHER, private: false },
    });
    expect(requests.some((request) => request.url.pathname.includes("/old/"))).toBe(false);
    expect(requests[0]!.headers.prefer).toBe("include-unknown-enum-members");
  });
});

describe("microsoft teams sync", () => {
  it("imports a root message with its replies, oldest first and attributed", async () => {
    const { requests, result } = sync(() =>
      fakeResponse({
        value: [
          message("1616963377068", "<p>Is the lab &amp; library open, <at id=\"0\">Jane Smith</at>?</p>", {
            subject: "Opening hours",
            replies: [
              message("3", "Thanks", {
                createdDateTime: "2021-03-29T03:49:13.153Z",
                lastModifiedDateTime: "2021-03-29T03:49:13.153Z",
                body: { contentType: "text", content: "Thanks" },
                from: { user: null, application: { id: "bot", displayName: "Helper" } },
              }),
              message("2", "Until 8 &amp; later", {
                createdDateTime: "2021-03-29T03:49:07.416Z",
                lastModifiedDateTime: "2021-03-29T03:49:07.416Z",
              }),
              message("4", "gone", { deletedDateTime: "2021-03-30T00:00:00Z" }),
              message("5", "<systemEventMessage/>", { messageType: "unknownFutureValue" }),
              message("6", "card number", { policyViolation: { dlpAction: "blockAccess" } }),
            ],
          }),
        ],
      })
    );
    const output = await result;
    expect(requests[0]!.url.searchParams.get("$expand")).toBe("replies");
    expect(output.artifacts).toHaveLength(1);
    const [artifact] = output.artifacts;
    expect(artifact).toMatchObject({
      remoteId: `${CHANNEL}:1616963377068`,
      title: "Opening hours",
      updatedAt: "2021-03-29T03:49:13.153Z",
      metadata: { channel: "Contoso Team / #General", replyCount: 2, repliesTruncated: false },
    });
    expect(artifact!.canonicalUrl).toContain("https://teams.microsoft.com/l/message/");
    const lines = artifact!.text.split("\n\n");
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe("Opening hours");
    expect(lines[1]).toMatch(/^\[Robin Kline · 2021-03-28T20:29:37\.068Z\] Is the lab & library open,\s+Jane Smith\s*\?$/);
    expect(lines[2]).toBe("[Robin Kline · 2021-03-29T03:49:07.416Z] Until 8 & later");
    expect(lines[3]).toBe("[Helper · 2021-03-29T03:49:13.153Z] Thanks");
    expect(output).toMatchObject({
      continuationRequired: false,
      checkpoint: {},
      completeSnapshotStartedAt: T0,
      metrics: { providerCalls: 1 },
    });
  });

  it("reports a thread as unchanged until its words change, ignoring reactions", async () => {
    const first = (await sync(() => fakeResponse({ value: [message("1", "Hello")] })).result)
      .artifacts[0]!;
    const known = { [first.remoteId]: { revision: first.revision, contentHash: "x" } };
    const reacted = await sync(
      () =>
        fakeResponse({
          value: [message("1", "Hello", { etag: "9", lastModifiedDateTime: "2021-04-01T00:00:00Z" })],
        }),
      { known }
    ).result;
    expect(reacted.artifacts).toEqual([]);
    expect(reacted.unchangedRemoteIds).toEqual([first.remoteId]);

    const answered = await sync(
      () => fakeResponse({ value: [message("1", "Hello", { replies: [message("2", "Hi")] })] }),
      { known }
    ).result;
    expect(answered.artifacts).toHaveLength(1);
    expect(answered.artifacts[0]!.revision).not.toBe(first.revision);
  });

  it("skips deleted, system, blocked and empty threads", async () => {
    const output = await sync(() =>
      fakeResponse({
        value: [
          message("1", "", { deletedDateTime: "2021-03-30T00:00:00Z" }),
          message("2", "<systemEventMessage/>", { messageType: "unknownFutureValue", from: null }),
          message("3", "secret", { policyViolation: { dlpAction: "blockAccessExternal" } }),
          message("4", "<div><img src=\"https://graph.microsoft.com/x\"></div>"),
        ],
      })
    ).result;
    expect(output.artifacts).toEqual([]);
    expect(output.skipped).toEqual([
      { remoteId: `${CHANNEL}:1`, reason: "message_deleted" },
      { remoteId: `${CHANNEL}:2`, reason: "unsupported_message_type" },
      { remoteId: `${CHANNEL}:3`, reason: "unsupported_message_type" },
      { remoteId: `${CHANNEL}:4`, reason: "empty_message" },
    ]);
  });

  it("follows the replies of a long thread, up to a limit", async () => {
    const repliesUrl = (page: number) =>
      `https://graph.microsoft.com/v1.0/teams/${TEAM}/channels/${CHANNEL}/messages/1/replies?$skiptoken=${page}`;
    const handler = (pages: number) => (request: FakeRequest) => {
      if (!request.url.pathname.endsWith("/replies")) {
        return fakeResponse({
          value: [message("1", "Root", { "replies@odata.nextLink": repliesUrl(1) })],
        });
      }
      const page = Number(skipToken(request));
      return fakeResponse({
        value: [message(`r${page}`, `Reply ${page}`)],
        ...(page < pages ? { "@odata.nextLink": repliesUrl(page + 1) } : {}),
      });
    };
    const short = (await sync(handler(2)).result).artifacts[0]!;
    expect(short.text).toContain("Reply 2");
    expect(short.metadata.repliesTruncated).toBe(false);

    const long = sync(handler(50));
    expect((await long.result).artifacts[0]!.metadata).toMatchObject({
      replyCount: 5,
      repliesTruncated: true,
    });
    expect(long.requests).toHaveLength(6);
  });

  it("resumes a budget-bounded scan and catches a thread that moved during it", async () => {
    // Seven pages; "late" was on the last one until a reply moved it to the top.
    const list = (request: FakeRequest) => {
      if (request.url.pathname.includes(encodeURIComponent(OTHER))) {
        return fakeResponse({ value: [message("other", "Other channel")] });
      }
      const page = Number(skipToken(request) ?? 0);
      const value = [message(`m${page}`, `Message ${page}`)];
      if (page === 0 && firstReads++ > 0) {
        value.unshift(
          message("late", "Late", { lastModifiedDateTime: "2026-05-01T00:01:00.000Z" })
        );
      }
      return fakeResponse({ value, ...(page < 6 ? { "@odata.nextLink": next(String(page + 1)) } : {}) });
    };
    let firstReads = 0;
    const scopes = [scope(), scope(OTHER, "Other")];
    const first = sync(list, { scopes });
    const one = await first.result;
    expect(first.requests).toHaveLength(5);
    expect(one.continuationRequired).toBe(true);
    expect(one.completeSnapshotStartedAt).toBeUndefined();

    const second = sync(list, {
      scopes,
      checkpoint: JSON.parse(JSON.stringify(one.checkpoint)),
      now: "2026-05-01T00:02:00.000Z",
    });
    const two = await second.result;
    // Two remaining pages, one catch-up page that reaches covered ground, one channel.
    expect(second.requests).toHaveLength(4);
    const ids = [...one.artifacts, ...two.artifacts].map((item) => item.remoteId.split(":").pop());
    expect(new Set(ids)).toEqual(
      new Set(["m0", "m1", "m2", "m3", "m4", "m5", "m6", "late", "other"])
    );
    expect(two).toMatchObject({
      continuationRequired: false,
      completeSnapshotStartedAt: T0,
      checkpoint: {},
    });
  });

  it("restarts the channel when a saved page link has expired", async () => {
    const { requests, result } = sync(
      (request) =>
        skipToken(request)
          ? fakeResponse({ error: { code: "BadRequest" } }, 400)
          : fakeResponse({ value: [message("1", "Hello")] }),
      {
        checkpoint: { scanStartedAt: T0, channelIndex: 0, channelStartedAt: T0, nextLink: next("x") },
        now: "2026-05-02T00:00:00.000Z",
      }
    );
    expect((await result).artifacts).toHaveLength(1);
    expect((await result).completeSnapshotStartedAt).toBe(T0);
    expect(requests).toHaveLength(2);
  });

  it("drops an unreadable or deleted channel and keeps the others", async () => {
    const statuses = [403, 404];
    for (const status of statuses) {
      const output = await sync(
        (request) =>
          request.url.pathname.includes(encodeURIComponent(OTHER))
            ? fakeResponse({ error: { code: "x" } }, status)
            : fakeResponse({ value: [message("1", "Hello")] }),
        { scopes: [scope(OTHER, "Other"), scope()] }
      ).result;
      expect(output.artifacts).toHaveLength(1);
      expect(output.skipped).toEqual([{ remoteId: null, reason: "channel_unreadable" }]);
      expect(output.completeSnapshotStartedAt).toBe(T0);
    }
  });

  it("asks for authorization, removing nothing, when every channel refuses", async () => {
    await expect(sync(() => fakeResponse({}, 403)).result).rejects.toBeInstanceOf(
      ApplicationAccessDeniedError
    );
  });

  it("lets throttling and server errors reach the job ledger", async () => {
    await expect(
      sync(() => fakeResponse({}, 429, { "retry-after": "7" })).result
    ).rejects.toMatchObject({ retryAfterMs: 7000, constructor: ApplicationRateLimitError });
    await expect(sync(() => fakeResponse({}, 503)).result).rejects.toThrow("HTTP 503");
  });

  it("never follows a page link to another host", async () => {
    const { requests, result } = sync(() =>
      fakeResponse({ value: [], "@odata.nextLink": "https://evil.example/messages" })
    );
    await expect(result).rejects.toThrow("untrusted provider URL");
    expect(requests).toHaveLength(1);
  });

  it("refreshes through the Entra token endpoint and returns the rotated token", async () => {
    const { requests, result } = sync(
      (request) =>
        request.url.hostname === "login.microsoftonline.com"
          ? fakeResponse({ access_token: "new", refresh_token: "rotated", expires_in: 3599 })
          : fakeResponse({ value: [] }),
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
    const output = await result;
    expect(requests[0]!.url.href).toBe(
      "https://login.microsoftonline.com/organizations/oauth2/v2.0/token"
    );
    expect(Object.fromEntries(new URLSearchParams(requests[0]!.body))).toEqual({
      grant_type: "refresh_token",
      refresh_token: "old",
      client_id: "client",
      client_secret: "secret",
    });
    expect(requests[1]!.headers.authorization).toBe("Bearer new");
    expect(output.refreshedCredentials).toMatchObject({ accessToken: "new", refreshToken: "rotated" });
  });

  it("spaces message reads to respect the per-channel limit", async () => {
    const at: number[] = [];
    const { client } = fakeHttpClient((request) => {
      at.push(Date.now());
      return fakeResponse({
        value: [message("1", "Hello")],
        ...(skipToken(request) ? {} : { "@odata.nextLink": next("1") }),
      });
    });
    const start = Date.now();
    await microsoftTeamsConnector(client, 40).synchronize({
      connection: fakeConnection("microsoft_teams"),
      applicationImport: fakeImport([scope()]),
      knownArtifacts: {},
    });
    expect(at).toHaveLength(3);
    // Measured from the start: the connector counts from when it sends, and a
    // busy machine can take a few milliseconds more to reach this client.
    expect(at[1]! - start).toBeGreaterThanOrEqual(35);
    expect(at[2]! - start).toBeGreaterThanOrEqual(75);
  });
});
