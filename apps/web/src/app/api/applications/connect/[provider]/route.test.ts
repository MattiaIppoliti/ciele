import { capabilitiesForLadderRole, openSecret } from "@agent-hub/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  getDb: vi.fn(),
  getWidgetDb: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/data", () => ({ getDb: mocks.getDb }));
vi.mock("@/lib/widget-db", () => ({ getWidgetDb: mocks.getWidgetDb }));
vi.mock("@/lib/org-mutation", () => ({ revalidateEntities: vi.fn() }));

import { POST } from "./route";

describe("Application API key route", () => {
  const create = vi.fn();
  const update = vi.fn();
  const existing = vi.fn();
  const provider = vi.fn();

  beforeEach(() => {
    vi.stubEnv("APP_ENCRYPTION_KEY", "api-key-route-test");
    vi.stubGlobal("fetch", provider.mockReset().mockImplementation(async () => Response.json({ categories: [] })));
    create.mockReset().mockResolvedValue({ id: "created" });
    update.mockReset();
    existing.mockReset().mockResolvedValue(null);
    signIn("owner");
    mocks.getDb.mockResolvedValue({
      getSafeApplicationConnection: existing,
      listMembers: vi.fn(async () => []),
      recordAuditEntry: vi.fn(),
    });
    mocks.getWidgetDb.mockReturnValue({
      createApplicationConnection: create,
      updateApplicationConnection: update,
      resolveAlertsByKey: vi.fn(),
    });
  });

  function signIn(role: "owner" | "editor") {
    mocks.getSession.mockResolvedValue({
      userId: "member-1",
      organization: { id: "org-1" },
      role,
      capabilities: capabilitiesForLadderRole(role),
    });
  }

  function post(body: unknown, name = "freshservice") {
    return POST(
      new NextRequest(`https://ciele.example/api/applications/connect/${name}`, {
        method: "POST",
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ provider: name }) }
    );
  }
  const form = { baseUrl: "https://acme.freshservice.com", apiKey: "secret-key" };

  it("seals a key the provider accepted and never returns it", async () => {
    const response = await post(form);
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain("secret-key");
    const saved = create.mock.calls[0][0];
    expect(saved).toMatchObject({ provider: "freshservice", organizationId: "org-1" });
    expect(saved.sealedCredentials).not.toContain("secret-key");
    expect(openSecret(saved.sealedCredentials)).toContain("secret-key");
  });

  it("stores nothing when the provider rejects the key", async () => {
    provider.mockImplementation(async () => new Response("", { status: 401 }));
    const response = await post(form);
    expect(response.status).toBe(502);
    expect(((await response.json()) as { error: string }).error).toContain("rejected this API key");
    expect(create).not.toHaveBeenCalled();
  });

  it("says so when a second connect loses the race", async () => {
    create.mockRejectedValueOnce(
      Object.assign(new Error("duplicate key value violates unique constraint"), { code: "23505" })
    );
    const response = await post(form);
    expect(response.status).toBe(502);
    expect(((await response.json()) as { error: string }).error).toContain("already connected");
  });

  it("never sends the key to an address outside the provider", async () => {
    expect((await post({ ...form, baseUrl: "https://evil.example" })).status).toBe(502);
    expect(provider).not.toHaveBeenCalled();
  });

  it("refuses a Member who cannot authorize Organization accounts", async () => {
    signIn("editor");
    expect((await post(form)).status).toBe(403);
    expect(provider).not.toHaveBeenCalled();
  });

  it("refuses to renew another Organization's Connection", async () => {
    existing.mockResolvedValue({
      id: "other",
      organizationId: "org-2",
      provider: "freshservice",
      ownerType: "organization",
    });
    expect((await post({ ...form, connectionId: "other" })).status).toBe(404);
    expect(update).not.toHaveBeenCalled();
  });

  it("accepts API keys only for a provider that uses them", async () => {
    expect((await post(form, "slack")).status).toBe(404);
  });
});
