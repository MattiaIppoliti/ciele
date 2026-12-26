import { describe, expect, it } from "vitest";
import { draftFromFlow, applyTriggerChange, flowDraftStatus, flowSavePayload, type FlowDraft } from "./flow-editor";
import { draftActionSteps, duplicateActionStep, insertDraftAction, moveActionStep, newBranchPath, nextStepId, patchDraftActionSettings, patchDraftCustomMessage, removeActionStep, removeBranchPath, replaceDraftActions, setStepPath } from "./flow-action-editor";
import { projectFlowCanvas, dropIndexAt, dropPathAt, layoutFlowCanvas, paletteForDraft } from "./flow-canvas";
import { parseStoredDraft, serializeDraft } from "./flow-draft-storage";
import { createDraftHistory, recordDraft, undoDraft, redoDraft } from "./flow-draft-history";

const original = (): FlowDraft => ({ ...draftFromFlow(null), name: "Two buttons", trigger: "message" as const,
  actions: ["show_button" as const], settings: { show_button: { type: "external_link" as const, label: "Admissions", url: "https://example.com/admissions" } } });

describe("independent copies of flow actions", () => {
  it("inserts an identical occurrence with a stable new ID after the original", () => {
    const before = original();
    const copied = duplicateActionStep(before, "action:show_button", "copy-button");
    const [first, second] = draftActionSteps(copied);
    expect(copied.actions).toEqual(["show_button", "show_button"]);
    expect(first?.id).toBe("action:show_button");
    expect(second).toEqual({ ...first, id: "copy-button", copiedFromId: "action:show_button" });
    expect(first?.settings).not.toBe(second?.settings);
    expect(second?.settings.show_button).not.toBe(first?.settings.show_button);
    expect(before.settings).not.toHaveProperty("steps");
  });

  it("changes only the selected copy, including the independent message body", () => {
    const copied = duplicateActionStep(original(), "action:show_button", "copy-button");
    const edited = patchDraftActionSettings(copied, "show_button", { label: "Financial aid", url: "https://example.com/aid" }, "copy-button");
    expect(draftActionSteps(edited).map(step => step.settings.show_button?.label)).toEqual(["Admissions", "Financial aid"]);
    const messages = { ...original(), actions: ["custom_message" as const], customMessage: "Welcome!" };
    const copiedMessage = duplicateActionStep(messages, "action:custom_message", "copy-message");
    const editedMessage = patchDraftCustomMessage(copiedMessage, "Goodbye!", "copy-message");
    expect(draftActionSteps(editedMessage).map(step => step.customMessage)).toEqual(["Welcome!", "Goodbye!"]);
  });

  it("deep copies nested configuration and keeps provenance when copying an unsaved copy", () => {
    const before = { ...original(), actions: ["api_request" as const], settings: { api_request: { url: "https://example.com/api", headers: [{ id: "scope", name: "X-Scope", value: "read" }] } } };
    const copied = duplicateActionStep(before, "action:api_request", "api-copy");
    const copiedTwice = duplicateActionStep(copied, "api-copy", "api-copy-2");
    const steps = draftActionSteps(copiedTwice);
    expect(steps[2]?.copiedFromId).toBe("action:api_request");
    steps[2]!.settings.api_request!.headers![0]!.value = "write";
    expect(steps[0]?.settings.api_request?.headers?.[0]?.value).toBe("read");
    expect(steps[1]?.settings.api_request?.headers?.[0]?.value).toBe("read");
  });

  it("reorders and removes one occurrence without losing a same-type neighbour", () => {
    let copied = duplicateActionStep(original(), "action:show_button", "copy-button");
    copied = patchDraftActionSettings(copied, "show_button", { label: "Copy" }, "copy-button");
    const moved = moveActionStep(copied, "copy-button", 0);
    expect(draftActionSteps(moved).map(step => step.id)).toEqual(["copy-button", "action:show_button"]);
    expect(moved.settings.show_button?.label).toBe("Copy");
    const removed = removeActionStep(moved, "copy-button");
    expect(draftActionSteps(removed).map(step => step.id)).toEqual(["action:show_button"]);
    expect(removed.settings.show_button?.label).toBe("Admissions");
  });

  it("saves and restores copied configurations, with a single undo/redo step", () => {
    const before = original();
    const copied = duplicateActionStep(before, "action:show_button", "copy-button");
    const history = recordDraft(createDraftHistory(before), copied);
    expect(undoDraft(history).present).toEqual(before);
    expect(redoDraft(undoDraft(history)).present).toEqual(copied);
    expect(flowSavePayload(copied, null).actionSettings.steps).toEqual(draftActionSteps(copied));
    const raw = serializeDraft(copied, before, new Date("2026-10-08T09:00:00Z"));
    expect(parseStoredDraft(raw, before)?.draft).toEqual(copied);
    expect(flowDraftStatus(copied, { isDefaultFlow: false, isEdit: true }).canSave).toBe(true);
    const invalidCopy = patchDraftActionSettings(copied, "show_button", { url: "" }, "copy-button");
    expect(flowDraftStatus(invalidCopy, { isDefaultFlow: false, isEdit: true }).canSave).toBe(false);
  });

  it("draws distinct nodes and excludes only the dragged occurrence", () => {
    const copied = duplicateActionStep(original(), "action:show_button", "copy-button");
    const projection = projectFlowCanvas(copied, { isDefaultFlow: false });
    const actions = projection.nodes.filter(node => node.kind === "action");
    expect(actions.map(node => node.id)).toEqual(["action:show_button", "copy-button"]);
    expect(actions.map(node => node.actionIndex)).toEqual([0, 1]);
    expect(projection.edges.at(-1)).toMatchObject({ source: "action:show_button", target: "copy-button" });
    expect(dropIndexAt(projection.nodes, layoutFlowCanvas(projection.nodes, {}), 10000, null, "horizontal", "copy-button")).toBe(1);
  });

  it("preserves copies through catalogue edits and removes incompatible steps on a trigger switch", () => {
    const copied = duplicateActionStep(original(), "action:show_button", "copy-button");
    const added = replaceDraftActions(copied, ["basic_reply", "show_button", "show_button"]);
    expect(draftActionSteps(added).slice(1).map(step => step.id)).toEqual(["action:show_button", "copy-button"]);
    const proactive = applyTriggerChange(added, "page_load");
    expect(proactive.actions).toEqual([]);
    expect(proactive.settings.steps).toEqual([]);
  });

  it("rejects stored copies with duplicate identities or mismatched action order", () => {
    const before = original();
    const copied = duplicateActionStep(before, "action:show_button", "copy-button");
    const steps = draftActionSteps(copied);
    const duplicateId = { ...copied, settings: { ...copied.settings, steps: [steps[0]!, { ...steps[1]!, id: steps[0]!.id }] } };
    expect(parseStoredDraft(serializeDraft(duplicateId, before, new Date()), before)).toBeNull();
    const mismatch = { ...copied, actions: ["show_button" as const] };
    expect(parseStoredDraft(serializeDraft(mismatch, before, new Date()), before)).toBeNull();
  });
});

describe("a Wait", () => {
  it("starts with a time that can be saved, and may be copied up to three times", () => {
    const status = (draft: FlowDraft) => flowDraftStatus(draft, { isDefaultFlow: false, isEdit: false });
    let draft = insertDraftAction({ ...draftFromFlow(null), name: "New", trigger: "message", actions: ["custom_message"], customMessage: "Hi" }, "wait");
    const [, wait] = draftActionSteps(draft);
    expect(wait?.settings.wait).toEqual({ amount: 10, unit: "minutes" });
    expect(status(draft).canSave).toBe(true);
    for (const copy of ["w1", "w2"]) draft = duplicateActionStep(draft, wait!.id, copy);
    expect(status(draft).canSave).toBe(true);
    expect(status(duplicateActionStep(draft, wait!.id, "w3"))).toMatchObject({ canSave: false, disabledHint: "Use at most 3 waits in a flow." });
    expect(status(patchDraftActionSettings(draft, "wait", { amount: 0, unit: "days" }, wait!.id)).disabledHint).toBe("A wait must be between 1 minute and 7 days.");
  });
});

describe("the Paths of a Branch", () => {
  const staff = { branchId: "action:branch", pathId: "path-1" };
  const other = { branchId: "action:branch", pathId: "else" };
  const ids = (draft: FlowDraft) => draftActionSteps(draft).map((step) => step.id);
  /** message, branch [path-1: message, iframe] [else: iframe], button */
  function branched(): FlowDraft {
    let draft: FlowDraft = { ...draftFromFlow(null), name: "Paths", trigger: "message", actions: ["custom_message"], customMessage: "Hello" };
    draft = insertDraftAction(draft, "branch");
    draft = patchDraftActionSettings(draft, "branch", { paths: [
      { id: "path-1", label: "Staff", rules: [{ id: "r", kind: "value", variable: "user.email", operator: "has_value" }] },
    ] });
    draft = insertDraftAction(draft, "show_button");
    draft = insertDraftAction(draft, "custom_message", undefined, staff);
    draft = insertDraftAction(draft, "iframe", undefined, other);
    return insertDraftAction(draft, "iframe", undefined, staff);
  }
  const complete = (draft: FlowDraft) =>
    draftActionSteps(draft).reduce((next, step) =>
      step.action === "custom_message" ? patchDraftCustomMessage(next, "Hi", step.id)
        : step.action === "iframe" ? patchDraftActionSettings(next, "iframe", { url: "https://example.com" }, step.id)
          : step.action === "show_button" ? patchDraftActionSettings(next, "show_button", { url: "https://example.com" }, step.id) : next, draft);

  it("adds steps to a Path with their own settings, and keeps the list grouped", () => {
    const draft = branched();
    expect(ids(draft)).toEqual(["action:custom_message", "action:branch", "action:custom_message:1", "action:iframe:1", "action:iframe", "action:show_button"]);
    expect(draftActionSteps(draft)[2]).toMatchObject({ path: staff, customMessage: "" });
    expect(insertDraftAction(draft, "branch", undefined, staff)).toBe(draft);
    expect(insertDraftAction(draft, "iframe", undefined, staff)).toBe(draft);
    expect(nextStepId(draft, "iframe")).toBe("action:iframe:2");
    expect(nextStepId(draft, "improvement")).toBe("action:improvement");
  });

  it("starts a Branch with one Path that needs setup", () => {
    const draft = insertDraftAction({ ...draftFromFlow(null), name: "New", trigger: "message" }, "branch");
    expect(draftActionSteps(draft)[0]?.settings.branch?.paths).toMatchObject([{ id: "path-1", label: "Path 1" }]);
    expect(flowDraftStatus(draft, { isDefaultFlow: false, isEdit: false })).toMatchObject({ canSave: false, disabledHint: "Complete every rule in Path 1." });
  });

  it("moves a step among the steps of its Path, and a Branch with its steps", () => {
    const draft = branched();
    expect(ids(moveActionStep(draft, "action:iframe:1", 0)).slice(2, 5)).toEqual(["action:iframe:1", "action:custom_message:1", "action:iframe"]);
    expect(ids(moveActionStep(draft, "action:branch", 2))).toEqual(["action:custom_message", "action:show_button", "action:branch", "action:custom_message:1", "action:iframe:1", "action:iframe"]);
    expect(ids(moveActionStep(draft, "action:show_button", 0))[0]).toBe("action:show_button");
  });

  it("puts a step in a Path and back behind the Branch", () => {
    const inside = setStepPath(branched(), "action:show_button", other);
    expect(ids(inside).at(-1)).toBe("action:show_button");
    expect(draftActionSteps(inside).at(-1)?.path).toEqual(other);
    const shared = setStepPath(inside, "action:iframe:1");
    expect(ids(shared).at(-1)).toBe("action:iframe:1");
    expect(draftActionSteps(shared).at(-1)).not.toHaveProperty("path");
  });

  it("copies a Branch with its steps, and removes them with it or with their Path", () => {
    const draft = branched();
    const copied = duplicateActionStep(draft, "action:branch", "copy");
    expect(ids(copied).slice(5)).toEqual(["copy", "copy:1", "copy:2", "copy:3", "action:show_button"]);
    expect(draftActionSteps(copied)[6]).toMatchObject({ path: { branchId: "copy", pathId: "path-1" }, copiedFromId: "action:custom_message:1" });
    expect(ids(removeActionStep(copied, "action:branch"))).toEqual(["action:custom_message", "copy", "copy:1", "copy:2", "copy:3", "action:show_button"]);
    const removed = removeBranchPath(draft, "action:branch", "path-1");
    expect(ids(removed)).toEqual(["action:custom_message", "action:branch", "action:iframe", "action:show_button"]);
    expect(draftActionSteps(removed)[1]?.settings.branch?.paths).toEqual([]);
  });

  it("does not copy a Branch that would pass 20 steps", () => {
    let draft = branched();
    for (let n = 0; n < 11; n += 1) draft = duplicateActionStep(draft, "action:show_button", `b${n}`);
    expect(draft.actions).toHaveLength(17);
    expect(duplicateActionStep(draft, "action:branch", "copy")).toBe(draft);
  });

  it("saves and restores the Paths, and drops a stored draft with a broken one", () => {
    const draft = complete(branched());
    expect(flowDraftStatus(draft, { isDefaultFlow: false, isEdit: false })).toMatchObject({ canSave: true, disabledHint: null });
    const raw = serializeDraft(draft, draftFromFlow(null), new Date())!;
    expect(parseStoredDraft(raw, draftFromFlow(null))?.draft).toEqual(draft);
    expect(parseStoredDraft(raw.replace('"pathId":"else"', '"pathId":7'), draftFromFlow(null))).toBeNull();
    expect(applyTriggerChange(draft, "http_request").actions).toEqual(["branch"]);
  });

  it("draws one lane per Path, joined again at the next shared step", () => {
    const { nodes, edges } = projectFlowCanvas(branched(), { isDefaultFlow: false });
    expect(nodes.map(({ id, index, lane }) => [id, index, lane ?? 0])).toEqual([
      ["trigger", 0, 0], ["conditions", 1, 0], ["action:custom_message", 2, 0], ["action:branch", 3, 0],
      ["action:branch/path/path-1", 4, -0.5], ["action:custom_message:1", 5, -0.5], ["action:iframe:1", 6, -0.5],
      ["action:branch/path/else", 4, 0.5], ["action:iframe", 5, 0.5],
      ["action:show_button", 7, 0],
    ]);
    expect(edges.filter((edge) => edge.target === "action:show_button").map((edge) => edge.source)).toEqual(["action:iframe:1", "action:iframe"]);
    expect(edges.filter((edge) => edge.source === "action:branch")).toHaveLength(2);
  });

  it.each(["horizontal", "vertical"] as const)("finds the Path and the place a step is dropped on (%s)", (direction) => {
    const { nodes } = projectFlowCanvas(branched(), { isDefaultFlow: false });
    const positions = layoutFlowCanvas(nodes, {}, direction);
    const centre = (id: string) => ({ x: positions[id]!.x + 124, y: positions[id]!.y + 38 });
    expect(dropPathAt(nodes, positions, centre("action:custom_message:1"), direction)).toEqual(staff);
    expect(dropPathAt(nodes, positions, centre("action:iframe"), direction)).toEqual(other);
    expect(dropPathAt(nodes, positions, centre("action:show_button"), direction)).toBeUndefined();
    expect(dropPathAt(nodes, positions, centre("action:custom_message"), direction)).toBeUndefined();
    const at = centre("action:iframe:1");
    expect(dropIndexAt(nodes, positions, (direction === "vertical" ? at.y : at.x) + 1, null, direction, undefined, staff)).toBe(2);
  });

  it("has no Otherwise when the Visitor chooses", () => {
    let draft = removeActionStep(complete(branched()), "action:iframe");
    const { paths } = draft.settings.steps!.find((step) => step.action === "branch")!.settings.branch!;
    draft = patchDraftActionSettings(draft, "branch", { mode: "choice", question: "Who are you?", paths: [...paths, newBranchPath(paths)] });
    expect(flowDraftStatus(draft, { isDefaultFlow: false, isEdit: false })).toMatchObject({ canSave: true });
    const { nodes } = projectFlowCanvas(draft, { isDefaultFlow: false });
    expect(nodes.filter((node) => node.kind === "path").map((node) => node.title)).toEqual(["Staff", "Path 2"]);
    expect(nodes.find((node) => node.kind === "path")?.subtitle).toBe("When the Visitor picks it");
    const raw = serializeDraft(draft, draftFromFlow(null), new Date())!;
    expect(parseStoredDraft(raw, draftFromFlow(null))?.draft).toEqual(draft);
  });

  it("offers in a Path what it does not hold yet, and never a Branch", () => {
    const draft = branched();
    const inPath = paletteForDraft(draft, { isDefaultFlow: false }, other).actions;
    expect(inPath).toContain("custom_message");
    expect(inPath).not.toContain("iframe");
    expect(inPath).not.toContain("branch");
    expect(paletteForDraft(draft, { isDefaultFlow: false }).actions).not.toContain("custom_message");
  });
});
