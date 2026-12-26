import { NextRequest } from "next/server";
import { desksWithAvailableOperator } from "@ciele/ops";
import { listEscalationDesks } from "@/lib/escalation-desks";
import { requireWidgetGate, resolveWidgetContext, widgetOptions } from "@/lib/widget-db";

/**
 * The escalation menu data for the published widget: the help desks this
 * assistant offers (helpDeskSettings.selectedIds from the Publication
 * snapshot) with their enabled support channels. The widget-safe mapping
 * lives in @/lib/escalation-desks, shared with the editor Preview.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ assistantId: string }> }
) {
  const ctx = await resolveWidgetContext(request, params);
  if (ctx instanceof Response) return ctx;
  const refused = requireWidgetGate(ctx, request);
  if (refused) return refused;
  const { db, publication, cors } = ctx;
  const config = publication.config;

  const payload = await listEscalationDesks(
    db,
    config.assistant.organizationId,
    config.assistant.helpDeskSettings?.selectedIds ?? [],
    await desksWithAvailableOperator(db, config.assistant.organizationId)
  );

  return Response.json({ helpDesks: payload }, { headers: cors });
}

export const OPTIONS = widgetOptions;
