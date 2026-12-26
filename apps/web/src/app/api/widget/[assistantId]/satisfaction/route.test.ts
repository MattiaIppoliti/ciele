import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({ resolveWidgetContext: vi.fn() }));

vi.mock("@/lib/widget-db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/widget-db")>();
  return { ...actual, resolveWidgetContext: mocks.resolveWidgetContext };
});

import { POST } from "./route";
import { SSO_GATE_COOKIE, sealGate } from "@/lib/sso";

const ORG = "org-1";
const ASSISTANT = "a1";

function makeDb(conversation: Record<string, unknown> | null = {}) {
  return {
    getConversation: vi.fn().mockResolvedValue(
      conversation && {
        id: "c1",
        assistantId: ASSISTANT,
        subjectType: "visitor",
        subjectId: "visitor-1",
        ...conversation,
      }
    ),
    updateConversationMetadata: vi.fn().mockResolvedValue(undefined),
  };
}

function use(db: ReturnType<typeof makeDb>, satisfactionSurvey?: boolean) {
  mocks.resolveWidgetContext.mockResolvedValue({
    db,
    assistantId: ASSISTANT,
    cors: {},
    publication: {
      config: { assistant: { organizationId: ORG, allowedDomains: [], satisfactionSurvey } },
    },
  });
  return db;
}

function rate(body: unknown, cookie?: string) {
  return POST(
    new NextRequest(`https://ciele.app/api/widget/${ASSISTANT}/satisfaction`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    { params: Promise.resolve({ assistantId: ASSISTANT }) }
  );
}

const own = { conversationId: "c1", visitorId: "visitor-1" };
const priorKey = process.env.APP_ENCRYPTION_KEY;
beforeAll(() => {
  process.env.APP_ENCRYPTION_KEY = "test-encryption-key";
});
afterAll(() => {
  if (priorKey === undefined) delete process.env.APP_ENCRYPTION_KEY;
  else process.env.APP_ENCRYPTION_KEY = priorKey;
});
beforeEach(() => mocks.resolveWidgetContext.mockReset());

describe("POST /api/widget/{assistantId}/satisfaction", () => {
  it("saves a score alone, leaving a stored comment untouched", async () => {
    const db = use(makeDb(), true);
    expect((await rate({ ...own, score: 4 })).status).toBe(200);
    expect(db.updateConversationMetadata).toHaveBeenCalledWith("c1", { csatScore: 4 });
  });

  it("trims the comment and cuts it at the limit", async () => {
    const db = use(makeDb(), true);
    await rate({ ...own, score: 5, comment: `  ${"a".repeat(1200)}` });
    expect(db.updateConversationMetadata).toHaveBeenCalledWith("c1", {
      csatScore: 5,
      csatComment: "a".repeat(1000),
    });
  });

  it.each([0, 6, 3.5, "5", null, undefined])("refuses the score %s", async (score) => {
    const db = use(makeDb(), true);
    expect((await rate({ ...own, score })).status).toBe(400);
    expect(db.updateConversationMetadata).not.toHaveBeenCalled();
  });

  it("refuses a body that is not JSON, a missing id and a comment that is not text", async () => {
    use(makeDb(), true);
    expect((await rate("nope")).status).toBe(400);
    expect((await rate({ visitorId: "visitor-1", score: 3 })).status).toBe(400);
    expect((await rate({ conversationId: "c1", score: 3 })).status).toBe(400);
    expect((await rate({ ...own, score: 3, comment: 7 })).status).toBe(400);
  });

  it("answers 404 while the published Assistant has the rating off", async () => {
    const db = use(makeDb());
    expect((await rate({ ...own, score: 4 })).status).toBe(404);
    expect(db.updateConversationMetadata).not.toHaveBeenCalled();
  });

  it.each([
    ["another Visitor", { subjectId: "visitor-2" }],
    ["another Assistant", { assistantId: "a2" }],
    ["a signed-in subject with the same id", { subjectType: "sso" }],
    ["nobody", null],
  ])("answers 404 for a Conversation of %s", async (_, conversation) => {
    const db = use(makeDb(conversation), true);
    expect((await rate({ ...own, score: 4 })).status).toBe(404);
    expect(db.updateConversationMetadata).not.toHaveBeenCalled();
  });

  it("speaks for the signed-in subject, not for the id in the body", async () => {
    const db = use(makeDb({ subjectType: "sso", subjectId: "entra-1" }), true);
    const cookie = `${SSO_GATE_COOKIE}=${sealGate({
      organizationId: ORG,
      subjectId: "entra-1",
      provider: "entra",
      exp: Math.floor(Date.now() / 1000) + 3600,
    })}`;
    expect((await rate({ ...own, score: 2 }, cookie)).status).toBe(200);
    expect(db.updateConversationMetadata).toHaveBeenCalled();
  });
});
