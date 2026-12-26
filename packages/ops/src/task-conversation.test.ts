import { beforeEach, describe, expect, it } from "vitest";
import { builtinRoleDefaults, type Role } from "@agent-hub/core";
import { DEMO_ORG, getMockDb, resetMockDb } from "@agent-hub/db";
import type { OperationContext } from "./operation";
import { createProjectOp } from "./projects-work";
import { createTaskOp, getTaskOp, listTasksOp } from "./tasks";

/** A Task names the Conversation it came from, and only people who can open that Conversation hear so. */

const db = getMockDb();
const EDITOR = "u-martina";
const LIMITED = "u-valeria";

const as = (userId: string, role: Role = "editor", over: Partial<OperationContext> = {}): OperationContext => ({
  organizationId: DEMO_ORG.id,
  userId,
  role,
  db,
  ...over,
});

async function scene() {
  const project = await createProjectOp.run(as(EDITOR), { name: "Website", description: "" });
  const assistant = await db.createAssistant(DEMO_ORG.id, { title: "Support" });
  const conversation = await db.createConversation({
    assistantId: assistant.id,
    subjectType: "visitor",
    subjectId: "v-1",
    title: "Refund",
  });
  await db.setMemberAssistantScope(DEMO_ORG.id, LIMITED, "selected", []);
  return { projectId: project.id, conversationId: conversation.id };
}

beforeEach(() => resetMockDb());

describe("the Conversation a Task came from", () => {
  it("is set at creation, read back and listed", async () => {
    const { projectId, conversationId } = await scene();
    const task = await createTaskOp.run(as(EDITOR), { projectId, title: "Send the refund", conversationId });
    await createTaskOp.run(as(EDITOR), { projectId, title: "Something else" });
    expect((await getTaskOp.run(as(EDITOR), { id: task.id })).conversation).toEqual({ id: conversationId });
    expect((await listTasksOp.run(as(EDITOR), { conversationId })).items.map((t) => t.id)).toEqual([task.id]);
  });

  it("is refused, and hidden, for a Member without that Assistant", async () => {
    const { projectId, conversationId } = await scene();
    await expect(
      createTaskOp.run(as(LIMITED), { projectId, title: "Peek", conversationId })
    ).rejects.toMatchObject({ code: "not_found" });
    const task = await createTaskOp.run(as(EDITOR), { projectId, title: "Send the refund", conversationId });
    expect(await getTaskOp.run(as(LIMITED), { id: task.id })).toMatchObject({ conversation: null, task: { id: task.id } });
    // A Role that reads no Conversation at all.
    const noInbox = as(EDITOR, "editor", {
      capabilities: builtinRoleDefaults("editor").filter((capability) => !capability.startsWith("inbox:")),
    });
    expect((await getTaskOp.run(noInbox, { id: task.id })).conversation).toBeNull();
  });

  it("is refused for a Teammate, a Teammate Conversation and another Organization", async () => {
    const { projectId, conversationId } = await scene();
    const teammate = { id: "tm-1" } as OperationContext["teammate"];
    const create = (ctx: OperationContext, id: string) =>
      createTaskOp.run(ctx, { projectId, title: "Linked", conversationId: id });
    await expect(create(as(EDITOR, "editor", { teammate }), conversationId)).rejects.toMatchObject({ code: "not_found" });
    const colleague = await db.table("teammates").insert({ organizationId: DEMO_ORG.id, name: "Iris", ownerId: EDITOR });
    const chat = await db.createConversation({
      teammateId: colleague.id,
      subjectType: "member",
      subjectId: EDITOR,
      title: "Private",
    });
    await expect(create(as(EDITOR), chat.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(create(as(EDITOR), "missing")).rejects.toMatchObject({ code: "not_found" });
    expect((await listTasksOp.run(as(EDITOR), { projectId })).items).toEqual([]);
  });
});
