import { withRequestDiagnostics } from "@/lib/request-diagnostics";
import { NextRequest } from "next/server";
import type { Assistant } from "@agent-hub/core";
import { parseModelSelector, resolveRequestedModel } from "@agent-hub/core";
import {
  NDJSON_HEADERS,
  sessionMetadata,
  streamConversationTurn,
} from "@agent-hub/agent";
import { openAttachments } from "@/lib/attachments";
import {
  addIdentityClaim,
  requireAllowedPage,
  resolveWidgetContext,
  widgetOptions,
  widgetSubject,
} from "@/lib/widget-db";
import { getRuntimeDb } from "@/lib/runtime-db";
import {
  MAX_VISITOR_ID_CHARS,
  checkWidgetTurnAllowance,
  widgetThrottledResponse,
} from "@/lib/widget-rate-limit";
import { readWidgetBody } from "@/lib/widget-body";
import { MAX_WIDGET_MESSAGE_CHARS, WIDGET_BODY_LIMITS } from "@/lib/widget-limits";

export const maxDuration = 300;

/**
 * Public widget chat. Always serves the latest Publication (snapshot
 * semantics), admin edits are invisible here until the next Publish.
 * The turn itself (conversation, persistence, engine, effects, stream)
 * lives in the Conversation Turn module.
 */
export const POST = withRequestDiagnostics("/api/widget/[assistantId]/chat", "widget", async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ assistantId: string }> }
) {
  const ctx = await resolveWidgetContext(request, params);
  if (ctx instanceof Response) return ctx;
  const { db, publication, cors } = ctx;
  const config = publication.config;

  // Who is speaking (#662): a valid SSO gate replaces the client-generated
  // visitor id with the verified subject; anonymous traffic is unchanged.
  // Resolved from cookies only, so the gate check runs before the body is
  // even parsed, an enforced assistant 401s whatever the payload looks like.
  const gated = widgetSubject(request, config.assistant.organizationId, "");

  // The authoritative gate: an enforced assistant answers nothing until the
  // visitor holds a valid gate cookie for its org (the widget UI is only UX).
  if (config.assistant.requireSignIn && !gated.gate) {
    return Response.json(
      { error: "sign_in_required" },
      { status: 401, headers: cors }
    );
  }

  let body: {
    visitorId: string;
    conversationId?: string | null;
    collectionId?: string | null;
    message: string;
    turnId?: string;
    studyAnswer?: unknown;
    /** True when the message came from an FAQ quick reply (verbatim answer). */
    faq?: boolean;
    /**
     * The embedding page, forwarded by the launcher. Validated in
     * `sessionMetadata`, which falls back to the request headers.
     */
    pageUrl?: string | null;
    /**
     * `"<provider>:<model id>"`, picked from the list the config route served.
     * Advisory: the allow-list on the snapshot is what decides, and a selector
     * naming anything else runs the configured model instead of failing.
     */
    model?: string | null;
    /**
     * Sealed attachment tokens from `/attachments`. The client holds them for
     * the conversation and re-sends them, so what is still in scope is what the
     * composer still shows; nothing is kept server-side.
     */
    attachments?: unknown;
  };
  // Read with a ceiling: this route is public and the body is the caller's.
  const raw = await readWidgetBody(request, WIDGET_BODY_LIMITS.chat, cors);
  if (raw instanceof Response) return raw;
  try {
    body = JSON.parse(raw);
  } catch {
    return new Response("Bad request", { status: 400, headers: cors });
  }
  // The website the launcher says it sits on, held to the allowed domains
  // before the turn costs anything.
  const unlisted = requireAllowedPage(ctx, request, body.pageUrl);
  if (unlisted) return unlisted;

  const message = (body.message ?? "").trim();
  const visitorId = (body.visitorId ?? "").trim();
  const subject = gated.gate
    ? gated
    : { ...gated, id: visitorId };

  if (!message || !subject.id || visitorId.length > MAX_VISITOR_ID_CHARS) {
    return new Response("Bad request", { status: 400, headers: cors });
  }

  if (message.length > MAX_WIDGET_MESSAGE_CHARS) {
    return Response.json(
      { error: "message_too_long", maxLength: MAX_WIDGET_MESSAGE_CHARS },
      { status: 413, headers: cors }
    );
  }

  // One caller's budget (`widget-rate-limit.ts`), checked before any Db read:
  // a refused message costs a map lookup, not a provider-connections query.
  // Keyed on the verified subject when there is one, so signing in does not
  // hand a Visitor a fresh budget per visitor id.
  const allowance = checkWidgetTurnAllowance({
    kind: "chat",
    assistantId: ctx.assistantId,
    subjectId: subject.id,
    headers: request.headers,
  });
  if (!allowance.allowed) return widgetThrottledResponse(allowance, cors);

  // Which model answers this one message (the composer's picker).
  //
  // The client sends a selector, never a model: `resolveRequestedModel` picks
  // from the snapshot's own allow-list and silently returns the configured
  // model for anything else. Silently, because the widget on a customer's page
  // may be running a Publication older than the one serving it, and a Visitor
  // should never pay for that with a refused answer. A Visitor can therefore
  // move this Organization's spend between models its admin chose, and nowhere
  // else, which is also why the empty allow-list, the default, admits nothing.
  const configured = {
    provider: config.assistant.modelProvider,
    modelId: config.assistant.modelId,
    source: config.assistant.modelSource ?? undefined,
  };
  const chosen = resolveRequestedModel(
    parseModelSelector(body.model),
    configured,
    config.assistant.allowedModels ?? []
  );

  // The published widget runs the snapshot config over the live assistant id.
  const assistant: Assistant = {
    ...config.assistant,
    modelProvider: chosen.provider,
    modelId: chosen.modelId,
    modelSource: chosen.source ?? null,
    createdAt: publication.createdAt,
    updatedAt: publication.createdAt,
  };

  const connections = await db.listProviderConnections(
    config.assistant.organizationId
  );

  // Computed ONCE, with the embed-reported page URL: a second header-only
  // sessionMetadata spread on top used to clobber the pageUrl-derived
  // launchUrl with the header fallback, breaking URL Flow Conditions.
  const metadata = sessionMetadata(request.headers, body.pageUrl ?? undefined);
  addIdentityClaim(metadata, subject);

  const stream = await streamConversationTurn({
    publicationId: publication.id,
    db,
    systemDb: getRuntimeDb(db),
    assistant,
    flows: config.flows,
    skills: config.skills ?? [],
    connections,
    organizationId: config.assistant.organizationId,
    subjectType: subject.type,
    subjectId: subject.id,
    verifiedIdentity: subject.gate
      ? { subjectId: subject.gate.subjectId, claim: subject.gate.claim }
      : undefined,
    conversationId: body.conversationId,
    collectionId: body.collectionId,
    message,
    turnId: body.turnId,
    studyAnswer: body.studyAnswer,
    faqQuestion: body.faq === true,
    // Opened here, never trusted from the client: the token is sealed because
    // this text lands in the system prompt.
    attachments: config.assistant.attachmentsEnabled
      ? openAttachments(body.attachments)
      : [],
    metadata,
    signal: request.signal,
  });

  return new Response(stream, { headers: { ...cors, ...NDJSON_HEADERS } });
});

export const OPTIONS = widgetOptions;
