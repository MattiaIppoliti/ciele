import { CardCount, CardEmpty, CardRows } from "@/components/dashboard/card-parts";
import { requirePageMember } from "@/lib/authz";
import { serverDates } from "@/lib/server-dates";
import { agoText } from "@/lib/work/work-format";

/** The newest three at every size: the count says how many there are. */
export async function alertsCard() {
  const { db, organizationId, reads } = await requirePageMember();
  const [count, newest, dates] = await Promise.all([
    reads.activeAlertCount(),
    db.listActiveAlerts(organizationId, 3),
    serverDates(),
  ]);
  if (count === 0) return <CardEmpty>No active alerts</CardEmpty>;
  return (
    <>
      <CardCount count={count} label="active" />
      <CardRows
        rows={newest.map((alert) => ({ id: alert.id, title: alert.title, aside: agoText(alert.detectedAt, dates) }))}
      />
    </>
  );
}
