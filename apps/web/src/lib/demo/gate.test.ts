import { describe, expect, it } from "vitest";

import { demoDecision } from "./gate";
import { DEMO_NOTICE } from "./mode";

const refused = { kind: "respond", status: 403, body: { error: DEMO_NOTICE } };

describe("the public demo's perimeter", () => {
  it("answers every chat from a script, naming the chat", () => {
    expect(demoDecision("POST", "/api/teammates/tm-leo/chat", true)).toEqual({ kind: "turn", surface: "teammate", id: "tm-leo" });
    expect(demoDecision("POST", "/api/teammates/channels/chn-launch/chat", true)).toEqual({ kind: "turn", surface: "channel", id: "chn-launch" });
    expect(demoDecision("POST", "/api/assistants/a1/flows-agent/chat", true)).toEqual({ kind: "turn", surface: "flows", id: "a1" });
    expect(demoDecision("POST", "/api/widget/a1/chat", true)).toEqual({ kind: "turn", surface: "assistant", id: "a1" });
    expect(demoDecision("POST", "/api/preview/chat", true)).toEqual({ kind: "turn", surface: "assistant", id: "" });
  });

  it("answers a draft, a summary and suggested tasks from a script", () => {
    expect(demoDecision("POST", "/api/inbox/conversations/c1/draft", true)).toEqual({ kind: "answer", surface: "draft", id: "c1" });
    expect(demoDecision("POST", "/api/inbox/conversations/c1/summary", true)).toEqual({ kind: "answer", surface: "summary", id: "c1" });
    expect(demoDecision("POST", "/api/work/suggestions", true)).toEqual({ kind: "answer", surface: "tasks", id: "" });
    expect(demoDecision("POST", "/api/demo/answer", true)).toEqual(refused);
  });

  it("takes a rating and a presence beat and keeps neither", () => {
    expect(demoDecision("POST", "/api/widget/a1/satisfaction", true)).toEqual({ kind: "respond", status: 204, body: null });
    expect(demoDecision("POST", "/api/presence", true)).toEqual({ kind: "respond", status: 200, body: { others: [] } });
  });

  it("opens on Ciele AI once, and leaves Assistants reachable after", () => {
    expect(demoDecision("GET", "/", false)).toEqual({ kind: "redirect", path: "/teammates" });
    expect(demoDecision("GET", "/", true)).toEqual({ kind: "next" });
  });

  it("leads account pages back to the console", () => {
    for (const path of ["/login", "/signup", "/auth/callback", "/onboarding"]) {
      expect(demoDecision("GET", path, true)).toEqual({ kind: "redirect", path: "/teammates" });
    }
    expect(demoDecision("GET", "/authors", true)).toEqual({ kind: "next" });
  });

  it("closes the surfaces the demo has none of, reads included", () => {
    for (const path of ["/api/v1/assistants", "/api/mcp", "/api/cron/run-jobs", "/api/slack/events", "/api/email/inbound", "/api/webhooks/stripe"]) {
      expect(demoDecision("GET", path, true)).toEqual(refused);
      expect(demoDecision("POST", path, true)).toEqual(refused);
    }
  });

  it("refuses a write no rule names, a route added later included", () => {
    expect(demoDecision("POST", "/api/something-new", true)).toEqual(refused);
    expect(demoDecision("DELETE", "/api/work-files/f1", true)).toEqual(refused);
    // The scripted turn itself is reached through the chats, never directly.
    expect(demoDecision("POST", "/api/demo/turn", true)).toEqual(refused);
    expect(demoDecision("GET", "/api/widget/a1/config", true)).toEqual({ kind: "next" });
  });

  it("confirms an escalation without delivering it", () => {
    expect(demoDecision("POST", "/api/widget/a1/escalation", true)).toEqual({ kind: "respond", status: 200, body: {} });
    expect(demoDecision("POST", "/api/work/meetings/mtg-launch/notes", true)).toMatchObject({
      status: 200, body: { summary: expect.any(String), decisions: expect.any(Array) },
    });
    expect(demoDecision("POST", "/api/work/meetings/constructor/notes", true)).toMatchObject({ status: 404 });
    expect(demoDecision("POST", "/api/widget/a1/feedback", true)).toEqual({ kind: "respond", status: 204, body: null });
  });
});
