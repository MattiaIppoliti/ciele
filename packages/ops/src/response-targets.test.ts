import { expect, it } from "vitest";
import { defaultChannelAvailability } from "@agent-hub/core";
import { DEMO_MEMBER, DEMO_ORG, getMockDb } from "@agent-hub/db";
import { updateHelpDeskOp } from "./help-desks";
import type { OperationContext } from "./operation";
import { listResponseTargetsOp, startDeskResponseTargets } from "./response-targets";

const db = getMockDb();
const ctx: OperationContext = { organizationId: DEMO_ORG.id, userId: DEMO_MEMBER.userId, role: "editor", db, ports: {} };

async function waitingConversation() {
  const assistant = await db.createAssistant(DEMO_ORG.id, { title: "Targets" });
  return db.createConversation({ assistantId: assistant.id, subjectType: "visitor", subjectId: "v" });
}

it("starts one clock per target that is set, with the desk's schedule", async () => {
  const hours = { ...defaultChannelAvailability().hours, monday: { enabled: true, ranges: [{ id: "r", opensHour: 9, opensMinute: 0, closesHour: 17, closesMinute: 0 }] } };
  for (const day of ["tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const) hours[day] = { enabled: false, ranges: [] };
  const schedule = await db.saveBusinessHours(DEMO_ORG.id, null, { name: "Mondays", timezone: "UTC", hours, holidays: [], isDefault: false });
  const { id } = await db.createHelpDesk(DEMO_ORG.id, { name: "Targets" });
  const start = async (now: string) => {
    const conversation = await waitingConversation();
    await startDeskResponseTargets(db, (await db.getHelpDesk(id))!, conversation.id, new Date(now));
    return listResponseTargetsOp.run(ctx, { conversationIds: [conversation.id] });
  };
  expect(await start("2026-07-06T16:50:00.000Z")).toEqual([]);

  await updateHelpDeskOp.run(ctx, { id, patch: { firstReplyTargetMinutes: 20, targetBusinessHoursId: schedule.id } });
  expect(await start("2026-07-06T16:50:00.000Z")).toMatchObject([
    { kind: "first_reply", helpDeskId: id, startedAt: "2026-07-06T16:50:00.000Z", warnAt: "2026-07-13T09:05:00.000Z", dueAt: "2026-07-13T09:10:00.000Z" },
  ]);

  await updateHelpDeskOp.run(ctx, { id, patch: { firstReplyTargetMinutes: null, solveTargetMinutes: 60, targetBusinessHoursId: null } });
  const [late] = await start("2026-07-06T16:50:00.000Z");
  expect(late).toMatchObject({ kind: "solve", dueAt: "2026-07-06T17:50:00.000Z" });
  expect((await listResponseTargetsOp.run(ctx, { late: true })).map((row) => row.id)).toContain(late!.id);
});

it("refuses a target out of range and a schedule that is not there", async () => {
  const { id } = await db.createHelpDesk(DEMO_ORG.id, { name: "Refusals" });
  for (const minutes of [0, 1.5, 10_081]) {
    expect(updateHelpDeskOp.input.safeParse({ id, patch: { solveTargetMinutes: minutes } }).success).toBe(false);
  }
  await expect(updateHelpDeskOp.run(ctx, { id, patch: { targetBusinessHoursId: "missing" } })).rejects.toThrow("Business hours not found");
});
