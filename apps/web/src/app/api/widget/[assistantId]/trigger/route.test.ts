import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { Assistant, Flow } from "@agent-hub/core";
import { DEMO_MEMBER, DEMO_ORG, getMockDb } from "@agent-hub/db";

/**
 * Who a proactive trigger speaks to. The route runs the real runtime over the
 * demo store, because what matters is which Conversation the Notification lands
 * in: a signed-in Visitor's Conversations belong to the verified subject, and a
 * trigger that asks as an anonymous Visitor is not let into them.
 */
const mocks = vi.hoisted(() => ({ resolveWidgetContext: vi.fn() }));
vi.mock("@/lib/widget-db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/widget-db")>()),
  resolveWidgetContext: mocks.resolveWidgetContext,
}));

import { SSO_GATE_COOKIE, sealGate } from "@/lib/sso";
import { resetWidgetTurnAllowance } from "@/lib/widget-rate-limit";
import { POST } from "./route";

vi.stubEnv("APP_ENCRYPTION_KEY", "test-encryption-key");
afterAll(() => vi.unstubAllEnvs());

const db = getMockDb();
const cookie = `${SSO_GATE_COOKIE}=${sealGate({
  organizationId: DEMO_ORG.id,
  subjectId: "sub-1",
  provider: "entra",
  claim: { name: "email", value: "person@school.edu" },
  exp: Math.floor(Date.now() / 1000) + 3600,
})}`;

let assistant: Assistant;

function publish(overrides: Partial<Assistant> = {}) {
  const welcome = {
    id: "fl-welcome",
    assistantId: assistant.id,
    name: "Welcome back",
    enabled: true,
    isDefault: false,
    trigger: "page_load",
    position: 0,
    actions: ["notification"],
    actionSettings: { notification: { title: "Hello", content: "Can we help?", deliveryRule: "session" } },
  } as unknown as Flow;
  mocks.resolveWidgetContext.mockResolvedValue({
    db,
    assistantId: assistant.id,
    cors: {},
    publication: {
      id: "pub-1",
      createdAt: "2026-01-01T00:00:00Z",
      config: { assistant: { ...assistant, ...overrides }, collections: [], flows: [welcome], skills: [] },
    },
  });
}

/** The report a page load sends, and the events the route streamed back. */
async function pageLoad(conversationId: string | null, headers: Record<string, string> = { cookie }) {
  const response = await POST(
    new NextRequest(`https://ciele.app/api/widget/${assistant.id}/trigger`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ visitorId: "v-1", conversationId, trigger: "page_load" }),
    }),
    { params: Promise.resolve({ assistantId: assistant.id }) }
  );
  const text = await response.text();
  const events = response.ok ? text.split("\n").filter(Boolean).map((line) => JSON.parse(line) as { type: string; conversationId?: string }) : [];
  return { status: response.status, events };
}

const open = (subjectType: "sso" | "visitor", subjectId: string) =>
  db.createConversation({ assistantId: assistant.id, subjectType, subjectId, collectionId: null, title: "Library" });

beforeEach(async () => {
  vi.clearAllMocks();
  resetWidgetTurnAllowance();
  assistant = await db.createAssistant(DEMO_ORG.id, { title: "Campus help" });
  publish({ requireSignIn: true });
});

describe("a trigger reported for a signed-in Visitor", () => {
  it("delivers its Notification into the Conversation that is open, once", async () => {
    const conversation = await open("sso", "sub-1");
    const { events } = await pageLoad(conversation.id);
    expect(events.find((event) => event.type === "done")?.conversationId).toBe(conversation.id);
    expect(await db.listMessages(conversation.id)).toHaveLength(1);

    // The next page: "once per Conversation" holds, because it is the same one.
    expect((await pageLoad(conversation.id)).events).toEqual([]);
    expect(await db.listConversations(assistant.id, "visitor", "v-1")).toEqual([]);
    expect(await db.listConversations(assistant.id, "sso", "sub-1")).toHaveLength(1);
  });

  it("stays silent while a Member holds the Conversation", async () => {
    const conversation = await open("sso", "sub-1");
    await db.takeOverConversation({
      conversationId: conversation.id,
      memberId: DEMO_MEMBER.userId,
      memberName: "Demo",
      now: new Date().toISOString(),
    });
    expect((await pageLoad(conversation.id)).events).toEqual([]);
    expect(await db.listConversations(assistant.id, "visitor", "v-1")).toEqual([]);
    expect(await db.listConversations(assistant.id, "sso", "sub-1")).toHaveLength(1);
  });

  it("opens a Conversation that names who is signed in, as a message would", async () => {
    const { events } = await pageLoad(null);
    const conversation = await db.getConversation(events.find((event) => event.type === "done")!.conversationId!);
    expect(conversation).toMatchObject({ subjectType: "sso", subjectId: "sub-1" });
    expect(conversation!.metadata).toMatchObject({
      ssoClaimName: "email",
      ssoClaimValue: "person@school.edu",
      userEmail: "person@school.edu",
    });
  });

  it("is refused without a valid gate", async () => {
    expect((await pageLoad(null, {})).status).toBe(401);
  });
});

describe("a trigger reported for an anonymous Visitor", () => {
  it("keeps the visitor id, and does not reach a signed-in subject's Conversation", async () => {
    publish();
    const own = await open("visitor", "v-1");
    const theirs = await open("sso", "sub-1");
    expect((await pageLoad(own.id, {})).events.find((event) => event.type === "done")?.conversationId).toBe(own.id);
    const other = await pageLoad(theirs.id, {});
    expect(other.events.find((event) => event.type === "done")?.conversationId).not.toBe(theirs.id);
    expect(await db.listMessages(theirs.id)).toEqual([]);
  });
});
