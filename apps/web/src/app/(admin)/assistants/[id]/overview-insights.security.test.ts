import { beforeEach, describe, expect, it, vi } from "vitest";
import { builtinRoleDefaults } from "@agent-hub/core";
import { DEMO_ORG, getMockDb } from "@agent-hub/db";

/**
 * The Activity and Quality cards are Insights numbers (spend, tokens, latency,
 * verdicts, top Flows). Hiding them in the component is not enough: a Client
 * Component's props reach the browser, so without `insights:view` the page must
 * never read them.
 */

const mocks = vi.hoisted(() => ({ member: vi.fn(), dashboard: vi.fn(), assistant: vi.fn() }));

vi.mock("@/lib/authz", () => ({ requirePageMember: mocks.member }));
vi.mock("@/lib/insights/dashboard", () => ({ getUsageDashboardCached: mocks.dashboard }));
vi.mock("@/lib/insights/access", () => ({ INSIGHTS_CAPABILITY: "insights:view" }));
vi.mock("@/components/assistant/assistant-overview", () => ({ AssistantOverview: () => null }));
vi.mock("./get-assistant", () => ({ getAssistantCached: mocks.assistant }));

import AssistantPage from "./page";

const view = { dashboard: { totals: { costEur: 12 } }, previous: { costEur: 9 } };

async function propsFor(capabilities: readonly string[]) {
  const db = getMockDb();
  const [assistant] = await db.listAssistants(DEMO_ORG.id);
  mocks.assistant.mockResolvedValue(assistant);
  mocks.member.mockResolvedValue({
    db,
    organizationId: assistant!.organizationId,
    session: { userId: "member-a" },
    role: "viewer",
    capabilities,
    reads: { assistantShellSummaries: async () => [] },
  });
  const element = await AssistantPage({
    params: Promise.resolve({ id: assistant!.id }),
    searchParams: Promise.resolve({}),
  });
  return element.props as Record<string, unknown>;
}

describe("Assistant Overview and insights:view", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.dashboard.mockResolvedValue(view);
  });

  it("reads and sends no Insights numbers to a Role without insights:view", async () => {
    const without = builtinRoleDefaults("viewer").filter((id) => id !== "insights:view");
    expect(without).toContain("assistants:view");
    const props = await propsFor(without);
    expect(mocks.dashboard).not.toHaveBeenCalled();
    expect(props.activity).toBeNull();
    expect(props.previousActivity).toBeNull();
  });

  it("keeps the cards for a Role that has it", async () => {
    const props = await propsFor(builtinRoleDefaults("viewer"));
    expect(props.activity).toBe(view.dashboard);
    expect(props.previousActivity).toBe(view.previous);
  });
});
