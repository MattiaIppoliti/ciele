import { notificationPulseOp } from "@ciele/ops";
import { reportError } from "@agent-hub/diagnostics";
import { getSession } from "@/lib/auth";
import { wakeEventFlows } from "@/lib/event-flows";
import { wakeMemberMail } from "@/lib/member-mail";
import { runOperation } from "@/lib/operations";
import { getWidgetDb } from "@/lib/widget-db";

/**
 * What every visible console tab asks once a minute: has anything new reached
 * this Member?
 *
 * Its own route rather than a server action because it is a read on a timer: an
 * action would re-render the page on every tick. It is also the clock behind
 * response target notices, which nothing else watches between two cron ticks.
 * Each is raised once however many tabs ask.
 */

export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getSession();
  if (!session?.organization) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const organizationId = session.organization.id;
  const raised = await getWidgetDb()
    .raiseResponseTargetNotices(organizationId, new Date().toISOString())
    .catch((error: unknown) => {
      reportError("notifications.response_targets", error, { organizationId });
      return 0;
    });
  if (raised > 0) {
    wakeMemberMail();
    // A missed target is also an event a Flow can start from.
    wakeEventFlows();
  }
  return Response.json(await runOperation(notificationPulseOp, {}), {
    headers: { "Cache-Control": "private, no-store" },
  });
}
