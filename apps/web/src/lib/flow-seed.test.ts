import { describe, expect, it } from "vitest";
import type { Flow, FlowActionStepSettings } from "@agent-hub/core";
import { flowSavePayload } from "./flow-editor";
import { copyFlowSeed, seedFromInput } from "./flow-seed";

const flow = (over: Partial<Flow> = {}): Flow => ({
  id: "f1",
  assistantId: "source",
  name: "Refunds",
  description: "Asks for a refund",
  builtIn: false,
  enabled: true,
  position: 0,
  trigger: "message",
  triggerSettings: {},
  conditionLogic: "any",
  conditions: [],
  actions: [],
  actionSettings: {},
  customMessage: "",
  isDefault: false,
  ...over,
});

const nothing = { assistantId: "target", helpDesks: [], faqs: [], connections: [], assistants: [] };
const everything = {
  assistantId: "target",
  helpDesks: [{ id: "desk" }],
  faqs: [{ id: "faq" }],
  connections: [{ id: "conn" }, { id: "mail" }],
  assistants: [{ id: "other" }],
};

const references: FlowActionStepSettings = {
  show_button: { type: "help_desk", label: "Talk", helpDeskId: "desk" },
  handover: { assistantId: "other" },
  connector: { action: "slack.message.post", connectionId: "conn", params: { channel: "C1" } },
  human_review: { title: "OK?", assignees: ["a@example.org"], senderConnectionId: "mail" },
};

describe("copying a Flow", () => {
  it("keeps every reference the target can use, in the settings and in the steps", () => {
    const source = flow({
      actions: ["show_button"],
      actionSettings: {
        ...references,
        steps: [{ id: "s1", action: "show_button", settings: references }],
      },
    });
    expect(copyFlowSeed(source, everything).seed.draft.settings).toEqual(source.actionSettings);
  });

  it("clears every reference the target cannot use, in both places, and nothing else", () => {
    const source = flow({
      actions: ["show_button"],
      actionSettings: {
        ...references,
        steps: [{ id: "s1", action: "show_button", settings: references }],
      },
    });
    const before = structuredClone(source);
    const cleared = {
      show_button: { type: "help_desk", label: "Talk" },
      handover: {},
      connector: { action: "slack.message.post", params: { channel: "C1" } },
      human_review: { title: "OK?", assignees: ["a@example.org"] },
    };
    expect(copyFlowSeed(source, nothing).seed.draft.settings).toEqual({
      ...cleared,
      steps: [{ id: "s1", action: "show_button", settings: cleared }],
    });
    expect(source).toEqual(before);
  });

  it("keeps an FAQ the target knows and clears the question of one it does not", () => {
    const button: FlowActionStepSettings = {
      show_button: { type: "faq", label: "Ask", faqId: "faq", faqQuestion: "When?" },
    };
    const source = flow({
      actions: ["show_button"],
      actionSettings: { ...button, steps: [{ id: "s1", action: "show_button", settings: button }] },
    });
    expect(copyFlowSeed(source, everything).seed.draft.settings).toEqual(source.actionSettings);
    const cleared = { show_button: { type: "faq", label: "Ask" } };
    expect(copyFlowSeed(source, nothing).seed.draft.settings).toEqual({
      ...cleared,
      steps: [{ id: "s1", action: "show_button", settings: cleared }],
    });
  });

  it("carries no credential, header value or query value, and says so", () => {
    const settings: FlowActionStepSettings = {
      api_request: {
        url: "https://example.org",
        auth: { type: "bearer", token: "SECRET-1" },
        headers: [{ id: "h", name: "X-Key", value: "SECRET-2" }],
        queryParams: [{ id: "q", name: "k", value: "SECRET-3" }],
      },
      http_webhook: {
        subscribe: {
          url: "https://example.org",
          auth: { type: "basic", username: "u", password: "SECRET-4" },
          headers: [{ id: "h", name: "X", value: "SECRET-5" }],
        },
      },
    };
    const source = flow({
      actions: ["api_request", "http_webhook"],
      actionSettings: {
        ...settings,
        steps: [
          { id: "s1", action: "api_request", settings },
          { id: "s2", action: "http_webhook", settings },
        ],
      },
    });
    const { seed, needsCredentials } = copyFlowSeed(source, everything);
    expect(JSON.stringify(seed)).not.toMatch(/SECRET|"has[A-Z]/);
    expect(seed.draft.settings.api_request).toMatchObject({
      auth: { type: "bearer" },
      headers: [{ id: "h", name: "X-Key", value: "" }],
    });
    expect(needsCredentials).toBe(true);
  });

  it("asks for no credentials when no step in the Flow sends any", () => {
    const plain = flow({
      actions: ["api_request"],
      actionSettings: { api_request: { url: "https://example.org", auth: { type: "none" }, headers: [] } },
    });
    expect(copyFlowSeed(plain, nothing).needsCredentials).toBe(false);
    // Settings left behind by an action that was removed do not count.
    const removed = flow({
      actions: ["custom_message"],
      actionSettings: { api_request: { auth: { type: "bearer", hasToken: true } } },
    });
    expect(copyFlowSeed(removed, nothing).needsCredentials).toBe(false);
  });

  it("keeps the business hours, and the description a Flow without conditions would lose", () => {
    const hours = {
      id: "c1",
      kind: "schedule",
      mode: "business_hours",
      businessHoursId: "hours",
      direction: "outside",
    } as const;
    const { seed } = copyFlowSeed(flow({ conditions: [hours] }), nothing);
    expect(seed.draft.conditions).toEqual([hours]);
    expect(flowSavePayload(seed.draft, seed).description).toBe("Asks for a refund");
  });

  it("renames a copy only inside the same Assistant, within the name limit", () => {
    const name = (over: Partial<Flow>) => copyFlowSeed(flow(over), nothing).seed.draft.name;
    expect(name({})).toBe("Refunds");
    expect(name({ assistantId: "target" })).toBe("Refunds (copy)");
    const long = name({ assistantId: "target", name: "x".repeat(200) });
    expect(long).toHaveLength(200);
    expect(long.endsWith(" (copy)")).toBe(true);
  });
});

describe("opening an input as a draft", () => {
  it("fills what the input leaves out with the empty draft", () => {
    expect(seedFromInput("k", { name: "N", trigger: "page_load", actions: ["notification"] })).toEqual({
      key: "k",
      description: "",
      draft: {
        name: "N",
        trigger: "page_load",
        dwell: { minutes: 0, seconds: 30 },
        httpMethods: ["POST"],
        conditionLogic: "any",
        conditions: [],
        actions: ["notification"],
        settings: {},
        customMessage: "",
      },
    });
  });
});
