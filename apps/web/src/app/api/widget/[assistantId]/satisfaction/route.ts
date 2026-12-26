import { NextRequest } from "next/server";
import { readWidgetBody } from "@/lib/widget-body";
import {
  resolveWidgetContext,
  subjectOwnsConversation,
  widgetOptions,
  widgetSubject,
} from "@/lib/widget-db";
import { MAX_SATISFACTION_COMMENT, WIDGET_BODY_LIMITS } from "@/lib/widget-limits";

/**
 * The end of chat rating: 1 to 5, and an optional comment. One value per
 * Conversation, the latest wins, and a request with no comment keeps the one
 * already stored, since choosing a star and writing a sentence are two saves.
 *
 * Its own route rather than a field on `conversation-feedback`: that one is
 * also answered by the Rust service, this one is TypeScript only.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ assistantId: string }> }
) {
  const ctx = await resolveWidgetContext(request, params);
  if (ctx instanceof Response) return ctx;
  const { db, assistantId, publication, cors } = ctx;

  const raw = await readWidgetBody(request, WIDGET_BODY_LIMITS.feedback, cors);
  if (raw instanceof Response) return raw;
  const body = parsed(raw) as {
    conversationId?: unknown;
    visitorId?: unknown;
    score?: unknown;
    comment?: unknown;
  } | null;
  const score = body?.score;
  const comment = body?.comment;
  const subject = widgetSubject(
    request,
    publication.config.assistant.organizationId,
    typeof body?.visitorId === "string" ? body.visitorId : ""
  );
  if (
    typeof body?.conversationId !== "string" ||
    !body.conversationId ||
    !subject.id ||
    typeof score !== "number" ||
    !Number.isInteger(score) ||
    score < 1 ||
    score > 5 ||
    (comment !== undefined && typeof comment !== "string")
  ) {
    return new Response("Bad request", { status: 400, headers: cors });
  }
  if (!publication.config.assistant.satisfactionSurvey) {
    return new Response("Not found", { status: 404, headers: cors });
  }

  const conversation = await db.getConversation(body.conversationId);
  if (!subjectOwnsConversation(conversation, assistantId, subject)) {
    return new Response("Not found", { status: 404, headers: cors });
  }

  const text = comment?.trim().slice(0, MAX_SATISFACTION_COMMENT);
  await db.updateConversationMetadata(conversation.id, {
    csatScore: score,
    ...(text ? { csatComment: text } : {}),
  });
  return Response.json({ ok: true }, { headers: cors });
}

function parsed(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export const OPTIONS = widgetOptions;
