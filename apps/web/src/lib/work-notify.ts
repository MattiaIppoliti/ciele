import type { Improvement, ImprovementPatch } from "@agent-hub/core";
import type { Db } from "@agent-hub/db";
import type { WorkActivityEntry, WorkNotificationRow } from "@ciele/ops";

/**
 * The host half of the `workLog` port (#1051, #1048) and of
 * `notifyImprovementUpdate`.
 *
 * Every write runs on the system Db because neither table has a member write
 * policy; whoever calls decided the row (who did it, who hears about it). The
 * database adds the rest: which channels the recipient wants, and the job that
 * emails them (20261228133000, `member-mail.ts` in the runtime).
 */

export async function recordWorkActivity(system: Db, rows: WorkActivityEntry[]): Promise<void> {
  for (const row of rows) await system.table("workActivity").insert(row);
}

export async function raiseMemberNotifications(system: Db, rows: WorkNotificationRow[]): Promise<void> {
  for (const row of rows) await system.table("memberNotifications").insert(row);
}

/**
 * Who hears about an Improvement's update: its new assignee, and its reporter
 * once it is done. Never the Member who made the change, and only people still
 * in the Organization.
 */
export function improvementNotices(
  change: {
    before: Improvement;
    updated: Improvement;
    patch: ImprovementPatch;
    actorId: string | null;
    teammateId: string | null;
  },
  memberIds: readonly string[]
): WorkNotificationRow[] {
  const { before, updated, patch, actorId, teammateId } = change;
  const told = (recipientId: string | null, kind: "improvement_assigned" | "improvement_closed") =>
    recipientId && recipientId !== actorId && memberIds.includes(recipientId)
      ? [
          {
            organizationId: updated.organizationId,
            recipientId,
            kind,
            improvementId: updated.id,
            projectId: null,
            taskId: null,
            actorMemberId: actorId,
            actorTeammateId: teammateId,
          },
        ]
      : [];
  return [
    ...(patch.assigneeId !== undefined && updated.assigneeId !== before.assigneeId
      ? told(updated.assigneeId, "improvement_assigned")
      : []),
    ...(patch.status === "done" && before.status !== "done" ? told(updated.createdBy, "improvement_closed") : []),
  ];
}
