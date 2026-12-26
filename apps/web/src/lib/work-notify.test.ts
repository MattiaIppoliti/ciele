import { beforeEach, describe, expect, it } from "vitest";
import type { Improvement } from "@agent-hub/core";
import { DEMO_MEMBER, DEMO_ORG, getMockDb, resetMockDb } from "@agent-hub/db";
import { improvementNotices, raiseMemberNotifications } from "./work-notify";

const db = getMockDb();
const [ACTOR, ASSIGNEE, REPORTER] = [DEMO_MEMBER.userId, "u-andrea", "u-martina"];
const MEMBERS = [ACTOR, ASSIGNEE, REPORTER];

beforeEach(() => resetMockDb());

describe("improvementNotices", () => {
  const before = { id: "i1", organizationId: DEMO_ORG.id, assigneeId: null, status: "todo", createdBy: REPORTER } as unknown as Improvement;
  const told = (patch: Partial<Improvement>, over: { actorId?: string; teammateId?: string; from?: Partial<Improvement> } = {}) => {
    const from = { ...before, ...over.from };
    return improvementNotices(
      { before: from, updated: { ...from, ...patch }, patch, actorId: over.actorId ?? ACTOR, teammateId: over.teammateId ?? null },
      MEMBERS
    ).map((row) => [row.recipientId, row.kind]);
  };

  it("tells the new assignee and, once done, the reporter", () => {
    expect(told({ assigneeId: ASSIGNEE, status: "done" })).toEqual([
      [ASSIGNEE, "improvement_assigned"],
      [REPORTER, "improvement_closed"],
    ]);
  });

  it("never tells the Member who did it", () => {
    expect(told({ assigneeId: ACTOR })).toEqual([]);
    expect(told({ status: "done" }, { actorId: REPORTER })).toEqual([]);
  });

  it("says nothing about a change that changed neither, or to somebody who left", () => {
    expect(told({ assigneeId: ASSIGNEE }, { from: { assigneeId: ASSIGNEE } })).toEqual([]);
    expect(told({ status: "done" }, { from: { status: "done" } })).toEqual([]);
    expect(told({ status: "done" }, { from: { createdBy: "departed" } })).toEqual([]);
  });
});

it("writes the rows and leaves the email to its job", async () => {
  const [improvement] = await db.listImprovements(DEMO_ORG.id);
  const before = { ...improvement!, assigneeId: null };
  await raiseMemberNotifications(
    db,
    improvementNotices(
      { before, updated: { ...before, assigneeId: ASSIGNEE }, patch: { assigneeId: ASSIGNEE }, actorId: ACTOR, teammateId: null },
      MEMBERS
    )
  );
  const [row] = await db.table("memberNotifications").list({ recipientId: ASSIGNEE });
  expect(row).toMatchObject({ kind: "improvement_assigned", improvementId: improvement!.id, actorMemberId: ACTOR, emailDueAt: expect.any(String) });
});
