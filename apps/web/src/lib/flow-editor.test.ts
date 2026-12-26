import { describe, expect, it } from "vitest";
import type { FlowCondition } from "@agent-hub/core";
import { DEFAULT_DWELL_SECONDS } from "@agent-hub/core";

import {
  actionConfigured,
  apiRequestIssue,
  applyTriggerChange,
  draftFromFlow,
  flowDraftStatus,
  flowSavePayload,
  initialDwell,
  triggerChangePlan,
  triggerHasConditions,
  type FlowDraft,
} from "./flow-editor";

/**
 * The Flow Builder's editing engine, tested through its own interface: what a
 * draft may save, what a trigger change discards, and what payload a save
 * sends. The FlowBuilder component is a rendering adapter over this module.
 */

function draft(overrides: Partial<FlowDraft> = {}): FlowDraft {
  return {
    name: "Opening hours",
    trigger: "message",
    dwell: { minutes: 0, seconds: DEFAULT_DWELL_SECONDS },
    httpMethods: ["POST"],
    conditionLogic: "any",
    conditions: [],
    actions: ["search_knowledge"],
    settings: {},
    customMessage: "",
    ...overrides,
  };
}

const urlCondition = (url = "https://example.com/pricing"): FlowCondition => ({
  id: "c-url",
  kind: "url",
  operator: "contains",
  value: url,
});

describe("initialDwell", () => {
  it("defaults when the flow stores no dwell (or an all-zero one)", () => {
    expect(initialDwell(undefined)).toEqual({
      minutes: Math.floor(DEFAULT_DWELL_SECONDS / 60),
      seconds: DEFAULT_DWELL_SECONDS % 60,
    });
    expect(initialDwell({ timeOnPage: { minutes: 0, seconds: 0 } })).toEqual(
      initialDwell(undefined)
    );
  });

  it("normalizes a stored dwell into minutes + seconds", () => {
    expect(initialDwell({ timeOnPage: { minutes: 1, seconds: 90 } })).toEqual({
      minutes: 2,
      seconds: 30,
    });
  });
});

describe("flowDraftStatus", () => {
  it("accepts a complete reactive draft", () => {
    const status = flowDraftStatus(draft(), { isDefaultFlow: false, isEdit: false });
    expect(status.canSave).toBe(true);
    expect(status.disabledHint).toBeNull();
    expect(status.proactive).toBe(false);
  });

  it("refuses a zero dwell on time_on_page; it would shadow page_load", () => {
    const status = flowDraftStatus(
      draft({
        trigger: "time_on_page",
        actions: ["notification"],
        settings: { notification: { content: "Hi there" } },
        dwell: { minutes: 0, seconds: 0 },
      }),
      { isDefaultFlow: false, isEdit: false }
    );
    expect(status.dwellOk).toBe(false);
    expect(status.canSave).toBe(false);
    expect(status.disabledHint).toContain("stay on the page");
  });

  it("refuses an action the trigger cannot run, naming the offenders", () => {
    const status = flowDraftStatus(
      draft({ trigger: "chat_open", actions: ["custom_message"], customMessage: "hello" }),
      { isDefaultFlow: false, isEdit: false }
    );
    expect(status.actionsMatchTrigger).toBe(false);
    expect(status.canSave).toBe(false);
    expect(status.disabledHint).toContain("cannot run");
  });

  it("requires every added action to be configured", () => {
    const status = flowDraftStatus(
      draft({ actions: ["search_knowledge", "iframe"], settings: {} }),
      { isDefaultFlow: false, isEdit: false }
    );
    expect(status.configuredActions).toBe(false);
    expect(status.disabledHint).toBe(
      "Complete the required settings for every response action"
    );
  });

  it("refuses an incomplete objective condition before the runtime sees it", () => {
    const status = flowDraftStatus(
      draft({ conditions: [urlCondition("")] }),
      { isDefaultFlow: false, isEdit: false }
    );
    expect(status.conditionsOk).toBe(false);
    expect(status.disabledHint).toBe("Complete every condition you added");
  });

  it("gates on the name last, wording the hint by edit mode", () => {
    const create = flowDraftStatus(draft({ name: "  " }), {
      isDefaultFlow: false,
      isEdit: false,
    });
    expect(create.disabledHint).toBe("Name the flow to enable Create flow");
    const edit = flowDraftStatus(draft({ name: "  " }), {
      isDefaultFlow: false,
      isEdit: true,
    });
    expect(edit.disabledHint).toBe("Name the flow to enable Save changes");
  });

  it("needs no trigger on the Default behavior flow", () => {
    const status = flowDraftStatus(draft({ trigger: null }), {
      isDefaultFlow: true,
      isEdit: true,
    });
    expect(status.triggerOk).toBe(true);
    expect(status.canSave).toBe(true);
  });
});

describe("actionConfigured", () => {
  it("judges show_button by its selected type's required field", () => {
    expect(actionConfigured("show_button", {}, "")).toBe(false);
    expect(
      actionConfigured(
        "show_button",
        { show_button: { type: "help_desk", helpDeskId: "hd1" } },
        ""
      )
    ).toBe(true);
    expect(
      actionConfigured(
        "show_button",
        { show_button: { type: "send_text", text: " " } },
        ""
      )
    ).toBe(false);
  });

  it("requires at least one manual follow-up question in manual mode", () => {
    expect(
      actionConfigured(
        "follow_up_questions",
        { follow_up_questions: { mode: "manual", questions: [" ", ""] } },
        ""
      )
    ).toBe(false);
    expect(
      actionConfigured(
        "follow_up_questions",
        { follow_up_questions: { mode: "ai_generated" } },
        ""
      )
    ).toBe(true);
  });
});

describe("triggerChangePlan / applyTriggerChange", () => {
  it("asks the actions, not the previous trigger: a nulled trigger still plans a discard", () => {
    const d = draft({ trigger: null, actions: ["custom_message"], customMessage: "hi" });
    const plan = triggerChangePlan(d, "chat_open");
    expect(plan.needsConfirmation).toBe(true);
    expect(plan.discarded).toEqual(["custom_message"]);
  });

  it("crossing into proactive clears conditions, the custom message, and orphaned settings", () => {
    const d = draft({
      actions: ["custom_message"],
      customMessage: "verbatim",
      conditions: [urlCondition()],
      settings: { notification: { content: "stale" } },
    });
    const applied = applyTriggerChange(d, "page_load");
    expect(applied.trigger).toBe("page_load");
    expect(applied.actions).toEqual([]);
    expect(applied.conditions).toEqual([]);
    expect(applied.customMessage).toBe("");
    expect(applied.settings.notification).toBeUndefined();
  });

  it("a compatible change needs no confirmation and keeps everything", () => {
    const d = draft({ actions: ["search_knowledge"], conditions: [urlCondition()] });
    expect(triggerChangePlan(d, "message").needsConfirmation).toBe(false);
    const applied = applyTriggerChange(d, "message");
    expect(applied.actions).toEqual(["search_knowledge"]);
    expect(applied.conditions).toHaveLength(1);
  });

  it("crossing into On HTTP request clears the conditions, and the save sends none", () => {
    // An inbound Flow is named by its URL (#843): nothing routes to it, so the
    // runtime never evaluates a condition on it. The plan says so, the switch
    // clears them, and the payload carries none, one rule in three places.
    const d = draft({
      actions: ["custom_message", "api_request"],
      customMessage: "verbatim",
      conditions: [urlCondition()],
      settings: { api_request: { url: "https://example.com/hook" } },
    });
    const plan = triggerChangePlan(d, "http_request");
    expect(plan.clearsConditions).toBe(true);
    expect(plan.needsConfirmation).toBe(true);
    const applied = applyTriggerChange(d, "http_request");
    expect(applied.trigger).toBe("http_request");
    expect(applied.actions).toEqual(["api_request"]);
    expect(applied.conditions).toEqual([]);
    expect(applied.customMessage).toBe("");
    const payload = flowSavePayload(applied, null);
    expect(payload.conditions).toEqual([]);
    expect(payload.triggerSettings).toEqual({ httpRequest: { methods: ["POST"] } });
  });

  it("refuses to save conditions on an inbound draft even when the draft still holds some", () => {
    // A draft restored from storage, or patched by the agent, can carry
    // conditions the switch never saw; the save is the last gate.
    const payload = flowSavePayload(
      draft({ trigger: "http_request", actions: ["respond"], conditions: [urlCondition()] }),
      null
    );
    expect(payload.conditions).toEqual([]);
  });
});

describe("triggerHasConditions", () => {
  it("is true for a message trigger and for no trigger yet, false for proactive and inbound", () => {
    expect(triggerHasConditions("message")).toBe(true);
    expect(triggerHasConditions(null)).toBe(true);
    expect(triggerHasConditions("page_load")).toBe(false);
    expect(triggerHasConditions("time_on_page")).toBe(false);
    expect(triggerHasConditions("chat_open")).toBe(false);
    expect(triggerHasConditions("http_request")).toBe(false);
    expect(triggerHasConditions("internal_event")).toBe(false);
  });
});

describe("a Flow that starts from an event", () => {
  const options = { isDefaultFlow: false, isEdit: false };
  const eventDraft = (over: Partial<FlowDraft> = {}) =>
    draft({ trigger: "internal_event", conditions: [], actions: ["improvement"], customMessage: "", ...over });

  it("cannot be saved before its event is chosen, or when it would start itself", () => {
    expect(flowDraftStatus(eventDraft(), options)).toMatchObject({
      triggerOk: false, canSave: false, disabledHint: "Choose the event that starts this flow",
    });
    const loop = flowDraftStatus(eventDraft({ internalEvent: { type: "improvement.created" } }), options);
    expect(loop).toMatchObject({ canSave: false, disabledHint: expect.stringMatching(/start itself/) });
    expect(flowDraftStatus(eventDraft({ internalEvent: { type: "feedback.negative" } }), options).canSave).toBe(true);
  });

  it("stores its event, and only while the trigger is that one", () => {
    const internalEvent = { type: "conversation.rated", maxScore: 3 } as const;
    expect(flowSavePayload(eventDraft({ internalEvent }), null).triggerSettings).toEqual({ internalEvent });
    expect(flowSavePayload(draft({ internalEvent }), null).triggerSettings).toEqual({});
  });

  it("drops the message and the conditions when the trigger changes to it", () => {
    const before = draft({ actions: ["custom_message", "improvement"], customMessage: "Hi", conditions: [urlCondition("x")] });
    expect(triggerChangePlan(before, "internal_event")).toMatchObject({
      needsConfirmation: true, discarded: ["custom_message"], clearsConditions: true,
    });
    expect(applyTriggerChange(before, "internal_event")).toMatchObject({ actions: ["improvement"], customMessage: "", conditions: [] });
  });
});

describe("flowSavePayload", () => {
  it("stores the dwell only for time_on_page, never a stale one", () => {
    const proactive = flowSavePayload(
      draft({
        trigger: "time_on_page",
        actions: ["notification"],
        settings: { notification: { content: "Hi" } },
        dwell: { minutes: 1, seconds: 30 },
      }),
      null
    );
    expect(proactive.triggerSettings).toEqual({
      timeOnPage: { minutes: 1, seconds: 30 },
    });
    const reactive = flowSavePayload(draft({ dwell: { minutes: 1, seconds: 30 } }), null);
    expect(reactive.triggerSettings).toEqual({});
  });

  it("regenerates the description from semantic conditions (classifier catalog sync)", () => {
    const payload = flowSavePayload(
      draft({
        conditions: [
          {
            id: "c-ctx",
            kind: "conversation_context",
            description: "  the visitor asks about pricing  ",
            examples: [],
          },
          // Objective conditions are gated, not prompted, they contribute nothing.
          urlCondition("pricing"),
        ],
      }),
      { description: "old description" }
    );
    expect(payload.description).toBe("the visitor asks about pricing");
  });

  it("keeps the existing description when no conditions describe the flow", () => {
    const payload = flowSavePayload(draft(), { description: "hand-written" });
    expect(payload.description).toBe("hand-written");
    expect(payload.trigger).toBe("message");
  });
});

describe("apiRequestIssue", () => {
  const url = (value: string) => apiRequestIssue({ url: value })?.field ?? null;
  const body = (value: string, extra = {}) =>
    apiRequestIssue({ url: "https://api.example.com/orders", bodyTemplate: value, ...extra })?.field ?? null;

  it("accepts an http(s) endpoint, template variables set aside", () => {
    expect(url("https://api.example.com/orders")).toBeNull();
    expect(url("http://api.example.com/orders?id=1")).toBeNull();
    expect(url("  https://api.example.com/users/{{user.id}}/orders?q={{workflow.message}}  ")).toBeNull();
  });

  it("refuses an endpoint that is not an http(s) URL", () => {
    for (const value of ["not a url", "api.example.com/orders", "ftp://api.example.com/x", "javascript:alert(1)", "{{base}}/orders", "/orders"]) {
      expect(url(value)).toBe("url");
    }
  });

  it("refuses an endpoint the runtime refuses on every run", () => {
    // The origin lock: a variable in the host, or run on from it.
    for (const value of ["https://{{workflow.message}}/x", "https://api.example.com{{workflow.message}}", "https://{{tenant}}.example.com/x"]) {
      expect(apiRequestIssue({ url: value })?.message).toContain("host name");
    }
    // The egress guard refuses credentials in a URL.
    for (const value of ["https://admin:secret@api.example.com/x", "https://{{user.name}}@api.example.com/x"]) {
      expect(apiRequestIssue({ url: value })?.message).toContain("username or a password");
    }
  });

  it("leaves an empty endpoint to the presence rule", () => {
    expect(apiRequestIssue(undefined)).toBeNull();
    expect(apiRequestIssue({})).toBeNull();
    expect(url("   ")).toBeNull();
    expect(actionConfigured("api_request", { api_request: { url: " " } }, "")).toBe(false);
  });

  it("accepts a JSON body with variables inside a string or as a bare value", () => {
    expect(body("")).toBeNull();
    expect(body('{"message": "{{workflow.message}}"}')).toBeNull();
    expect(body('{\n  "total": {{order.total}},\n  "who": "{{user.name}} <{{user.email}}>"\n}')).toBeNull();
    expect(body('{"a": {{x}}{{y}}, "{{key}}": [1, "two", null]}')).toBeNull();
    expect(body('"just a string"')).toBeNull();
  });

  it("refuses a body that is not JSON", () => {
    for (const value of ["message={{workflow.message}}", '{"message": "unterminated}', "{'single': 'quotes'}", '{"a": 1,}']) {
      expect(body(value)).toBe("body");
    }
  });

  it("refuses a variable that always holds text as a bare JSON value", () => {
    expect(body('{"message": {{workflow.message}}}')).toBe("body");
    expect(body('{"who": "{{user.name}}", "city": {{conversation.metadata.city}}}')).toBe("body");
    // A user id can be a number, and so can a value an earlier step extracted.
    expect(body('{"id": {{user.id}}, "total": {{orderTotal}}}')).toBeNull();
    // Not a name the runtime resolves, so it is sent as written.
    expect(body('{"total": {{order total}}}')).toBe("body");
  });

  it("leaves a body alone when the step sets a Content-Type that is not JSON", () => {
    const form = "grant_type=client_credentials&who={{user.email}}";
    const header = (name: string, value: string) => ({ headers: [{ name, value }] });
    expect(body(form)).toBe("body");
    expect(body(form, header("Content-Type", "application/x-www-form-urlencoded"))).toBeNull();
    expect(body("<order/>", header("content-type", "text/xml; charset=utf-8"))).toBeNull();
    expect(body(form, header("Content-Type", "application/json"))).toBe("body");
    expect(body(form, header("Content-Type", "application/vnd.api+JSON"))).toBe("body");
    expect(body(form, header("Content-Type", " "))).toBe("body");
    expect(body(form, header("Accept", "text/plain"))).toBe("body");
  });

  it("ignores the body a typed GET never sends, and judges it for a Swagger operation", () => {
    expect(body("not json", { method: "GET" })).toBeNull();
    expect(body("not json", { method: "POST" })).toBe("body");
    expect(
      apiRequestIssue({
        endpoint: "swagger",
        swaggerUrl: "https://api.example.com/openapi.json",
        operationId: "createRefund",
        method: "GET",
        url: "left over, not a url",
        bodyTemplate: "not json",
      })?.field
    ).toBe("body");
  });

  it("names the endpoint before the body when both are wrong", () => {
    expect(apiRequestIssue({ url: "nope", bodyTemplate: "nope" })?.field).toBe("url");
  });
});

describe("a draft with an API request step that cannot run", () => {
  const withApi = (api_request: NonNullable<FlowDraft["settings"]["api_request"]>) =>
    draft({ actions: ["api_request"], settings: { api_request } });

  it("saves when the endpoint and the body are well formed", () => {
    const status = flowDraftStatus(
      withApi({ url: "https://api.example.com/{{user.id}}", bodyTemplate: '{"m": "{{workflow.message}}"}' }),
      { isDefaultFlow: false, isEdit: false }
    );
    expect(status).toMatchObject({ canSave: true, actionIssue: null, disabledHint: null });
  });

  it("refuses save and shows the reason", () => {
    const badUrl = flowDraftStatus(withApi({ url: "not a url" }), { isDefaultFlow: false, isEdit: true });
    expect(badUrl.canSave).toBe(false);
    expect(badUrl.configuredActions).toBe(false);
    expect(badUrl.disabledHint).toBe(
      "The API request endpoint must be a URL that starts with https:// or http://"
    );

    const badBody = flowDraftStatus(
      withApi({ url: "https://api.example.com/x", bodyTemplate: "{oops" }),
      { isDefaultFlow: false, isEdit: true }
    );
    expect(badBody.canSave).toBe(false);
    expect(badBody.disabledHint).toBe("The API request body must be valid JSON");
  });

  it("keeps the general hint for a step that is only incomplete", () => {
    const status = flowDraftStatus(withApi({}), { isDefaultFlow: false, isEdit: false });
    expect(status.actionIssue).toBeNull();
    expect(status.disabledHint).toBe("Complete the required settings for every response action");
  });

  it("opens a Flow stored with such a step, and saves it once the field is corrected", () => {
    const stored = draftFromFlow({
      name: "Order status",
      trigger: "message",
      conditionLogic: "any",
      conditions: [],
      actions: ["api_request"],
      actionSettings: { api_request: { url: "not a url", bodyTemplate: "{oops" } },
      customMessage: "",
    } as never);
    // Reading the Flow judges nothing: the step arrives as it was stored.
    expect(stored.settings.api_request).toEqual({ url: "not a url", bodyTemplate: "{oops" });
    expect(flowDraftStatus(stored, { isDefaultFlow: false, isEdit: true }).canSave).toBe(false);

    const corrected = {
      ...stored,
      settings: { api_request: { url: "https://api.example.com/orders", bodyTemplate: "{}" } },
    };
    expect(flowDraftStatus(corrected, { isDefaultFlow: false, isEdit: true }).canSave).toBe(true);
  });
});
