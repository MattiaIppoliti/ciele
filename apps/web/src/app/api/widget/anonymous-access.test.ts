import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * What an anonymous caller can reach on the widget routes beside `/chat`: the
 * sign-in gate of an enforced Assistant, and the budgets that a renamed
 * visitor id cannot reset.
 */
const mocks = vi.hoisted(() => ({
  resolveWidgetContext: vi.fn(),
  escalateConversation: vi.fn(),
  wakeEventFlows: vi.fn(),
  listEscalationDesks: vi.fn(),
  recordObjectAccess: vi.fn(),
  extractSourceText: vi.fn(),
}));
vi.mock("@/lib/widget-db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/widget-db")>()),
  resolveWidgetContext: mocks.resolveWidgetContext,
}));
vi.mock("@/lib/escalation", () => ({ escalateConversation: mocks.escalateConversation }));
vi.mock("@/lib/event-flows", () => ({ wakeEventFlows: mocks.wakeEventFlows }));
vi.mock("@/lib/escalation-desks", () => ({ listEscalationDesks: mocks.listEscalationDesks }));
vi.mock("@ciele/ops", () => ({ desksWithAvailableOperator: vi.fn() }));
vi.mock("@agent-hub/agent", () => ({
  createVisionReader: vi.fn(),
  extractSourceText: mocks.extractSourceText,
}));
vi.mock("@/lib/storage/deliver-object", () => ({
  deliverObject: vi.fn(),
  objectAccessLedger: (input: object) => input,
  recordObjectAccess: mocks.recordObjectAccess,
}));

import { SSO_GATE_COOKIE, sealGate } from "@/lib/sso";
import { resetWidgetTurnAllowance } from "@/lib/widget-rate-limit";
import { POST as attach } from "./[assistantId]/attachments/route";
import { POST as escalate } from "./[assistantId]/escalation/route";
import { GET as helpDesks } from "./[assistantId]/help-desks/route";
import { GET as download } from "./[assistantId]/sources/[sourceId]/download/route";

vi.stubEnv("APP_ENCRYPTION_KEY", "test-encryption-key");
afterAll(() => vi.unstubAllEnvs());

const params = Promise.resolve({ assistantId: "a1", sourceId: "s1" });
const gate = (organizationId: string) =>
  `${SSO_GATE_COOKIE}=${sealGate({
    organizationId,
    subjectId: "sub-1",
    provider: "entra",
    exp: Math.floor(Date.now() / 1000) + 3600,
  })}`;

function context(requireSignIn: boolean) {
  mocks.resolveWidgetContext.mockResolvedValue({
    db: {
      getSource: async () => ({ id: "s1", name: "a.pdf", kind: "file", originalObjectPath: "o/a.pdf" }),
      listSourceAssistantLinks: async () => [{ assistantId: "a1", directAccess: true }],
    },
    assistantId: "a1",
    cors: { "Access-Control-Allow-Origin": "https://example.edu" },
    publication: {
      config: { assistant: { id: "a1", organizationId: "org-1", requireSignIn, attachmentsEnabled: true } },
    },
  });
}

function request(path: string, init: { method?: string; body?: BodyInit; cookie?: string } = {}) {
  return new NextRequest(`https://ciele.app/api/widget/a1/${path}`, {
    method: init.method,
    body: init.body,
    headers: { "x-forwarded-for": "203.0.113.7", ...(init.cookie ? { cookie: init.cookie } : {}) },
  });
}
const submit = (visitorId: string, cookie?: string) =>
  escalate(request("escalation", { method: "POST", body: JSON.stringify({ visitorId }), cookie }), { params });

beforeEach(() => {
  vi.clearAllMocks();
  resetWidgetTurnAllowance();
  mocks.escalateConversation.mockResolvedValue({ kind: "ok" });
  mocks.listEscalationDesks.mockResolvedValue([]);
});

describe("an Assistant that requires sign-in", () => {
  beforeEach(() => context(true));

  it("gives no help desk and takes no escalation without its Organization's gate", async () => {
    for (const cookie of [undefined, gate("org-2")]) {
      for (const response of [
        await helpDesks(request("help-desks", { cookie }), { params }),
        await submit("v1", cookie),
      ]) {
        expect(response.status).toBe(401);
        expect(await response.json()).toEqual({ error: "sign_in_required" });
        expect(response.headers.get("Access-Control-Allow-Origin")).toBe("https://example.edu");
      }
    }
    expect(mocks.listEscalationDesks).not.toHaveBeenCalled();
    expect(mocks.escalateConversation).not.toHaveBeenCalled();
    expect(mocks.wakeEventFlows).not.toHaveBeenCalled();
  });

  it("serves a signed-in Visitor", async () => {
    const cookie = gate("org-1");
    expect((await helpDesks(request("help-desks", { cookie }), { params })).status).toBe(200);
    expect((await submit("v1", cookie)).status).toBe(200);
    expect(mocks.escalateConversation.mock.calls[0][0].subject).toMatchObject({ type: "sso", id: "sub-1" });
    expect(mocks.wakeEventFlows).toHaveBeenCalledTimes(1);
  });

  it("refuses an original with the uniform 404 and records the refusal", async () => {
    const outcome = async (cookie?: string) => {
      const response = await download(request("sources/s1/download?visitorId=v1", { cookie }), { params });
      expect([response.status, await response.text()]).toEqual([404, "Not found"]);
      return mocks.recordObjectAccess.mock.lastCall?.[0].result;
    };
    expect(await outcome()).toBe("refused");
    // Past the gate, only this test's missing object storage stops it.
    expect(await outcome(gate("org-1"))).toBe("failed");
  });
});

describe("an open Assistant", () => {
  beforeEach(() => context(false));

  it("429s a Visitor's eleventh escalation before it reaches the help desk", async () => {
    for (let i = 0; i < 10; i++) expect((await submit("loop")).status).toBe(200);
    const refused = await submit("loop");
    expect(refused.status).toBe(429);
    expect(await refused.json()).toMatchObject({ error: "rate_limited" });
    expect(mocks.escalateConversation).toHaveBeenCalledTimes(10);
    expect((await submit("someone-else")).status).toBe(200);
  });

  it("refuses a visitor id no widget would send, before it becomes a limiter key", async () => {
    const refused = await submit("v".repeat(201));
    expect(refused.status).toBe(400);
    expect(mocks.escalateConversation).not.toHaveBeenCalled();
    expect((await submit("v".repeat(200))).status).toBe(200);
  });

  it("caps attachments per address, whatever the visitor id says", async () => {
    mocks.extractSourceText.mockResolvedValue({ name: "a.txt", text: "hi" });
    const upload = (visitorId: string) => {
      const body = new FormData();
      body.set("visitorId", visitorId);
      body.set("file", new File(["hi"], "a.txt"));
      return attach(request("attachments", { method: "POST", body }), { params });
    };
    for (let i = 0; i < 200; i++) expect((await upload(`rotating-${i}`)).status).toBe(200);
    const refused = await upload("rotating-final");
    expect(refused.status).toBe(429);
    expect(await refused.json()).toMatchObject({ error: "too_many" });
    expect(mocks.extractSourceText).toHaveBeenCalledTimes(200);
  });
});
