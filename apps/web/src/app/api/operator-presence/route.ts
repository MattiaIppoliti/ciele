import { listMemberNotificationsOp, setOperatorStatusOp } from "@ciele/ops";
import { NO_STORE, consoleSession, runConsoleOperation } from "@/lib/console-route";
import { getDb } from "@/lib/data";
import { runOperation } from "@/lib/operations";
import type { PresenceRenewal } from "@/lib/operator-presence";
import { readSidebarCounts } from "@/lib/sidebar-counts";

/**
 * The operator presence heartbeat (#1084): renew the signed-in Member's
 * Available lease, and answer their unread assignment notices and the counts
 * the sidebar shows.
 *
 * A route handler rather than a Server Action, for the reason in
 * `lib/operator-presence.ts`: the console shell calls this every 15 seconds on
 * every page, and an action's response is applied by the router.
 *
 * It runs the same operation the action did, so the rules are unchanged:
 * `inbox:operate` is required, a renewal never revives an explicit Away, and
 * a lapsed lease answers `away`.
 */

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const session = await consoleSession(request);
  if (session instanceof Response) return session;
  const renewed = await runConsoleOperation(request, setOperatorStatusOp, { status: "available", renewOnly: true });
  if (renewed instanceof Response) return renewed;
  const { status } = renewed.result;

  // The sidebar badges come along, because a fetch does not re-render the
  // shell the way the action did: the client refreshes it when they moved.
  const db = await getDb();
  const organizationId = session.organization.id;
  const [notices, counts] =
    status === "available"
      ? await Promise.all([
          runOperation(listMemberNotificationsOp, {
            kinds: ["conversation_assigned"],
            unreadOnly: true,
            limit: 200,
          }).catch(() => null),
          readSidebarCounts(() => db.countActiveAlerts(organizationId)),
        ])
      : [[], null];
  const renewal: PresenceRenewal = {
    status,
    notificationIds: notices?.map((row) => row.id) ?? null,
    counts,
  };
  return Response.json(renewal, { headers: NO_STORE });
}
