import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { DEMO_MEMBER, DEMO_ORG, getMockDb } from "@agent-hub/db";
import { capabilitiesForLadderRole } from "@agent-hub/core";
import type { Operation, OperationContext } from "@ciele/ops";
import { createAdminPageReads } from "@/lib/admin-page-reads";
import { datesFor } from "@/lib/date-format";
import { DASHBOARD_CARDS, type DashboardCardId } from "./dashboard-cards";

/** Every card, drawn from the demo data through the reads it really makes. */

const db = getMockDb();
const capabilities = capabilitiesForLadderRole("owner");

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ prefetch() {}, refresh() {} }), redirect() {}, notFound() {} }));
vi.mock("@/lib/server-dates", () => ({ serverDates: async () => datesFor("dmy-text") }));
vi.mock("@/lib/authz", () => ({ requirePageMember: vi.fn() }));
vi.mock("@/lib/operations", () => ({
  runOperation: <In, Out>(op: Operation<In, Out>, input: In) =>
    op.run({ organizationId: DEMO_ORG.id, userId: DEMO_MEMBER.userId, role: "owner", capabilities, db, ports: {} } as OperationContext, op.input.parse(input)),
}));

const { requirePageMember } = await import("@/lib/authz");
const { DashboardCard } = await import("./dashboard-card");

beforeEach(() => {
  vi.restoreAllMocks();
  vi.mocked(requirePageMember).mockResolvedValue({
    session: { userId: DEMO_MEMBER.userId },
    organizationId: DEMO_ORG.id,
    role: "owner",
    capabilities,
    db,
    reads: createAdminPageReads(db, DEMO_ORG.id),
  } as unknown as Awaited<ReturnType<typeof requirePageMember>>);
});

const draw = async (id: DashboardCardId, size: "small" | "medium" | "large" = "small") => {
  const card = DASHBOARD_CARDS.find((candidate) => candidate.id === id)!;
  return renderToStaticMarkup(createElement("div", null, await DashboardCard({ card, size })));
};

it.each(DASHBOARD_CARDS.map((card) => card.id))("draws %s with its link", async (id) => {
  const card = DASHBOARD_CARDS.find((candidate) => candidate.id === id)!;
  const html = await draw(id, "large");
  expect(html).toContain(card.title);
  expect(html).toContain(card.linkLabel);
  expect(html).not.toContain("Could not load this card.");
});

it("shows an open Conversation, and says when there are more", async () => {
  const assistant = await db.createAssistant(DEMO_ORG.id, { title: "Dashboard test" });
  for (let n = 0; n < 4; n++) {
    const { id } = await db.createConversation({ assistantId: assistant.id, subjectType: "visitor", subjectId: `v${n}`, title: `Question ${n}` });
    await db.triageConversations({ ids: [id], patch: { status: "open" }, actorId: DEMO_MEMBER.userId });
  }
  const html = await draw("open");
  expect(html.match(/<li/g)).toHaveLength(3);
  expect(html).toContain("There are more in the Inbox.");
  expect(html).toContain("/inbox?conversation=");
});

it("says so inside the card when a read fails", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(db, "countImprovementsByStatus").mockRejectedValue(new Error("down"));
  const html = await draw("improvements");
  expect(html).toContain("Could not load this card.");
  expect(html).toContain("Try again");
});
