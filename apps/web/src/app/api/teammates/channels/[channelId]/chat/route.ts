import { withRequestDiagnostics } from "@/lib/request-diagnostics";
import { parseModelSelector, resolveRequestedModel } from "@agent-hub/core";
import { chatModelCandidates } from "@agent-hub/agent";
import { chatAllowedModels } from "@/lib/teammates/ciele-ai";
import { AUTO_MODEL, resolveAutoModel } from "@/lib/teammates/auto-model";
import { listPlatformEvalModels } from "@/lib/platform";
import { openAttachments } from "@/lib/attachments";
import { NextRequest } from "next/server";
import { CHANNEL_NDJSON_HEADERS, streamChannelChain } from "@agent-hub/agent";
import { OperationError, postChannelMessageOp } from "@ciele/ops";
import { profileName } from "@/lib/auth";
import { consoleSession } from "@/lib/console-route";
import { getDb } from "@/lib/data";
import { resolveTeammateActions } from "@/lib/teammates/actions";
import { runOperation } from "@/lib/operations";

export const maxDuration = 300;

/**
 * A message in a Teammate channel, and everything it sets off (#778).
 *
 * Two halves, and the split is deliberate. The **message** goes through
 * `postChannelMessageOp`, so the membership rule, the mention resolution and the
 * durable write are the operations layer's and are tested there. The **chain** is
 * the runtime's: `streamChannelChain` runs one turn per addressed Teammate,
 * queues whoever they address, and stops at the caps.
 *
 * Nothing here decides who may answer. The operation returns the targets, which
 * are the Teammates the message named and that are seated and live; a Teammate
 * nobody named takes no turn, and there is no branch that could make it.
 */
export const POST = withRequestDiagnostics("/api/teammates/channels/[channelId]/chat", "channel", async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ channelId: string }> }
) {
  const session = await consoleSession(request);
  if (session instanceof Response) return session;

  const { channelId } = await params;
  const body = (await request.json()) as { message?: string; model?: unknown; attachments?: unknown; replyToId?: unknown };
  const message = typeof body.message === "string" ? body.message.trim() : "";
  if (body.replyToId !== undefined && typeof body.replyToId !== "string") return new Response("Invalid reply message", { status: 400 });
  if (!message) return new Response("Empty message", { status: 400 });

  // The operation refuses with `not_found` for a channel this Member is not in,
  // which is the same answer it gives for one that does not exist.
  const posted = await runOperation(postChannelMessageOp, {
    id: channelId,
    message,
    replyToId: typeof body.replyToId === "string" ? body.replyToId : undefined,
  }).catch((error: unknown) => {
    if (error instanceof OperationError && error.code === "not_found") return null;
    throw error;
  });
  if (!posted) return new Response("Group or reply message not found", { status: 404 });

  const db = await getDb();
  const connections = await db.listProviderConnections(session.organization.id);

  const allowed = chatAllowedModels({ systemKind: "ciele_ai", allowedModels: [] });
  const auto = body.model === AUTO_MODEL
    ? await resolveAutoModel(db, session.organization.id, chatModelCandidates(allowed[0], allowed, connections, await listPlatformEvalModels()))
    : null;
  const teammates = posted.teammates.map((teammate) => {
    const chosen = resolveRequestedModel(parseModelSelector(auto?.selector ?? (typeof body.model === "string" ? body.model : null)), {
      provider: teammate.modelProvider, modelId: teammate.modelId, source: teammate.modelSource ?? undefined,
    }, allowed);
    return { ...teammate, modelProvider: chosen.provider, modelId: chosen.modelId, modelSource: chosen.source ?? null };
  });
  const stream = await streamChannelChain({
    db,
    organizationId: session.organization.id,
    channel: posted.channel,
    roster: posted.roster,
    teammates,
    attachments: openAttachments(body.attachments),
    connections,
    startMessage: posted.message,
    // Every turn in the chain, and every mutation a granted Teammate makes
    // inside it, records this Member (#778, story 8).
    startedBy: {
      userId: session.userId,
      name: profileName(session.profile) ?? (session.email || undefined),
    },
    targets: posted.targets,
    teammateActions: (teammate) =>
      resolveTeammateActions({
        teammate,
        organizationId: session.organization.id,
        userId: session.userId,
        role: session.role,
        capabilities: session.capabilities,
        actorEmail: session.email,
        // The channel's bound Project is where this thread's decisions belong,
        // so it wins over whatever the Teammate is attached to elsewhere
        // (#776, story 11). With no binding, its own Project stands.
        projectId: posted.channel.projectId ?? teammate.projectId,
      }),
    signal: request.signal,
  });

  return new Response(stream, { headers: { ...CHANNEL_NDJSON_HEADERS, "X-Channel-Message-Id": posted.message.id } });
});
