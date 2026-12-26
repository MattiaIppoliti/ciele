import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * An Assistant that requires sign in answers nobody without it, on the four
 * routes that used to answer anyway: the history, the live poll and the two
 * feedback writes. Before this an anonymous caller who knew a visitor id from
 * before the Assistant was gated could still read that history and write to
 * it. Help desks, escalation and originals are in `anonymous-access.test.ts`.
 */
const mocks = vi.hoisted(() => ({ resolveWidgetContext: vi.fn() }));
vi.mock("@/lib/widget-db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/widget-db")>()),
  resolveWidgetContext: mocks.resolveWidgetContext,
}));

import { SSO_GATE_COOKIE, sealGate } from "@/lib/sso";
import { POST as rateConversation } from "./[assistantId]/conversation-feedback/route";
import { GET as conversations } from "./[assistantId]/conversations/route";
import { POST as rateMessage } from "./[assistantId]/feedback/route";
import { GET as live } from "./[assistantId]/live/route";

vi.stubEnv("APP_ENCRYPTION_KEY", "test-encryption-key");
afterAll(() => vi.unstubAllEnvs());

const params = Promise.resolve({ assistantId: "a1" });
const gate = (organizationId: string, exp = Math.floor(Date.now() / 1000) + 3600) =>
  `${SSO_GATE_COOKIE}=${sealGate({ organizationId, subjectId: "sub-1", provider: "entra", exp })}`;

/** A Conversation an anonymous Visitor started before the Assistant was gated, and a signed-in one. */
const CONVERSATIONS: Record<string, object> = {
  "cv-anon": { id: "cv-anon", assistantId: "a1", subjectType: "visitor", subjectId: "v-1", metadata: {} },
  "cv-sso": { id: "cv-sso", assistantId: "a1", subjectType: "sso", subjectId: "sub-1", metadata: {} },
};
const db = {
  getConversation: vi.fn(async (id: string) => CONVERSATIONS[id] ?? null),
  getConversationForMessage: vi.fn(async (id: string) => CONVERSATIONS[id === "m-anon" ? "cv-anon" : "cv-sso"]),
  listConversations: vi.fn(async () => [{ id: "cv-sso", title: "Payroll", updatedAt: "2026-10-20T14:00:00Z" }]),
  listMessages: vi.fn(async () => []),
  listMessagesSince: vi.fn(async () => []),
  setMessageFeedback: vi.fn(async () => {}),
  updateConversationMetadata: vi.fn(async () => {}),
};

function context(requireSignIn: boolean) {
  mocks.resolveWidgetContext.mockResolvedValue({
    db,
    assistantId: "a1",
    cors: { "Access-Control-Allow-Origin": "https://example.edu" },
    publication: { config: { assistant: { id: "a1", organizationId: "org-1", requireSignIn } } },
  });
}

function request(path: string, init: { body?: object | string; cookie?: string } = {}) {
  return new NextRequest(`https://ciele.app/api/widget/a1/${path}`, {
    method: init.body === undefined ? "GET" : "POST",
    body: init.body === undefined ? undefined : typeof init.body === "string" ? init.body : JSON.stringify(init.body),
    headers: init.cookie ? { cookie: init.cookie } : {},
  });
}

/** Each of the four routes, asked for the anonymous Visitor's rows and for the signed-in subject's. */
const ROUTES = {
  "conversations, the list": (cookie?: string) => conversations(request("conversations?visitorId=v-1", { cookie }), { params }),
  "conversations, one transcript": (cookie?: string, id = "cv-anon") =>
    conversations(request(`conversations?visitorId=v-1&messages=${id}`, { cookie }), { params }),
  live: (cookie?: string, id = "cv-anon") =>
    live(request(`live?visitorId=v-1&conversationId=${id}&after=2026-10-20T00:00:00Z`, { cookie }), { params }),
  feedback: (cookie?: string, id = "m-anon") =>
    rateMessage(request("feedback", { cookie, body: { messageId: id, visitorId: "v-1", reaction: "positive" } }), { params }),
  "conversation-feedback": (cookie?: string, id = "cv-anon") =>
    rateConversation(request("conversation-feedback", { cookie, body: { conversationId: id, visitorId: "v-1", text: "Thanks" } }), {
      params,
    }),
};
const SIGNED_IN_ROW: Record<keyof typeof ROUTES, string | undefined> = {
  "conversations, the list": undefined,
  "conversations, one transcript": "cv-sso",
  live: "cv-sso",
  feedback: "m-sso",
  "conversation-feedback": "cv-sso",
};

beforeEach(() => vi.clearAllMocks());

describe("an Assistant that requires sign in", () => {
  beforeEach(() => context(true));

  it.each(Object.keys(ROUTES) as (keyof typeof ROUTES)[])("%s: answers 401 with no gate, another Organization's or an expired one", async (name) => {
    for (const cookie of [undefined, gate("org-2"), gate("org-1", 1), `${SSO_GATE_COOKIE}=forged`]) {
      const response = await ROUTES[name](cookie);
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: "sign_in_required" });
      expect(response.headers.get("Access-Control-Allow-Origin")).toBe("https://example.edu");
    }
    // Refused before anything was read or written.
    for (const call of Object.values(db)) expect(call).not.toHaveBeenCalled();
  });

  it("refuses before it reads the body, so a malformed one is still a 401", async () => {
    for (const path of ["feedback", "conversation-feedback"] as const) {
      const route = path === "feedback" ? rateMessage : rateConversation;
      const response = await route(request(path, { body: "{not json" }), { params });
      expect(response.status).toBe(401);
    }
  });

  it.each(Object.keys(ROUTES) as (keyof typeof ROUTES)[])("%s: serves the signed-in subject its own rows", async (name) => {
    const response = await ROUTES[name](gate("org-1"), SIGNED_IN_ROW[name]);
    expect(response.status).toBe(200);
  });

  it("gives a signed-in subject nothing of the anonymous Visitor whose id it sends", async () => {
    const cookie = gate("org-1");
    for (const name of ["conversations, one transcript", "live", "feedback", "conversation-feedback"] as const) {
      expect((await ROUTES[name](cookie)).status, name).toBe(404);
    }
    expect(db.setMessageFeedback).not.toHaveBeenCalled();
    expect(db.updateConversationMetadata).not.toHaveBeenCalled();
  });
});

describe("an open Assistant", () => {
  beforeEach(() => context(false));

  it.each(Object.keys(ROUTES) as (keyof typeof ROUTES)[])("%s: still serves an anonymous Visitor", async (name) => {
    expect((await ROUTES[name]()).status).toBe(200);
  });
});
