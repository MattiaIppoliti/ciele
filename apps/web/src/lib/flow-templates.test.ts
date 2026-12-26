import { describe, expect, it } from "vitest";
import { flowInputSchema } from "@ciele/ops";
import { connectorAction, type FlowActionSettings } from "@agent-hub/core";
import { draftActionSteps } from "./flow-action-editor";
import { actionsFitTrigger } from "./flow-actions";
import { flowConditionsSavable } from "./flow-conditions";
import { actionConfigured, flowDraftStatus, flowSavePayload, type FlowDraft } from "./flow-editor";
import { seedFromInput } from "./flow-seed";
import { FLOW_TEMPLATES, flowTemplate } from "./flow-templates";

const draftOf = (id: string): FlowDraft => seedFromInput(id, flowTemplate(id)!.flow).draft;

const incomplete = (draft: FlowDraft) => [
  ...(flowConditionsSavable(draft.conditions) ? [] : ["conditions"]),
  ...draftActionSteps(draft)
    .filter((step) => !actionConfigured(step.action, step.settings, step.customMessage ?? ""))
    .map((step) => step.action),
];

/** What the builder must mark in each template, and one way to fill it in. */
const SETUP: Record<string, { missing: string[]; fill: (settings: FlowActionSettings) => FlowActionSettings }> = {
  "outside-hours": {
    missing: ["conditions", "show_button"],
    fill: (s) => ({ ...s, show_button: { ...s.show_button, helpDeskId: "desk" } }),
  },
  "collect-lead": {
    missing: ["show_button"],
    fill: (s) => ({ ...s, show_button: { ...s.show_button, helpDeskId: "desk" } }),
  },
  "order-status": { missing: [], fill: (s) => s },
  welcome: { missing: [], fill: (s) => s },
  "upset-visitor": {
    missing: ["send_email", "show_button"],
    fill: (s) => ({
      ...s,
      send_email: { to: "team@example.org" },
      show_button: { ...s.show_button, helpDeskId: "desk" },
    }),
  },
  "daily-routine": {
    missing: ["api_request", "connector"],
    fill: (s) => ({
      ...s,
      api_request: { ...s.api_request, url: "https://example.org/report" },
      connector: {
        ...s.connector,
        connectionId: "slack",
        params: { ...s.connector?.params, channel: "C1" },
      },
    }),
  },
  "case-after-approval": {
    missing: ["human_review", "connector"],
    fill: (s) => ({
      ...s,
      human_review: { ...s.human_review, assignees: ["a@example.org"], senderConnectionId: "mail" },
      connector: { ...s.connector, connectionId: "sf" },
    }),
  },
};

describe("the shipped Flow Templates", () => {
  it("have unique ids, each covered here", () => {
    expect(FLOW_TEMPLATES.map((template) => template.id)).toEqual(Object.keys(SETUP));
    expect(flowTemplate("nope")).toBeUndefined();
  });

  it.each(FLOW_TEMPLATES.map((template) => [template.id, template] as const))(
    "%s opens with exactly its blanks marked, and saves once they are filled",
    (id, template) => {
      const draft = draftOf(id);
      expect(actionsFitTrigger(draft.actions, draft.trigger)).toBe(true);
      expect(incomplete(draft)).toEqual(SETUP[id]!.missing);
      expect(flowDraftStatus(draft, { isDefaultFlow: false, isEdit: false }).canSave).toBe(
        SETUP[id]!.missing.length === 0
      );

      const filled: FlowDraft = {
        ...draft,
        settings: SETUP[id]!.fill(draft.settings),
        conditions: draft.conditions.map((condition) =>
          condition.kind === "schedule" && condition.mode === "business_hours"
            ? { ...condition, businessHoursId: "hours" }
            : condition
        ),
      };
      expect(flowDraftStatus(filled, { isDefaultFlow: false, isEdit: false })).toMatchObject({
        canSave: true,
        disabledHint: null,
      });
      const payload = flowSavePayload(filled, null);
      expect(flowInputSchema.safeParse({ name: filled.name, ...payload }).error).toBeUndefined();

      if (template.flow.trigger === "message") {
        // The classifier reads the description, so a message Flow needs one.
        expect(payload.description).not.toBe("");
        const write = draft.actions.findIndex(
          (action) =>
            action === "connector" &&
            connectorAction(draft.settings.connector?.action)?.effect === "write"
        );
        if (write !== -1) expect(draft.actions.slice(0, write)).toContain("human_review");
      }
    }
  );

  it("use no em or en dash in their text", () => {
    expect(JSON.stringify(FLOW_TEMPLATES)).not.toMatch(/[\u2013\u2014]/);
  });
});
