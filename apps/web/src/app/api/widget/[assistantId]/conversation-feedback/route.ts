import { NextRequest } from "next/server";
import { readWidgetBody } from "@/lib/widget-body";
import {
  requireWidgetGate,
  resolveWidgetContext,
  subjectOwnsConversation,
  widgetOptions,
  widgetSubject,
} from "@/lib/widget-db";
import { WIDGET_BODY_LIMITS } from "@/lib/widget-limits";

/**
 * Conversation-level "Send feedback" from the widget's ⋯ menu, the public
 * counterpart of the admin preview's sendConversationFeedbackAction, writing
 * the same metadata fields so the Inbox shows both identically. Ownership is
 * the widget surface's standard rule: the visitor may only leave feedback on
 * a conversation they started with this assistant.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ assistantId: string }> }
) {
  const ctx = await resolveWidgetContext(request, params);
  if (ctx instanceof Response) return ctx;
  // An Assistant that requires sign in answers nobody without it, on this
  // route as on chat: the body is not read and no row is looked up first.
  const gated = requireWidgetGate(ctx, request);
  if (gated) return gated;
  const { db, assistantId, publication, cors } = ctx;

  const raw = await readWidgetBody(request, WIDGET_BODY_LIMITS.feedback, cors);
  if (raw instanceof Response) return raw;
  const body = JSON.parse(raw) as {
    conversationId?: string;
    visitorId?: string;
    text?: string;
  };
  const text = body.text?.trim();
  const subject = widgetSubject(
    request,
    publication.config.assistant.organizationId,
    body.visitorId ?? ""
  );
  if (!body.conversationId || !subject.id || !text) {
    return new Response("Bad request", { status: 400, headers: cors });
  }

  const conversation = await db.getConversation(body.conversationId);
  if (!subjectOwnsConversation(conversation, assistantId, subject)) {
    return new Response("Not found", { status: 404, headers: cors });
  }

  await db.updateConversationMetadata(conversation.id, {
    feedbackText: text.slice(0, 2000),
    feedbackAt: new Date().toISOString(),
  });
  return Response.json({ ok: true }, { headers: cors });
}

export const OPTIONS = widgetOptions;
