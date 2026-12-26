import { describe, expect, it } from "vitest";
import { DEMO_MEMBER, DEMO_ORG } from "@agent-hub/db";
import { createProjectOp } from "@ciele/ops";
import { createFlowTask } from "./flow-tasks";
import { getServiceRoleDb } from "./service-db";

const db = getServiceRoleDb();
const project = (visibility: "organization" | "private") =>
  createProjectOp.run({ organizationId: DEMO_ORG.id, userId: DEMO_MEMBER.userId, role: "owner", db }, { name: `Flow ${crypto.randomUUID()}`, description: "", visibility });
const task = (projectId: string, organizationId = DEMO_ORG.id) =>
  createFlowTask({ organizationId, projectId, title: "Call back", description: "Low rating.", priority: "high" });

describe("the task of a Flow", () => {
  it("is created without an author or an assignee", async () => {
    const { id } = await project("organization");
    await task(id);
    expect(await db.table("tasks").list({ projectId: id })).toMatchObject([
      { title: "Call back", description: "Low rating.", priority: "high", createdBy: null, assigneeMemberId: null, status: "to_do" },
    ]);
  });

  it("links the conversation the event was about", async () => {
    const { id } = await project("organization");
    const assistant = await db.createAssistant(DEMO_ORG.id, { title: "Support" });
    const conversation = await db.createConversation({ assistantId: assistant.id, subjectType: "visitor", subjectId: "v", title: "Late" });
    await createFlowTask({
      organizationId: DEMO_ORG.id, projectId: id, title: "Call back", description: "Low rating.", priority: "none", conversationId: conversation.id,
    });
    expect(await db.table("tasks").list({ projectId: id })).toMatchObject([{ conversationId: conversation.id }]);
  });

  it("is refused for a private, archived, missing or foreign project", async () => {
    const hidden = await project("private");
    const archived = await project("organization");
    await db.table("projects").update(archived.id, { archived: true });
    const open = await project("organization");
    await expect(task(hidden.id)).rejects.toThrow();
    await expect(task(archived.id)).rejects.toThrow();
    await expect(task("missing")).rejects.toThrow();
    await expect(task(open.id, "another-organization")).rejects.toThrow();
    for (const { id } of [hidden, archived, open]) expect(await db.table("tasks").list({ projectId: id })).toEqual([]);
  });
});
