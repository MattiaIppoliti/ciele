import { describe, expect, it, vi } from "vitest";
import { capabilitiesForLadderRole, type AssistantAccessRole, type Role } from "@agent-hub/core";
import { DEMO_MEMBER, DEMO_ORG, getMockDb } from "@agent-hub/db";
import {
  createTeammateOp,
  deleteAssistantOp,
  deleteFlowOp,
  deleteFromTrashOp,
  deleteHelpDeskOp,
  deleteSourceOp,
  deleteTeammateOp,
  listTeammatesOp,
  listTrashOp,
  restoreFromTrashOp,
  type OperationContext,
  type OperationPorts,
} from "./index";

const db = getMockDb();
const org = DEMO_ORG.id;

/** A context whose access rows on live Assistants are `access`, as the row policies would answer. */
function context(role: Role, ports: OperationPorts = {}, access: Record<string, AssistantAccessRole> = {}, scope: "all" | "selected" = "all"): OperationContext {
  return {
    organizationId: org, userId: DEMO_MEMBER.userId, role, capabilities: capabilitiesForLadderRole(role), ports,
    db: new Proxy(db, {
      get: (target, property, receiver) =>
        property === "getMemberAssistantGrant"
          ? async (_org: string, _user: string, id: string) => ({ role, scope, override: access[id] ? { role: access[id], capabilities: null } : null })
          : Reflect.get(target, property, receiver),
    }),
  };
}
const names = async (ctx: OperationContext) => (await listTrashOp.run(ctx, {})).map((item) => item.name);
const newAssistant = (title: string) => db.createAssistant(org, { title });

describe("the Trash", () => {
  it("takes the published Widget down at once, and back up on restore", async () => {
    const invalidatePublication = vi.fn();
    const ctx = context("admin", { invalidatePublication });
    const assistant = await newAssistant("Library helper");
    const { trashId } = await deleteAssistantOp.run(ctx, { id: assistant.id });
    expect(invalidatePublication).toHaveBeenCalledWith(assistant.id);
    expect(await listTrashOp.run(ctx, {})).toContainEqual(expect.objectContaining({ id: trashId, name: "Library helper", kind: "assistant" }));
    const restored = await restoreFromTrashOp.run(ctx, { id: trashId });
    expect(restored).toMatchObject({ kind: "assistant", entityId: assistant.id });
    expect(restoreFromTrashOp.entities({ id: trashId }, restored)).toContainEqual({ kind: "assistant", id: assistant.id });
    expect(invalidatePublication).toHaveBeenCalledTimes(2);
    expect((await db.getAssistant(assistant.id))?.title).toBe("Library helper");
    await expect(restoreFromTrashOp.run(ctx, { id: trashId })).rejects.toThrow("This is no longer in Trash.");
  });

  it("asks for the Assistant first when a Flow's Assistant is in the Trash too", async () => {
    const ctx = context("admin");
    const assistant = await newAssistant("Parent");
    const flow = await db.createFlow(assistant.id, { name: "Child", actions: ["custom_message"] });
    const { trashId } = await deleteFlowOp.run(ctx, { id: flow.id });
    expect((await listTrashOp.run(ctx, {})).find((item) => item.id === trashId)?.parentName).toBe("Parent");
    const parent = await deleteAssistantOp.run(ctx, { id: assistant.id });
    await expect(restoreFromTrashOp.run(ctx, { id: trashId })).rejects.toThrow('Restore the assistant "Parent" first.');
    await restoreFromTrashOp.run(ctx, { id: parent.trashId });
    await restoreFromTrashOp.run(ctx, { id: trashId });
    expect((await db.getFlow(flow.id))?.name).toBe("Child");
  });

  it("shows and hands out nothing the caller could not have deleted", async () => {
    const admin = context("admin");
    const desk = await db.createHelpDesk(org, { name: "Secret desk" });
    const assistant = await newAssistant("Secret assistant");
    const flow = await db.createFlow(assistant.id, { name: "Secret flow", actions: ["custom_message"] });
    const ids = [
      (await deleteHelpDeskOp.run(admin, { id: desk.id })).trashId,
      (await deleteFlowOp.run(admin, { id: flow.id })).trashId,
      (await deleteAssistantOp.run(admin, { id: assistant.id })).trashId,
    ];
    const viewer = context("viewer");
    expect(await names(viewer)).toEqual([]);
    for (const id of ids) {
      await expect(restoreFromTrashOp.run(viewer, { id })).rejects.toMatchObject({ code: "not_found" });
      await expect(deleteFromTrashOp.run(viewer, { id })).rejects.toMatchObject({ code: "not_found" });
    }
    // An Editor deletes Flows and Help Desks, never an Assistant.
    expect(await names(context("editor"))).toEqual(expect.arrayContaining(["Secret desk", "Secret flow"]));
    expect(await names(context("editor"))).not.toContain("Secret assistant");
    // Limited to other Assistants: this one and its Flow stay hidden.
    const limited = await names(context("editor", {}, {}, "selected"));
    expect(limited).toContain("Secret desk");
    expect(limited).not.toContain("Secret flow");
  });

  it("reads a Role on a trashed Assistant from what the Trash kept", async () => {
    const admin = context("admin");
    const denied = await newAssistant("Denied one");
    const raised = await newAssistant("Raised one");
    await db.setAssistantAccess(denied.id, DEMO_MEMBER.userId, "denied");
    await db.setAssistantAccess(raised.id, DEMO_MEMBER.userId, "admin");
    await deleteAssistantOp.run(admin, { id: denied.id });
    await deleteAssistantOp.run(admin, { id: raised.id });
    expect(await names(admin)).toContain("Raised one");
    expect(await names(admin)).not.toContain("Denied one");
    expect(await names(context("viewer"))).toContain("Raised one");
  });

  it("keeps a FAQ from whoever may not edit every Assistant it answers for", async () => {
    const mine = await newAssistant("Mine");
    const theirs = await newAssistant("Theirs");
    const collection = await db.createCollection(mine.id, { name: "Shared FAQs" });
    const source = await db.createSource({ collectionId: collection.id, name: "Shared question", kind: "faq", config: {} });
    await db.setSourceAssistantLinks(source.id, [mine.id, theirs.id]);
    const sourceAssistantIds = async () => [mine.id, theirs.id];
    const limited = context("editor", { sourceAssistantIds }, { [theirs.id]: "denied" });
    await expect(deleteSourceOp.run(limited, { id: source.id })).rejects.toThrow("also answers for an assistant you cannot edit");
    expect(await db.getSource(source.id)).not.toBeNull();

    const editor = context("editor", { sourceAssistantIds });
    const { trashId } = await deleteSourceOp.run(editor, { id: source.id });
    expect(trashId).toBeTruthy();
    expect(await names(limited)).not.toContain("Shared question");
    expect(await names(editor)).toContain("Shared question");
    await restoreFromTrashOp.run(editor, { id: trashId! });
    expect((await db.listAssistantSourceIds(theirs.id))).toEqual([source.id]);
  });

  it("clears the Alert a missing FAQ raised for a Teammate when it comes back", async () => {
    const ctx = context("admin");
    const assistant = await newAssistant("Alerts");
    const collection = await db.createCollection(assistant.id, { name: "Alert FAQs" });
    const source = await db.createSource({ collectionId: collection.id, name: "Watched question", kind: "faq", config: {} });
    await db.table("teammates").insert({ organizationId: org, ownerId: DEMO_MEMBER.userId, name: "Watcher", sourceIds: [source.id] });
    const open = async () => (await db.listAlerts(org)).filter((alert) => !alert.resolvedAt && alert.sourceKey?.includes(source.id)).length;
    const { trashId } = await deleteSourceOp.run(ctx, { id: source.id });
    expect(await open()).toBe(1);
    await restoreFromTrashOp.run(ctx, { id: trashId! });
    expect(await open()).toBe(0);
  });

  it("deletes for good once, and refuses in words when the Trash cannot take a thing", async () => {
    const ctx = context("admin");
    const desk = await db.createHelpDesk(org, { name: "Gone desk" });
    const { trashId } = await deleteHelpDeskOp.run(ctx, { id: desk.id });
    await deleteFromTrashOp.run(ctx, { id: trashId });
    expect(await names(ctx)).not.toContain("Gone desk");
    await expect(deleteFromTrashOp.run(ctx, { id: trashId })).rejects.toMatchObject({ code: "not_found" });

    const held = await newAssistant("Held");
    const conversation = await db.createConversation({ assistantId: held.id, subjectType: "visitor", subjectId: "v" });
    await db.setConversationLegalHold(conversation.id, true);
    await expect(deleteAssistantOp.run(ctx, { id: held.id })).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("legal hold") });
    expect(await db.getAssistant(held.id)).not.toBeNull();
  });

  it("brings a file Source back with its links and asks for its index again", async () => {
    const wakeReindex = vi.fn();
    const ctx = context("admin", { wakeReindex });
    const assistant = await newAssistant("Reader");
    const collection = await db.createCollection(assistant.id, { name: "Files" });
    const source = await db.createSource({ collectionId: collection.id, name: "handbook.pdf", kind: "file", config: {} });
    await db.setSourceAssistantLinks(source.id, [assistant.id]);
    const { trashId } = await deleteSourceOp.run(ctx, { id: source.id });
    expect(await db.getSource(source.id)).toBeNull();
    expect(wakeReindex).not.toHaveBeenCalled();
    await restoreFromTrashOp.run(ctx, { id: trashId! });
    expect(await db.listAssistantSourceIds(assistant.id)).toContain(source.id);
    expect(wakeReindex).toHaveBeenCalledOnce();
  });

  it("brings a Teammate back for whoever may edit it, and nobody else", async () => {
    const admin = context("admin");
    const teammate = await createTeammateOp.run(admin, { name: "Private helper", visibility: "private" });
    const { trashId } = await deleteTeammateOp.run(admin, { id: teammate.id });
    const other = { ...context("editor"), userId: "someone-else" };
    expect(await names(other)).not.toContain("Private helper");
    await expect(restoreFromTrashOp.run(other, { id: trashId })).rejects.toMatchObject({ code: "not_found" });
    expect(await names(admin)).toContain("Private helper");
    await restoreFromTrashOp.run(admin, { id: trashId });
    expect((await listTeammatesOp.run(admin, {})).map((row) => row.id)).toContain(teammate.id);
  });
});
