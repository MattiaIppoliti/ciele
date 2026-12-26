import { describe, expect, it } from "vitest";
import { actionAllowedForTrigger, isProactiveTrigger } from "./engine";
import { eventFlowVariables, eventSentence, exampleFlowEvent, FLOW_EVENT_LABELS, isFlowEvent, type FlowEvent } from "./flow-event-text";
import { FLOW_EVENT_TYPES, internalEventIssue, isFlowEventType } from "./flow-events";
import { EVENT_FLOW_ACTIONS, HTTP_FLOW_ACTIONS, createTaskSettingsIssue, flowTriggerKind } from "./http-flow";
import { OUTBOUND_WEBHOOK_EVENTS } from "./outbound-webhooks";

const now = new Date("2026-12-26T10:00:00.000Z");
const origin = "https://ciele.app/";

describe("the events a Flow can start from", () => {
  it.each(FLOW_EVENT_TYPES)("%s is in the catalogue, has a sentence with a full link, and values for each field", (type) => {
    const event = exampleFlowEvent(type, "org-1", now);
    expect(isFlowEvent(event)).toBe(true);
    expect(FLOW_EVENT_LABELS[type]).toBeTruthy();
    const variables = eventFlowVariables(event, origin);
    expect(eventSentence(event, origin)).toContain(variables["event.url"]);
    expect(variables["event.url"]).toMatch(/^https:\/\/[^/]+\/[a-z]/);
    expect(variables["event.createdAt"]).toBe(now.toISOString());
    for (const field of Object.keys(OUTBOUND_WEBHOOK_EVENTS[type])) expect(variables).toHaveProperty([`event.${field}`]);
  });

  it("reads an empty field as an empty text and makes a relative link whole", () => {
    const event = {
      ...exampleFlowEvent("knowledge.sync_failed", "org-1", now),
      data: { sourceId: null, importId: "imp 1", name: "Handbook" },
    } as FlowEvent;
    expect(eventFlowVariables(event, origin)).toMatchObject({
      "event.sourceId": "",
      "event.url": "https://ciele.app/library/imports/imp%201",
    });
  });

  it("refuses an event no Flow can start from", () => {
    expect(isFlowEventType("publication.created")).toBe(false);
    expect(isFlowEvent({ ...exampleFlowEvent("feedback.negative", "org-1", now), type: "publication.created" })).toBe(false);
  });
});

describe("what an event Flow may hold", () => {
  it("is its own kind of trigger, not a widget event", () => {
    expect(flowTriggerKind("internal_event")).toBe("event");
    expect(isProactiveTrigger("internal_event")).toBe(false);
  });

  it("runs the HTTP list without the Response", () => {
    expect(EVENT_FLOW_ACTIONS).toEqual(HTTP_FLOW_ACTIONS.filter((action) => action !== "respond"));
    for (const action of EVENT_FLOW_ACTIONS) expect(actionAllowedForTrigger(action, "internal_event"), action).toBe(true);
    for (const action of ["respond", "custom_message", "search_knowledge", "human_review", "http_webhook", "wait", "notification"] as const) {
      expect(actionAllowedForTrigger(action, "internal_event"), action).toBe(false);
    }
  });

  it("creates tasks where nobody chats, and only there", () => {
    expect(actionAllowedForTrigger("create_task", "http_request")).toBe(true);
    expect(actionAllowedForTrigger("create_task", "message")).toBe(false);
    expect(actionAllowedForTrigger("create_task", "page_load")).toBe(false);
    expect(createTaskSettingsIssue({ title: "x" })).toMatch(/project/);
    expect(createTaskSettingsIssue({ projectId: "p1", title: "  " })).toMatch(/title/);
    expect(createTaskSettingsIssue({ projectId: "p1" })).toBeNull();
  });

  it("needs an event, and cannot start itself", () => {
    expect(internalEventIssue(undefined, [])).toMatch(/Choose the event/);
    expect(internalEventIssue({ internalEvent: { type: "publication.created" as never } }, [])).toMatch(/Choose the event/);
    expect(internalEventIssue({ internalEvent: { type: "improvement.created" } }, ["send_email", "improvement"])).toMatch(/start itself/);
    expect(internalEventIssue({ internalEvent: { type: "improvement.created" } }, ["send_email"])).toBeNull();
    expect(internalEventIssue({ internalEvent: { type: "feedback.negative" } }, ["improvement"])).toBeNull();
  });
});
