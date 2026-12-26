import { mostUrgentTarget, type DashboardCardSize } from "@agent-hub/core";
import { LATE_TARGETS_LIMIT, listResponseTargetsOp } from "@ciele/ops";
import { CARD_ROWS } from "@/components/dashboard/dashboard-cards";
import { CardCount, CardEmpty, CardRows } from "@/components/dashboard/card-parts";
import { PriorityIcon } from "@/components/work/work-icons";
import { requirePageMember } from "@/lib/authz";
import { subjectName } from "@/lib/inbox/conversation-filter";
import { responseTargetChip } from "@/lib/inbox/response-target";
import { waitedLabel } from "@/lib/inbox/waiting";
import { runOperation } from "@/lib/operations";
import { serverDates } from "@/lib/server-dates";
import { waitingConversations } from "@/lib/sidebar-counts";

const conversationHref = (id: string) => `/inbox?conversation=${encodeURIComponent(id)}`;

export async function waitingCard(size: DashboardCardSize) {
  const queue = await waitingConversations();
  if (queue.length === 0) return <CardEmpty>Nobody is waiting</CardEmpty>;
  return (
    <>
      <CardCount count={queue.length} label="waiting" />
      <CardRows
        rows={queue.slice(0, CARD_ROWS[size]).map((row) => ({
          id: row.conversationId,
          title: row.title || row.subjectId,
          detail: [waitedLabel(row.waitedMs), row.helpDeskName].filter(Boolean).join(" · "),
          href: conversationHref(row.conversationId),
        }))}
      />
    </>
  );
}

export async function openCard(size: DashboardCardSize) {
  const { db, organizationId } = await requirePageMember();
  const limit = CARD_ROWS[size];
  const page = await db.getInboxPage(organizationId, { status: "open", staff: "", limit: limit + 1 });
  if (page.triageAvailable === false) throw new Error("Conversation status is not available yet");
  if (page.conversations.length === 0) return <CardEmpty>No open conversations</CardEmpty>;
  return (
    <>
      <CardRows
        rows={page.conversations.slice(0, limit).map((row) => {
          const priority = row.triage?.priority ?? "none";
          return {
            id: row.id,
            title: row.title || subjectName(row),
            detail: subjectName(row),
            aside: priority !== "none" && <PriorityIcon priority={priority} className="size-4" />,
            href: conversationHref(row.id),
          };
        })}
      />
      {page.conversations.length > limit && (
        <p className="text-muted-foreground mt-2 text-xs">There are more in the Inbox.</p>
      )}
    </>
  );
}

export async function lateCard(size: DashboardCardSize) {
  const { db, organizationId } = await requirePageMember();
  const targets = await runOperation(listResponseTargetsOp, { late: true });
  // Earliest due first. A Conversation can be late for its reply and its solve.
  const ids = [...new Set(targets.map((target) => target.conversationId))];
  if (ids.length === 0) return <CardEmpty>Nothing is late</CardEmpty>;
  const shown = ids.slice(0, CARD_ROWS[size]);
  const [dates, page] = await Promise.all([
    serverDates(),
    db.getInboxPage(organizationId, { conversationIds: shown, staff: "include", limit: shown.length }),
  ]);
  const now = Date.now();
  return (
    <>
      <CardCount count={ids.length} more={targets.length >= LATE_TARGETS_LIMIT} label="late" />
      <CardRows
        rows={shown.map((id) => {
          const row = page.conversations.find((conversation) => conversation.id === id);
          const target = mostUrgentTarget(targets.filter((candidate) => candidate.conversationId === id));
          return {
            id,
            title: row ? row.title || subjectName(row) : "Conversation",
            detail: target && responseTargetChip(target, now, dates.dateTime).text,
            href: conversationHref(id),
          };
        })}
      />
    </>
  );
}
