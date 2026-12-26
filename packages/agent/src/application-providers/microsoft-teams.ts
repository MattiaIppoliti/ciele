import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type {
  ApplicationArtifact,
  ApplicationConnector,
  ApplicationScopeOption,
} from "../application-connectors";
import {
  ApplicationAccessDeniedError,
  MICROSOFT_TOKEN_REFRESH,
  PROVIDER_PAGE_BUDGET,
  ApplicationHttpError,
  applicationJsonRequest,
  applicationValueArray,
  normalizedApplicationText,
  observeHttpClient,
  openApplicationToken,
  optionalTrustedUrl,
  selectedApplicationScopes,
  type ApplicationHttpClient,
} from "../application-provider-http";

const GRAPH = "https://graph.microsoft.com/v1.0";
const GRAPH_HOSTS = ["graph.microsoft.com"];
const MAX_SCOPES = 500;
/** Threads per page. Graph allows 50, but each carries hundreds of replies. */
const PAGE_SIZE = 20;
/** Reply pages read past the expanded one; a longer thread keeps its newest replies. */
const MAX_REPLY_PAGES = 5;
/** Requests after which a claim stops opening new pages. */
const CLAIM_REQUEST_BUDGET = 25;
/** Graph allows one message read per second per channel, and 83% of that sustained. */
const REQUEST_SPACING_MS = 1_250;
/** How far a page's activity may trail our clock and still be re-read. */
const CLOCK_SKEW_MS = 5 * 60_000;

type GraphRecord = Record<string, unknown>;

interface TeamsCheckpoint {
  scanStartedAt: string;
  channelIndex: number;
  /** When the current channel's own pass began. */
  channelStartedAt?: string;
  /** Re-reading the top of the channel after a pass of several pages. */
  catchUp?: boolean;
  nextLink?: string;
  /** Some channel answered, so a refusal is about one channel, not the token. */
  answered?: boolean;
}

type Outcome =
  | { artifact: ApplicationArtifact }
  | { unchanged: true }
  | { skipped: string };

function httpStatus(error: unknown): number | null {
  return error instanceof ApplicationHttpError ? error.status : null;
}

/** A person's or an app's own words, still visible to everyone in the channel. */
function isLiveMessage(message: GraphRecord): boolean {
  // Graph names system events `unknownFutureValue` unless asked otherwise.
  if (message.messageType !== "message" || message.deletedDateTime) return false;
  const violation = message.policyViolation as GraphRecord | null | undefined;
  return !/blockAccess/i.test(String(violation?.dlpAction ?? ""));
}

function authorOf(message: GraphRecord): { id: string | null; name: string } {
  const from = (message.from ?? {}) as Record<string, GraphRecord | null | undefined>;
  const identity = from.user ?? from.application ?? from.device;
  return {
    id: identity?.id ? String(identity.id) : null,
    name: String(identity?.displayName || "Unknown member"),
  };
}

async function messageText(message: GraphRecord): Promise<string> {
  const body = (message.body ?? {}) as GraphRecord;
  const content = String(body.content ?? "");
  // The wrapper makes an entity decode even in a body with no tag of its own.
  return body.contentType === "html"
    ? normalizedApplicationText(`<div>${content}</div>`)
    : content.trim();
}

/** The latest change anywhere in the thread, which is what Graph orders pages by. */
function threadActivity(messages: GraphRecord[]): number {
  return Math.max(
    ...messages.map(
      (message) => Date.parse(String(message.lastModifiedDateTime ?? message.createdDateTime)) || 0
    )
  );
}

async function threadOutcome(input: {
  remoteId: string;
  root: GraphRecord;
  replies: GraphRecord[];
  repliesTruncated: boolean;
  channelLabel: string;
  knownRevision: string | null | undefined;
}): Promise<Outcome> {
  const { root } = input;
  if (root.deletedDateTime) return { skipped: "message_deleted" };
  if (!isLiveMessage(root)) return { skipped: "unsupported_message_type" };
  const messages = [root, ...input.replies.filter(isLiveMessage)].sort((left, right) =>
    String(left.createdDateTime).localeCompare(String(right.createdDateTime))
  );
  const lines: string[] = [];
  const participants = new Map<string, string>();
  let firstText = "";
  for (const message of messages) {
    const text = await messageText(message);
    if (!text) continue;
    firstText ||= text;
    const author = authorOf(message);
    if (author.id) participants.set(author.id, author.name);
    lines.push(`[${author.name} · ${String(message.createdDateTime ?? "")}] ${text}`);
  }
  if (lines.length === 0) return { skipped: "empty_message" };
  const subject = String(root.subject ?? "").trim();
  const heading = subject || firstText;
  const title = heading.length > 100 ? `${heading.slice(0, 97)}...` : heading;
  const text = [...(subject ? [subject] : []), ...lines].join("\n\n");
  // Not the etag: a reaction moves it, and would ingest the thread again.
  const revision = createHash("sha256").update(`${title}\0${text}`).digest("hex");
  if (input.knownRevision === revision) return { unchanged: true };
  const author = authorOf(root);
  return {
    artifact: {
      remoteId: input.remoteId,
      title,
      text,
      canonicalUrl: optionalTrustedUrl(String(root.webUrl ?? ""), [
        "teams.microsoft.com",
        "teams.cloud.microsoft",
      ]),
      revision,
      updatedAt: new Date(threadActivity(messages)).toISOString(),
      metadata: {
        channel: input.channelLabel,
        authorId: author.id,
        authorName: author.name,
        participants: [...participants].map(([id, name]) => ({ id, name })),
        timestamp: String(root.createdDateTime ?? ""),
        replyCount: messages.length - 1,
        repliesTruncated: input.repliesTruncated,
      },
    },
  };
}

/**
 * Teams channels, scanned in full on every run. The channel delta feed is not
 * enough: it returns root messages only, so a reply to an old thread never
 * surfaces there. Listing with expanded replies does, in one request a page.
 */
export function microsoftTeamsConnector(
  baseClient: ApplicationHttpClient,
  requestSpacingMs = REQUEST_SPACING_MS
): ApplicationConnector {
  return {
    provider: "microsoft_teams",
    async discoverScopes({ connection, onCredentialsRefreshed }) {
      const client = observeHttpClient(baseClient).client;
      const token = await openApplicationToken(
        "microsoft_teams",
        connection,
        client,
        onCredentialsRefreshed,
        MICROSOFT_TOKEN_REFRESH
      );
      const read = (url: string) =>
        applicationJsonRequest<GraphRecord>(client, url, token.active.accessToken, GRAPH_HOSTS, {
          // Without it Graph hides `shared` behind `unknownFutureValue`.
          prefer: "include-unknown-enum-members",
        });
      const options = new Map<string, ApplicationScopeOption>();
      let teamsUrl = `${GRAPH}/me/joinedTeams`;
      while (teamsUrl && options.size < MAX_SCOPES) {
        const teams = await read(teamsUrl);
        for (const team of applicationValueArray(teams, "value")) {
          if (options.size >= MAX_SCOPES) break;
          const teamId = String(team.id ?? "");
          if (!teamId || team.isArchived) continue;
          let channelsUrl = `${GRAPH}/teams/${encodeURIComponent(teamId)}/channels?$select=id,displayName,membershipType,isArchived`;
          while (channelsUrl && options.size < MAX_SCOPES) {
            let channels: GraphRecord;
            try {
              channels = await read(channelsUrl);
            } catch (error) {
              if (error instanceof ApplicationAccessDeniedError) break;
              throw error;
            }
            for (const channel of applicationValueArray(channels, "value")) {
              if (options.size >= MAX_SCOPES) break;
              const channelId = String(channel.id ?? "");
              if (!channelId || channel.isArchived) continue;
              const membership = String(channel.membershipType ?? "");
              const suffix =
                membership === "standard"
                  ? ""
                  : membership === "shared"
                    ? " (private, shared)"
                    : " (private)";
              options.set(channelId, {
                id: `channel:${channelId}`,
                label: `${String(team.displayName ?? teamId)} / #${String(channel.displayName ?? channelId)}${suffix}`,
                kind: "channel",
                parentId: null,
                metadata: { teamId, channelId, private: membership !== "standard" },
              });
            }
            channelsUrl = String(channels["@odata.nextLink"] ?? "");
          }
        }
        teamsUrl = String(teams["@odata.nextLink"] ?? "");
      }
      return { scopes: [...options.values()], refreshedCredentials: token.refreshed };
    },
    async synchronize({
      connection,
      applicationImport,
      syncStartedAt,
      knownArtifacts,
      onCredentialsRefreshed,
      onProgress,
    }) {
      const observed = observeHttpClient(baseClient, onProgress);
      const token = await openApplicationToken(
        "microsoft_teams",
        connection,
        observed.client,
        onCredentialsRefreshed,
        MICROSOFT_TOKEN_REFRESH
      );
      const now = syncStartedAt ?? new Date().toISOString();
      const scopes = selectedApplicationScopes(applicationImport);
      const saved = applicationImport.checkpoint as Partial<TeamsCheckpoint>;
      const state: TeamsCheckpoint = saved.scanStartedAt
        ? { ...saved, scanStartedAt: saved.scanStartedAt, channelIndex: saved.channelIndex ?? 0 }
        : { scanStartedAt: now, channelIndex: 0 };
      const outcomes = new Map<string, Outcome>();
      const unreadable: Array<{ remoteId: string | null; reason: string }> = [];
      let requests = 0;
      let lastRequestAt = 0;
      const read = async (url: string) => {
        const wait = lastRequestAt + requestSpacingMs - Date.now();
        if (wait > 0) await delay(wait);
        lastRequestAt = Date.now();
        requests += 1;
        return applicationJsonRequest<GraphRecord>(
          observed.client,
          url,
          token.active.accessToken,
          GRAPH_HOSTS
        );
      };
      const nextChannel = () => {
        state.channelIndex += 1;
        delete state.nextLink;
        delete state.channelStartedAt;
        delete state.catchUp;
      };

      let pages = 0;
      while (
        state.channelIndex < scopes.length &&
        pages < PROVIDER_PAGE_BUDGET &&
        requests < CLAIM_REQUEST_BUDGET
      ) {
        pages += 1;
        const scope = scopes[state.channelIndex]!;
        const teamId = String(scope.metadata.teamId ?? "");
        const channelId = String(scope.metadata.channelId ?? "");
        state.channelStartedAt ??= now;
        const firstPage = !state.nextLink;
        let page: GraphRecord;
        try {
          page = await read(
            state.nextLink ??
              `${GRAPH}/teams/${encodeURIComponent(teamId)}/channels/${encodeURIComponent(channelId)}/messages?$top=${PAGE_SIZE}&$expand=replies`
          );
        } catch (error) {
          const status = httpStatus(error);
          if (error instanceof ApplicationAccessDeniedError || status === 404) {
            if (status === 404) state.answered = true;
            unreadable.push({ remoteId: null, reason: "channel_unreadable" });
            nextChannel();
            continue;
          }
          // Only a link carried over from an earlier claim can have expired.
          if (pages === 1 && !firstPage && (status === 400 || status === 410)) {
            delete state.nextLink;
            delete state.catchUp;
            state.channelStartedAt = now;
            continue;
          }
          throw error;
        }
        state.answered = true;

        let reachedCovered = false;
        const covered = Date.parse(state.channelStartedAt) - CLOCK_SKEW_MS;
        for (const root of applicationValueArray(page, "value")) {
          const id = String(root.id ?? "");
          if (!id) continue;
          const replies = applicationValueArray(root, "replies");
          reachedCovered ||= threadActivity([root, ...replies]) < covered;
          let repliesLink = String(root["replies@odata.nextLink"] ?? "");
          const live = isLiveMessage(root);
          for (let extra = 0; live && repliesLink && extra < MAX_REPLY_PAGES; extra += 1) {
            const more = await read(repliesLink);
            replies.push(...applicationValueArray(more, "value"));
            repliesLink = String(more["@odata.nextLink"] ?? "");
          }
          const remoteId = `${channelId}:${id}`;
          outcomes.set(
            remoteId,
            await threadOutcome({
              remoteId,
              root,
              replies: [...new Map(replies.map((reply) => [String(reply.id), reply])).values()],
              repliesTruncated: Boolean(repliesLink),
              channelLabel: scope.label,
              knownRevision: knownArtifacts[remoteId]?.revision,
            })
          );
        }

        const nextLink = String(page["@odata.nextLink"] ?? "");
        if (nextLink && !(state.catchUp && reachedCovered)) {
          state.nextLink = nextLink;
        } else if (!state.catchUp && !firstPage) {
          // Pages are ordered by latest activity, so a thread answered during
          // the pass jumped above it unseen, and would be removed as missing.
          state.catchUp = true;
          delete state.nextLink;
        } else {
          nextChannel();
        }
      }

      const continuationRequired = state.channelIndex < scopes.length;
      // Every channel refused is a lost consent or licence, not deleted content.
      if (!continuationRequired && !state.answered) throw new ApplicationAccessDeniedError();
      const artifacts: ApplicationArtifact[] = [];
      const unchangedRemoteIds: string[] = [];
      const skipped = [...unreadable];
      for (const [remoteId, outcome] of outcomes) {
        if ("artifact" in outcome) artifacts.push(outcome.artifact);
        else if ("skipped" in outcome) skipped.push({ remoteId, reason: outcome.skipped });
        else unchangedRemoteIds.push(remoteId);
      }
      return {
        artifacts,
        unchangedRemoteIds,
        skipped,
        checkpoint: continuationRequired ? { ...state } : {},
        continuationRequired,
        ...(continuationRequired ? {} : { completeSnapshotStartedAt: state.scanStartedAt }),
        refreshedCredentials: token.refreshed,
        metrics: observed.metrics(),
      };
    },
  };
}
