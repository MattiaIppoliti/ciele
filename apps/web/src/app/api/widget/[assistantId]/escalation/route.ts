import { NextRequest } from "next/server";
import {
  escalateConversation,
  type EscalationRequest,
} from "@/lib/escalation";
import { wakeEventFlows } from "@/lib/event-flows";
import { checkEscalationFields, readWidgetBody } from "@/lib/widget-body";
import {
  requireWidgetGate,
  resolveWidgetContext,
  widgetOptions,
  widgetSubject,
} from "@/lib/widget-db";
import {
  checkEscalationAllowance,
  MAX_VISITOR_ID_CHARS,
  widgetThrottledResponse,
} from "@/lib/widget-rate-limit";
import { ESCALATION_FIELD_LIMITS, WIDGET_BODY_LIMITS } from "@/lib/widget-limits";

/**
 * Widget escalation surface: a thin adapter over `escalateConversation`
 * (the whole transaction lives in @/lib/escalation; the escalation *menu*
 * is served by the sibling help-desks route from the one widget-safe
 * channel projection in @/lib/escalation-desks).
 *
 * POST, records that the visitor escalated: marks the conversation escalated
 *        and, if the desk has "Auto-generate improvements" on, creates an
 *        Improvement from the last AI answer. When the body carries a
 *        channelId + form values (an email channel's form submission), the
 *        escalation email is composed from the channel's configured form and
 *        sent through the runtime email transport.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ assistantId: string }> }
) {
  const ctx = await resolveWidgetContext(request, params);
  if (ctx instanceof Response) return ctx;
  const refused = requireWidgetGate(ctx, request);
  if (refused) return refused;
  const { db, assistantId, publication, cors } = ctx;

  const raw = await readWidgetBody(request, WIDGET_BODY_LIMITS.escalation, cors);
  if (raw instanceof Response) return raw;
  const body = JSON.parse(raw) as EscalationRequest;
  if ((body.visitorId ?? "").length > MAX_VISITOR_ID_CHARS) {
    return new Response("Bad request", { status: 400, headers: cors });
  }
  // The form is held to its limits before it is hashed, stored, emailed or
  // filed: every value below this line is copied somewhere.
  const refusal = checkEscalationFields(body.fields);
  if (refusal === "not_a_form") {
    return new Response("Bad request", { status: 400, headers: cors });
  }
  if (refusal) {
    return Response.json({ error: refusal, limits: ESCALATION_FIELD_LIMITS }, { status: 413, headers: cors });
  }
  // Gate-resolved subject (#662): an SSO-signed user escalates as their
  // verified subject; anonymous traffic keeps the visitor-id rule.
  const subject = widgetSubject(
    request,
    publication.config.assistant.organizationId,
    (body.visitorId ?? "").trim()
  );

  // Before anything is read or sent: each submission can put an email or a
  // ticket in front of the customer's support team.
  const allowance = checkEscalationAllowance({
    assistantId,
    subjectId: subject.id,
    headers: request.headers,
  });
  if (!allowance.allowed) return widgetThrottledResponse(allowance, cors);

  const outcome = await escalateConversation({
    db,
    assistantId,
    assistant: publication.config.assistant,
    request: body,
    subject,
  });

  switch (outcome.kind) {
    case "bad_request":
      return new Response("Bad request", { status: 400, headers: cors });
    case "not_found":
      return new Response("Not found", { status: 404, headers: cors });
    case "missing_fields":
      return Response.json(
        { error: `Missing required fields: ${outcome.missing.join(", ")}` },
        { status: 400, headers: cors }
      );
    case "endpoint_failed":
      return Response.json(
        { error: "The escalation endpoint could not be reached." },
        { status: 502, headers: cors }
      );
    case "ticket_invalid":
      return Response.json({ ticketInvalid: outcome.message }, { status: 400, headers: cors });
    case "ticket_pending":
      return Response.json({ ticketPending: true }, { status: 202, headers: cors });
    case "ticket_failed":
      // The Widget reads `ticketFailed` to offer the desk's other channels.
      return Response.json(
        { error: "The ticket could not be filed.", ticketFailed: true },
        { status: 502, headers: cors }
      );
    case "ok":
      wakeEventFlows();
      return Response.json(
        { ok: true, email: outcome.email, waiting: outcome.waiting, ...(outcome.ticket ? { ticket: outcome.ticket } : {}) },
        { headers: cors }
      );
  }
}

export const OPTIONS = widgetOptions;
