import { flowPathIssue, internalEventIssue } from "@agent-hub/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { MockStore } from "./mock";

/**
 * Keeps demo.ciele.app in step with the product. Every collection of the mock
 * store is a table some feature reads, so a new one is a new feature, and with
 * no rows its page in the public demo is blank.
 *
 * **When this fails on a collection you added:** give it sample rows in
 * `public-demo-seed.ts`, for the company Acme. Only when a visitor can never
 * see the rows, or an empty page is the honest state, name it below.
 */

/** Leases, claims, secrets and ledgers: no page shows them. */
const INTERNAL = [
  "actionApprovalRunClaims", "answerVerifierClaims", "apiIdempotency", "applicationOAuthNonces", "availabilityChecks", "backgroundJobs",
  "compostClaims", "compostOptOut", "compostRuns", "conversationTurns", "cookieConsentRecords", "crawlFinalizeAttemptedAt",
  "crawlFinalizeClaims", "flowContinuations", "gateAdmissionClosed", "goalRuns", "localConnectorDevices",
  "localConnectorPairings", "localInferenceJobs", "mcpServerTokens", "memberPresence", "memoryErasedAt", "memoryExtractions", "objectAccessEvents",
  "orgBudgetReservations", "orgBudgetSpentEur", "outboundWebhookSecrets", "personalAiSubscriptionsAllowed", "platformEvalModels",
  "retentionSweepEvents", "sourceIngestPayloads", "ssoSecrets", "turnConcurrencyLeases", "turnEffects", "usageDaily", "usageEvents",
  "usageSpenderDaily", "webhookDeliveries", "webhookSubscriptions",
];

/** A visitor meets these as an unused option or an empty list, and the page still reads well. */
const EMPTY_ON_PURPOSE = [
  // Needs a decision, a person or a vote that the read-only demo cannot take.
  "actionApprovals", "reviewRequests", "messageReactions", "taskCommentReactions", "operatorPresence", "invites", "escalationTickets",
  // Personal or per Assistant choices: absent means the default.
  "assistantAccess", "embeddingConnections", "memoryEnabled", "notificationPreferences", "orgBudgets", "projectMembers",
  "teammateRosterHidden", "threadPreferences",
  // Connections and credentials: the demo has none, real or invented.
  "apiIntegrations", "apiKeys", "crawlerConnections", "mcpServerConnections", "outboundWebhookSubscriptions", "ssoConnections",
  // Files and history lists that say what will appear in them.
  "exportSchedules", "faqHistory", "flowTrust", "flowTrustEvents", "improvementValidations", "knowledgeMemories", "memories",
  "memoryDocumentEntries", "projectFiles",
];

describe("the public demo's sample data", () => {
  const shared = globalThis as unknown as { __agentHubMock?: Record<string, unknown> };

  beforeAll(() => {
    vi.stubEnv("NEXT_PUBLIC_CIELE_DEMO", "1");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.resetModules();
  });
  afterAll(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
    delete shared.__agentHubMock;
  });

  it("has rows for every feature a visitor can open", async () => {
    const { resetMockStore } = await import("./mock");
    resetMockStore();
    const size = (rows: unknown) =>
      rows instanceof Map || rows instanceof Set ? rows.size : Array.isArray(rows) ? rows.length : null;
    const empty = Object.entries(shared.__agentHubMock ?? {}).filter(([, rows]) => size(rows) === 0).map(([name]) => name);
    // Both ways: a collection that has rows now leaves the list too.
    expect(empty.sort()).toEqual([...INTERNAL, ...EMPTY_ON_PURPOSE].sort());
  });

  // The clocks count opening hours, so what is late depends on the weekday the demo runs on.
  it.each([0, 1, 2, 3, 4, 5, 6])("tells one story, %i days from now", async (days) => {
    vi.useFakeTimers({ now: Date.now() + days * 86_400_000, toFake: ["Date"] });
    try {
      const { resetMockStore } = await import("./mock");
      resetMockStore();
      const store = shared.__agentHubMock as unknown as MockStore;

      for (const flow of store.flows.values()) {
        expect(flowPathIssue(flow, flow.trigger), flow.name).toBeNull();
        if (flow.trigger === "internal_event") expect(internalEventIssue(flow.triggerSettings, flow.actions)).toBeNull();
      }

      // Every row names rows that exist.
      const ids = (rows: Iterable<Record<string, unknown>>, key: string) => [...rows].flatMap((row) => (row[key] ? [String(row[key])] : []));
      const rows = (name: keyof MockStore) => (store[name] as Map<string, unknown>).values() as Iterable<Record<string, unknown>>;
      for (const name of ["conversationNotes", "responseTargets", "contactConversations", "httpFlowRuns", "memberNotifications", "emailMessages", "tasks"] as const) {
        for (const id of ids(rows(name), "conversationId")) expect(store.conversations.has(id), `${name}: ${id}`).toBe(true);
      }
      for (const id of ids(rows("httpFlowRuns"), "flowId")) expect(store.flows.has(id), id).toBe(true);
      for (const id of ids(rows("contactConversations"), "contactId")) expect(store.contacts.has(id), id).toBe(true);
      for (const id of ids(rows("memberNotifications"), "exportJobId")) expect(store.exportJobs.has(id), id).toBe(true);
      for (const conversation of store.conversations.values()) {
        const { triage, metadata } = conversation;
        for (const label of triage?.labelIds ?? []) expect(store.taskLabels.has(label), label).toBe(true);
        if (metadata.summary) expect(store.messages.has(metadata.summary.throughMessageId)).toBe(true);
        expect(metadata.escalated === true, conversation.id).toBe(conversation.assistantId !== null && Boolean(triage) && !["conv-week-12", "conv-email-1"].includes(conversation.id));
      }

      // Mei waits, whatever the day. Nothing is left for the notifications pulse to raise.
      const late = [...store.responseTargets.values()].filter((target) => !target.doneAt && Date.parse(target.dueAt) < Date.now());
      expect(late.map((target) => target.id)).toContain("target-first_reply-conv-week-8");
      expect(new Set(late.map((target) => target.conversationId))).toEqual(new Set(["conv-week-8"]));
      for (const target of late) expect(store.responseTargetNotices.get(target.id)).toBe("missed");
      for (const run of store.httpFlowRuns.values()) expect(Date.parse(run.createdAt), run.id).toBeLessThanOrEqual(Date.now());
    } finally {
      vi.useRealTimers();
    }
  });
});
