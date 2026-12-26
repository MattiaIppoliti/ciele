import { describe, expect, it } from "vitest";
import type { EscalationFormField } from "@/lib/escalation-desks";
import {
  editEscalationDraft,
  openEscalationDraft,
  settleEscalationDraft,
  type EscalationDrafts,
} from "./widget-escalation-draft";

const field = (id: string, over: Partial<EscalationFormField> = {}) =>
  ({ id, type: "long_text", label: id, placeholder: "", required: true, ...over }) as EscalationFormField;
const FIELDS = [field("description"), field("topic", { placeholder: "Library", usePlaceholderAsDefault: true })];

describe("the text of a support form", () => {
  it("starts from the form's own defaults", () => {
    const drafts: EscalationDrafts = new Map();
    expect(openEscalationDraft(drafts, "ticket", FIELDS).values).toEqual({ description: "", topic: "Library" });
  });

  it("is there when the Visitor comes back, under the same submission", () => {
    const drafts: EscalationDrafts = new Map();
    const { submissionId } = openEscalationDraft(drafts, "ticket", FIELDS);
    expect(editEscalationDraft(drafts, "ticket", "description", "My badge does not open the door.")).toEqual({
      description: "My badge does not open the door.",
      topic: "Library",
    });
    // Back to the channels, another form, and in again.
    openEscalationDraft(drafts, "email", FIELDS);
    const again = openEscalationDraft(drafts, "ticket", FIELDS);
    expect(again.values.description).toBe("My badge does not open the door.");
    // A request that may have arrived is repeated, never filed a second time.
    expect(again.submissionId).toBe(submissionId);
    expect(drafts.get("email")?.values.description).toBe("");
  });

  it("is gone once a submit succeeded", () => {
    const drafts: EscalationDrafts = new Map();
    const first = openEscalationDraft(drafts, "ticket", FIELDS).submissionId;
    editEscalationDraft(drafts, "ticket", "description", "Sent.");
    settleEscalationDraft(drafts, "ticket", "sent");
    const next = openEscalationDraft(drafts, "ticket", FIELDS);
    expect(next.values.description).toBe("");
    expect(next.submissionId).not.toBe(first);
  });

  it("stays after a refusal, and the next submit is a new attempt", () => {
    const drafts: EscalationDrafts = new Map();
    const first = openEscalationDraft(drafts, "ticket", FIELDS).submissionId;
    editEscalationDraft(drafts, "ticket", "description", "Refused.");
    settleEscalationDraft(drafts, "ticket", "refused");
    const again = openEscalationDraft(drafts, "ticket", FIELDS);
    expect(again.values.description).toBe("Refused.");
    expect(again.submissionId).not.toBe(first);
  });
});
