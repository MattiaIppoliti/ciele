import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEMO_ORG, getMockDb, type Db } from "@agent-hub/db";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), updateTag: vi.fn() }));
// after() is the enqueue accelerator; a no-op keeps queued jobs on the ledger
// instead of running them inside the test.
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("@/lib/authz", () => ({
  requireMember: vi.fn(),
  requireSession: vi.fn(),
}));

import { revalidatePath } from "next/cache";
import { requireMember } from "@/lib/authz";
import {
  acceptImprovementProposalAction,
  createFlowAction,
  deleteAssistantAction,
  deleteOrgSourceAction,
  dismissImprovementProposalAction,
  duplicateAssistantAction,
  updateAssistantAction,
  updateFlowAction,
} from "./actions";

/**
 * Revalidation parity for the first orgMutation tranche: the migrated
 * wrappers must purge exactly the paths the hand-written versions did.
 */
describe("assistant & flow actions (orgMutation tranche)", () => {
  const requireMemberMock = vi.mocked(requireMember);
  const revalidatePathMock = vi.mocked(revalidatePath);
  let db: Db;

  beforeEach(() => {
    db = getMockDb();
    requireMemberMock.mockReset();
    revalidatePathMock.mockReset();
    requireMemberMock.mockResolvedValue({
      db,
      organizationId: DEMO_ORG.id,
      session: { organization: DEMO_ORG, role: "owner" },
    } as never);
  });

  it("updateAssistantAction patches and revalidates list + editor layout", async () => {
    const assistant = await db.createAssistant(DEMO_ORG.id, { title: "A" });
    revalidatePathMock.mockClear();

    await updateAssistantAction(assistant.id, { nickname: "Patched" });

    expect(requireMemberMock).toHaveBeenCalledWith("assistants:edit", expect.anything());
    expect((await db.getAssistant(assistant.id))?.nickname).toBe("Patched");
    expect(revalidatePathMock.mock.calls).toEqual([
      ["/assistants", undefined],
      [`/assistants/${assistant.id}`, "layout"],
    ]);
  });

  it("createFlowAction creates and revalidates the assistant editor subtree", async () => {
    const assistant = await db.createAssistant(DEMO_ORG.id, { title: "A" });
    const before = (await db.listFlows(assistant.id)).length;
    revalidatePathMock.mockClear();

    await createFlowAction(assistant.id, {
      name: "Contract flow",
      description: "matches questions about contracts",
      actions: ["custom_message"],
    });

    expect(await db.listFlows(assistant.id)).toHaveLength(before + 1);
    // The layout, not the page: the Flows list is the nested
    // /assistants/{id}/flows route, which a page revalidation never reached.
    expect(revalidatePathMock.mock.calls).toEqual([
      [`/assistants/${assistant.id}`, "layout"],
    ]);
  });

  /**
   * The trigger/action pairing (#541) is enforced server-side, not just offered
   * by the builder: a stale client must not be able to store a flow the runtime
   * would refuse to run.
   */
  it("createFlowAction refuses an action the trigger cannot run", async () => {
    const assistant = await db.createAssistant(DEMO_ORG.id, { title: "A" });
    const before = (await db.listFlows(assistant.id)).length;

    await expect(
      createFlowAction(assistant.id, {
        name: "Sneaky nudge",
        trigger: "chat_open",
        actions: ["search_knowledge"],
      })
    ).rejects.toThrow(/cannot run on the "chat_open" trigger/);
    await expect(
      createFlowAction(assistant.id, {
        name: "Unprompted answer",
        trigger: "message",
        actions: ["notification"],
      })
    ).rejects.toThrow(/cannot run on the "message" trigger/);

    expect(await db.listFlows(assistant.id)).toHaveLength(before);
  });

  it("createFlowAction accepts a proactive flow whose action is a notification", async () => {
    const assistant = await db.createAssistant(DEMO_ORG.id, { title: "A" });

    await createFlowAction(assistant.id, {
      name: "Welcome nudge",
      trigger: "chat_open",
      actions: ["notification"],
      actionSettings: { notification: { content: "Welcome!" } },
    });

    const stored = (await db.listFlows(assistant.id)).find(
      (flow) => flow.name === "Welcome nudge"
    );
    expect(stored).toMatchObject({ trigger: "chat_open", actions: ["notification"] });
  });

  /**
   * Basic Interaction's one admin control (#565): a verbatim courtesy reply. The
   * editor writes it into `actionSettings`, so what matters is that it survives
   * the round trip, a pinned wording that silently reverts to a generated one is
   * worse than no control at all.
   */
  it("round-trips the Basic Interaction verbatim message through save/reload", async () => {
    const assistant = await db.createAssistant(DEMO_ORG.id, { title: "A" });
    const courtesy = (await db.listFlows(assistant.id)).find((flow) =>
      flow.actions.includes("basic_reply")
    );
    expect(courtesy, "the built-in Basic Interaction flow ships by default").toBeTruthy();

    await updateFlowAction(courtesy!.id, {
      actionSettings: { basic_reply: { message: "Ciao! Come posso aiutarti?" } },
    });

    const reloaded = (await db.listFlows(assistant.id)).find(
      (flow) => flow.id === courtesy!.id
    );
    expect(reloaded?.actionSettings.basic_reply?.message).toBe(
      "Ciao! Come posso aiutarti?"
    );
    // Clearing it is how an admin goes back to a generated reply.
    await updateFlowAction(courtesy!.id, {
      actionSettings: { basic_reply: { message: "" } },
    });
    expect(
      (await db.listFlows(assistant.id)).find((f) => f.id === courtesy!.id)
        ?.actionSettings.basic_reply?.message
    ).toBe("");
  });

  it("updateFlowAction validates the pair the patch would store", async () => {
    const assistant = await db.createAssistant(DEMO_ORG.id, { title: "A" });
    const flow = await db.createFlow(assistant.id, {
      name: "Nudge",
      trigger: "chat_open",
      actions: ["notification"],
      actionSettings: { notification: { content: "Hi" } },
    });

    // Patching only the actions still has to respect the *stored* trigger.
    await expect(
      updateFlowAction(flow.id, { actions: ["custom_message"] })
    ).rejects.toThrow(/cannot run on the "chat_open" trigger/);
    // Patching only the trigger has to respect the *stored* actions.
    await expect(
      updateFlowAction(flow.id, { trigger: "message" })
    ).rejects.toThrow(/cannot run on the "message" trigger/);
    // Moving both at once is how a flow legitimately changes kind.
    await updateFlowAction(flow.id, {
      trigger: "message",
      actions: ["custom_message"],
    });
    expect(
      (await db.listFlows(assistant.id)).find((f) => f.id === flow.id)
    ).toMatchObject({ trigger: "message", actions: ["custom_message"] });
  });

  /**
   * A duplicate has to *behave* like its original, so every field a proactive
   * flow fires on must be copied, not just the ones that show in the list (#548).
   */
  it("duplicateAssistantAction copies a proactive flow whole", async () => {
    const source = await db.createAssistant(DEMO_ORG.id, { title: "Original" });
    await db.createFlow(source.id, {
      name: "Dwell nudge",
      trigger: "time_on_page",
      triggerSettings: { timeOnPage: { minutes: 1, seconds: 15 } },
      actions: ["notification"],
      actionSettings: {
        notification: {
          title: "Still there?",
          content: "Ask me anything about fees.",
          deliveryRule: "visitor",
          allowReplies: false,
          buttons: [
            { id: "b1", label: "Fees", type: "external_link", url: "https://x.test/fees" },
          ],
        },
      },
    });

    const copy = await duplicateAssistantAction(source.id);

    const copied = (await db.listFlows(copy.id)).find(
      (flow) => flow.name === "Dwell nudge"
    );
    expect(copied).toMatchObject({
      trigger: "time_on_page",
      triggerSettings: { timeOnPage: { minutes: 1, seconds: 15 } },
      actions: ["notification"],
      actionSettings: {
        notification: {
          title: "Still there?",
          content: "Ask me anything about fees.",
          deliveryRule: "visitor",
          allowReplies: false,
          buttons: [
            { id: "b1", label: "Fees", type: "external_link", url: "https://x.test/fees" },
          ],
        },
      },
    });
  });

  it("deleteOrgSourceAction cascades to the source's Concepts", async () => {
    const assistant = await db.createAssistant(DEMO_ORG.id, { title: "A" });
    const collection = await db.createCollection(assistant.id, { name: "C" });
    const source = await db.createSource({
      collectionId: collection.id,
      name: "Doc",
      kind: "text",
    });
    const concept = await db.createConcept({
      collectionId: collection.id,
      sourceId: source.id,
      path: "doc.md",
      frontmatter: { type: "Document", title: "Doc" },
      body: "body",
    });

    await deleteOrgSourceAction(source.id);

    expect(await db.getConcept(concept.id)).toBeNull();
  });

  it("acceptImprovementProposalAction creates a FAQ Concept and advances the improvement", async () => {
    const assistant = await db.createAssistant(DEMO_ORG.id, { title: "A" });
    const collection = await db.createCollection(assistant.id, { name: "KB" });
    const improvement = await db.createImprovement(DEMO_ORG.id, { title: "Bad reset answer" });
    await db.createImprovementProposal({
      improvementId: improvement.id,
      organizationId: DEMO_ORG.id,
      payload: {
        draftQuestion: "How do I reset my password?",
        draftAnswer: "Open the Identity Portal and choose Forgot password.",
        rationale: "The answer omitted the portal.",
        sources: [],
        model: "test-model",
        targetAssistantId: assistant.id,
        targetCollectionId: collection.id,
      },
    });

    await acceptImprovementProposalAction(improvement.id);

    const concepts = await db.listConcepts(collection.id);
    expect(
      concepts.some(
        (c) =>
          c.frontmatter.type === "FAQ" &&
          c.frontmatter.title === "How do I reset my password?"
      )
    ).toBe(true);
    const proposal = await db.getImprovementProposal(improvement.id);
    expect(proposal?.status).toBe("accepted");
    expect(proposal?.acceptedConceptId).toBeTruthy();
    expect((await db.getImprovement(improvement.id))?.status).toBe("in_review");
  });

  it("dismissImprovementProposalAction records the reason and touches no knowledge", async () => {
    const assistant = await db.createAssistant(DEMO_ORG.id, { title: "A" });
    const collection = await db.createCollection(assistant.id, { name: "KB" });
    const improvement = await db.createImprovement(DEMO_ORG.id, { title: "x" });
    await db.createImprovementProposal({
      improvementId: improvement.id,
      organizationId: DEMO_ORG.id,
      payload: {
        draftQuestion: "q",
        draftAnswer: "a",
        rationale: "r",
        sources: [],
        model: "m",
        targetAssistantId: assistant.id,
        targetCollectionId: collection.id,
      },
    });

    await dismissImprovementProposalAction(improvement.id, "Not a real gap");

    const proposal = await db.getImprovementProposal(improvement.id);
    expect(proposal?.status).toBe("dismissed");
    expect(proposal?.dismissReason).toBe("Not a real gap");
    expect(await db.listConcepts(collection.id)).toHaveLength(0);
  });

  it("deleteAssistantAction is publish-gated and revalidates the dashboard", async () => {
    const assistant = await db.createAssistant(DEMO_ORG.id, { title: "A" });
    revalidatePathMock.mockClear();

    await deleteAssistantAction(assistant.id);

    expect(requireMemberMock).toHaveBeenCalledWith("assistants:delete", expect.anything());
    expect(await db.getAssistant(assistant.id)).toBeNull();
    // The Widget's cached Publication, the Assistants list, and the Trash it moved to.
    expect(revalidatePathMock.mock.calls).toEqual([
      [`/widget/${assistant.id}`],
      ["/assistants", undefined],
      ["/settings/trash", undefined],
    ]);
  });

  it("deleteAssistantAction leaves org-owned Collections intact (PRD #726)", async () => {
    const assistant = await db.createAssistant(DEMO_ORG.id, { title: "A" });
    const c1 = await db.createCollection(assistant.id, { name: "C1" });
    const c2 = await db.createCollection(assistant.id, { name: "C2" });

    await deleteAssistantAction(assistant.id);

    expect(await db.getAssistant(assistant.id)).toBeNull();
    // Knowledge is org-owned and possibly shared: deleting an assistant
    // drops only its links.
    expect(await db.getCollection(c1.id)).not.toBeNull();
    expect(await db.getCollection(c2.id)).not.toBeNull();
  });
});
