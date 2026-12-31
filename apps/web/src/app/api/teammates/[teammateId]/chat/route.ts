import { withRequestDiagnostics } from "@/lib/request-diagnostics";
import { NextRequest } from "next/server";
import {
  isCieleAi,
  isTeammateRetired,
  parseModelSelector,
  referralCandidates,
  resolveRequestedModel,
} from "@agent-hub/core";
import {
  NDJSON_HEADERS,
  chatModelCandidates,
  sessionMetadata,
  streamConversationTurn,
} from "@agent-hub/agent";
import { profileName } from "@/lib/auth";
import { consoleSession } from "@/lib/console-route";
import { getDb } from "@/lib/data";
import { getRuntimeDb } from "@/lib/runtime-db";
import { findVisibleTeammate } from "@/lib/teammates/access";
import { resolveTeammateActions } from "@/lib/teammates/actions";
import { chatAllowedModels, cieleAiKnowledgeScope } from "@/lib/teammates/ciele-ai";
import { AUTO_MODEL, resolveAutoModel } from "@/lib/teammates/auto-model";
import { listPlatformEvalModels } from "@/lib/platform";
import { resolvePersonalSubscription } from "@/lib/personal-subscription";
import { openAttachments } from "@/lib/attachments";

export const maxDuration = 300;

/**
 * Teammate chat (#768). The same Conversation Turn the Preview and the widget
 * run, handed a Teammate instead of an Assistant: persona layer, Knowledge
 * Scope, and a Conversation owned by the Teammate.
 *
 * Config is re-read per message, like the Preview and unlike the widget, which
 * is what makes an edited Standing Role apply to the next turn with no
 * publish step in between.
 */
export const POST = withRequestDiagnostics("/api/teammates/[teammateId]/chat", "teammate", async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ teammateId: string }> }
) {
  const session = await consoleSession(request);
  if (session instanceof Response) return session;

  const { teammateId } = await params;
  const body = (await request.json()) as {
    conversationId?: string | null;
    message: string;
    turnId?: string;
    /** `"<provider>:<model id>"` from the composer's picker; see below. */
    model?: string | null;
    /** Sealed attachment tokens; opened here, never trusted as sent. */
    attachments?: unknown;
  };
  const message = (body.message ?? "").trim();
  if (!message) return new Response("Empty message", { status: 400 });

  const db = await getDb();
  // Same refusal for "no such teammate" and "not yours": a colleague must not
  // learn that someone's private Teammate exists.
  const teammate = await findVisibleTeammate(
    db,
    session.organization.id,
    teammateId,
    { userId: session.userId, role: session.role }
  );
  if (!teammate) return new Response("Not found", { status: 404 });
  // Readable is not answerable: a retired Teammate keeps its transcripts and
  // takes no new turn (#767).
  if (isTeammateRetired(teammate)) {
    return new Response("This teammate was deleted", { status: 410 });
  }

  const [connections, personal, teammateActions, roster, cieleAiScope] = await Promise.all([
    db.listProviderConnections(session.organization.id),
    // A Member's own subscription may power their own Teammate turns
    // (ADR-0007 as amended by #769). Keyed on the invoking Member, so a
    // colleague chatting with the same Teammate resolves their own devices,
    // which is to say none, and runs on the Organization's connections.
    resolvePersonalSubscription({
      db,
      organizationId: session.organization.id,
      userId: session.userId,
      host: request.headers.get("host"),
      origin: request.nextUrl.origin,
    }),
    // What this Teammate was granted (#770). Resolved per turn like the rest of
    // its config, so revoking a grant lands on the next message with no
    // republish, exactly like editing the Standing Role.
    resolveTeammateActions({
      teammate,
      organizationId: session.organization.id,
      userId: session.userId,
      role: session.role,
      capabilities: session.capabilities,
      actorEmail: session.email,
    }),
    // Who this Teammate could refer to (#773). Read here, and resolved against
    // the Member rather than the Teammate: a card naming something they cannot
    // open is a dead end, and one naming a private Teammate discloses it.
    db.table("teammates").list({ organizationId: session.organization.id }),
    // Ciele AI searches everything this Member can read, resolved on their own
    // session; a Teammate searches its stored Knowledge Scope.
    isCieleAi(teammate)
      ? cieleAiKnowledgeScope(db, session.organization.id)
      : Promise.resolve(null),
  ]);
  // Which model answers this message.
  //
  // Two selections can apply and they are not peers. The Member's own connected
  // subscription, configured once in Settings → AI, outranks whatever the
  // composer offers: it is their own capacity, it costs the Organization
  // nothing, and `resolveChatModel` already prefers it over the configured
  // provider. So this only decides which Organization model runs when no
  // personal subscription is in play, and the composer draws no picker when one
  // is (`personalSubscriptionInCharge`, read by the workspace).
  const configured = {
    provider: teammate.modelProvider,
    modelId: teammate.modelId,
    source: teammate.modelSource ?? undefined,
  };
  // "Auto" is resolved here, never by the browser: the latest Eval's best model
  // among the ones this chat can ask with the Organization's connections now,
  // else the configured model.
  const auto =
    body.model === AUTO_MODEL
      ? await resolveAutoModel(
          db,
          session.organization.id,
          chatModelCandidates(
            configured,
            chatAllowedModels(teammate),
            connections,
            await listPlatformEvalModels()
          )
        )
      : null;
  const chosen = resolveRequestedModel(
    auto ? parseModelSelector(auto.selector) : parseModelSelector(body.model),
    configured,
    chatAllowedModels(teammate)
  );

  const stream = await streamConversationTurn({
    db,
    systemDb: getRuntimeDb(db),
    teammate: {
      ...teammate,
      ...(cieleAiScope ?? {}),
      modelProvider: chosen.provider,
      modelId: chosen.modelId,
      modelSource: chosen.source ?? null,
    },
    teammateActions,
    referralCandidates: referralCandidates(roster, teammate, {
      userId: session.userId,
      role: session.role ?? "viewer",
    }),
    connections,
    organizationId: session.organization.id,
    subjectType: "member",
    subjectId: session.userId,
    conversationId: body.conversationId,
    message,
    turnId: body.turnId,
    attachments: openAttachments(body.attachments),
    metadata: {
      ...sessionMetadata(request.headers),
      userName: profileName(session.profile),
      userEmail: session.email,
      userRole: session.role ?? undefined,
    },
    // The credential surface, one of the two the ADR-0007 amendment names as
    // allowed to run on a personal subscription (the other is the owner's
    // Preview). An unattended Routine run will pass no `memberId`, which is
    // what keeps it on Organization connections (#772).
    keyResolution: {
      surface: "teammate",
      memberId: session.userId,
      localSubscriptionProviders: personal.providers,
      localSubscriptionRunner: personal.runner,
    },
    signal: request.signal,
  });

  return new Response(stream, { headers: NDJSON_HEADERS });
});
