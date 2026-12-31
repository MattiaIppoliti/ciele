import { z } from "zod";
import type { Db } from "@agent-hub/db";
import type { HelpDesk, ResponseTarget, ResponseTargetKind } from "@agent-hub/core";
import { responseTargetDue } from "@agent-hub/core";
import { defineOperation } from "./operation";

/**
 * Response targets: the clocks a wait starts, and the Inbox's read of them.
 * The database ends them (first operator message, close) and nothing else does.
 */

/** Starts the desk's targets for a Visitor who begins to wait now. */
export async function startDeskResponseTargets(
  db: Db,
  desk: HelpDesk,
  conversationId: string,
  now: Date
): Promise<void> {
  const targets = (
    [
      ["first_reply", desk.firstReplyTargetMinutes],
      ["solve", desk.solveTargetMinutes],
    ] satisfies [ResponseTargetKind, number | null | undefined][]
  ).filter((target): target is [ResponseTargetKind, number] => Boolean(target[1]));
  if (!targets.length) return;
  const schedule = desk.targetBusinessHoursId
    ? await db.table("businessHours").get(desk.targetBusinessHoursId)
    : null;
  await db.startResponseTargets(
    targets.flatMap(([kind, minutes]) => {
      const due = responseTargetDue(now, minutes, schedule);
      // A schedule that never opens counts no time, so nothing can be late.
      if (!due) return [];
      return [
        {
          organizationId: desk.organizationId,
          conversationId,
          helpDeskId: desk.id,
          kind,
          startedAt: now.toISOString(),
          warnAt: due.warnAt.toISOString(),
          dueAt: due.dueAt.toISOString(),
        },
      ];
    })
  );
}

/** The most Conversations the Late filter covers, earliest due first. */
export const LATE_TARGETS_LIMIT = 500;

export const listResponseTargetsOp = defineOperation({
  name: "inbox.responseTargets.list",
  capability: "inbox:view",
  effect: "read",
  agents: "offered",
  input: z.union([
    z.object({ conversationIds: z.array(z.string().min(1)).max(500) }),
    z.object({ late: z.literal(true) }),
  ]),
  entities: () => [],
  run: (ctx, input): Promise<ResponseTarget[]> =>
    ctx.db.listResponseTargets(
      ctx.organizationId,
      "late" in input
        ? { lateAt: new Date().toISOString(), limit: LATE_TARGETS_LIMIT }
        : { conversationIds: input.conversationIds }
    ),
});
