import { openedConversationId } from "@agent-hub/core";
import { describe, expect, it } from "vitest";
import { randomId } from "@/lib/random-id";
import {
  RESUME_WINDOW_MS,
  forgetConversation,
  rememberConversation,
  rememberedConversation,
  resumeDecision,
} from "./widget-resume";

const NOW = Date.UTC(2026, 11, 26, 12, 0, 0);
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const MINUTE = 60_000;

const text = (value: string) => [{ type: "text", text: value }];
const visitor = (at: string) => ({ role: "user" as const, content: text("Where is the library?"), createdAt: at });
const answer = (at: string) => ({ role: "assistant" as const, content: text("On the second floor."), createdAt: at });
const notification = (at: string, allowReplies: boolean) => ({
  role: "assistant" as const,
  content: [{ type: "notification", content: "Open day is on Friday.", allowReplies }],
  createdAt: at,
});
const ai = { state: "ai" as const };

function memoryStore(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
}

describe("resumeDecision", () => {
  it("reopens a Conversation whose last message is at most 30 minutes old", () => {
    expect(RESUME_WINDOW_MS).toBe(30 * MINUTE);
    const messages = [visitor(ago(12 * MINUTE)), answer(ago(11 * MINUTE))];
    expect(resumeDecision({ messages, live: ai, now: NOW })).toEqual({
      resume: true,
      reason: "recent",
      visitorIdleMs: 12 * MINUTE,
    });
  });

  it("counts the window from the last message, whoever wrote it", () => {
    // The Visitor wrote 50 minutes ago; the answer that matters came later.
    const messages = [visitor(ago(50 * MINUTE)), answer(ago(30 * MINUTE))];
    expect(resumeDecision({ messages, live: ai, now: NOW }).resume).toBe(true);
    const older = [visitor(ago(50 * MINUTE)), answer(ago(30 * MINUTE + 1))];
    expect(resumeDecision({ messages: older, live: ai, now: NOW })).toEqual({
      resume: false,
      reason: "stale",
    });
  });

  it("starts clean when nothing was said", () => {
    expect(resumeDecision({ messages: [], live: ai, now: NOW })).toEqual({
      resume: false,
      reason: "empty",
    });
    expect(resumeDecision({ messages: [], live: null, now: NOW }).resume).toBe(false);
  });

  it("does not bring back a notification the Visitor never answered", () => {
    const messages = [notification(ago(MINUTE), true)];
    expect(resumeDecision({ messages, live: ai, now: NOW })).toEqual({
      resume: false,
      reason: "not_started",
    });
  });

  it("brings a notification back with the Conversation the Visitor wrote in", () => {
    const messages = [visitor(ago(9 * MINUTE)), answer(ago(8 * MINUTE)), notification(ago(MINUTE), true)];
    expect(resumeDecision({ messages, live: ai, now: NOW }).resume).toBe(true);
  });

  it("reopens the Conversation the Visitor wrote in, though it ends with replies off", () => {
    const messages = [visitor(ago(9 * MINUTE)), answer(ago(8 * MINUTE)), notification(ago(MINUTE), false)];
    expect(resumeDecision({ messages, live: ai, now: NOW })).toEqual({
      resume: true,
      reason: "recent",
      visitorIdleMs: 9 * MINUTE,
    });
    // One they never wrote in is not theirs, whatever the notification allows.
    expect(resumeDecision({ messages: [notification(ago(MINUTE), false)], live: ai, now: NOW }).resume).toBe(false);
  });

  it("always reopens a Conversation a person holds or is awaited in", () => {
    const old = [visitor(ago(3 * 60 * MINUTE)), answer(ago(3 * 60 * MINUTE))];
    expect(resumeDecision({ messages: old, live: { state: "held" }, now: NOW })).toEqual({
      resume: true,
      reason: "person",
      visitorIdleMs: 3 * 60 * MINUTE,
    });
    // A wait can begin from the support view, before any message.
    expect(resumeDecision({ messages: [], live: { state: "waiting" }, now: NOW })).toEqual({
      resume: true,
      reason: "person",
      visitorIdleMs: null,
    });
  });

  it("treats a wait that ran out as an ordinary Conversation", () => {
    const messages = [visitor(ago(45 * MINUTE))];
    expect(resumeDecision({ messages, live: ai, now: NOW })).toEqual({ resume: false, reason: "stale" });
  });

  it("reopens when the clock it is given is behind the message times", () => {
    // No server clock on the response and a Visitor clock that runs slow.
    const messages = [visitor(ago(-5 * MINUTE)), answer(ago(-6 * MINUTE))];
    expect(resumeDecision({ messages, live: ai, now: NOW })).toEqual({
      resume: true,
      reason: "recent",
      visitorIdleMs: 0,
    });
  });

  it("starts clean when the last message carries no readable time", () => {
    const messages = [visitor(ago(MINUTE)), { ...answer(""), createdAt: "not a date" }];
    expect(resumeDecision({ messages, live: ai, now: NOW })).toEqual({ resume: false, reason: "stale" });
  });
});

describe("the remembered Conversation", () => {
  it("is the one the Visitor was last in, per Assistant", () => {
    const store = memoryStore();
    expect(rememberedConversation(store, "a1")).toBeNull();
    rememberConversation(store, "a1", "c1");
    rememberConversation(store, "a2", "c9");
    rememberConversation(store, "a1", "c2");
    expect(rememberedConversation(store, "a1")).toBe("c2");
    expect(rememberedConversation(store, "a2")).toBe("c9");
    expect([...store.values.keys()].sort()).toEqual(["ciele-conversation.a1", "ciele-conversation.a2"]);
  });

  it("holds the id a first message will open, for an Assistant id of any length", () => {
    const store = memoryStore();
    const assistantId = randomId();
    const id = openedConversationId(assistantId, randomId());
    rememberConversation(store, assistantId, id);
    expect(rememberedConversation(store, assistantId)).toBe(id);
  });

  it("is forgotten on New chat, so the next page starts clean", () => {
    const store = memoryStore({ "ciele-conversation.a1": "c1", "ciele-conversation.a2": "c9" });
    forgetConversation(store, "a1");
    expect(rememberedConversation(store, "a1")).toBeNull();
    expect(rememberedConversation(store, "a2")).toBe("c9");
  });

  it("keeps a newer Conversation when an older one turns out to be gone", () => {
    // The reopen of c1 was still loading when the Visitor wrote: c2 is theirs.
    const store = memoryStore({ "ciele-conversation.a1": "c2" });
    forgetConversation(store, "a1", "c1");
    expect(rememberedConversation(store, "a1")).toBe("c2");
    forgetConversation(store, "a1", "c2");
    expect(rememberedConversation(store, "a1")).toBeNull();
  });

  it("reads nothing from a value that is not an id", () => {
    expect(rememberedConversation(memoryStore({ "ciele-conversation.a1": "  " }), "a1")).toBeNull();
    expect(
      rememberedConversation(memoryStore({ "ciele-conversation.a1": "x".repeat(101) }), "a1")
    ).toBeNull();
  });

  it("does nothing where storage is missing or refuses", () => {
    expect(rememberedConversation(null, "a1")).toBeNull();
    expect(() => rememberConversation(null, "a1", "c1")).not.toThrow();
    expect(() => forgetConversation(null, "a1")).not.toThrow();
    const refusing = {
      getItem: () => {
        throw new DOMException("denied", "SecurityError");
      },
      setItem: () => {
        throw new DOMException("full", "QuotaExceededError");
      },
      removeItem: () => {
        throw new DOMException("denied", "SecurityError");
      },
    };
    expect(rememberedConversation(refusing, "a1")).toBeNull();
    expect(() => rememberConversation(refusing, "a1", "c1")).not.toThrow();
    expect(() => forgetConversation(refusing, "a1")).not.toThrow();
    expect(() => forgetConversation(refusing, "a1", "c1")).not.toThrow();
  });
});
