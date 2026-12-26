import { afterAll, beforeAll, expect, it } from "vitest";
import type { InboxConversation, InsightsMessage } from "@agent-hub/core";
import { colorizeOverview, computeInsightsOverview } from "@agent-hub/core";
import {
  ASSISTANTS,
  CHANNELS,
  FILTER_CASES,
  fixtureConversations,
  fixtureMessages,
  fixtureResponseTargets,
} from "@agent-hub/core/testing";
import {
  createInsightsHarness,
  type InsightsHarness,
  type InsightsSeed,
} from "./insights-harness";

/**
 * Insights TS↔SQL parity (PRD #270, slice #273): the first case that runs the
 * REAL `get_insights_overview` (via the PGlite harness) over the same fixtures
 * as the pure TS oracle and asserts they agree. Colors are normalized on both
 * sides (via colorizeOverview) so the diff is KPI content, not palette.
 *
 * Slice #273 covers the one daily / no-filter case (the tracer bullet). The
 * full matrix and any drift reconciliation are #274.
 */

const ORG = "00000000-0000-0000-0000-000000000001";

/** Map the shared TS fixtures onto the harness's DB-row seed. Each channel
 *  (OrgWebsiteSource) becomes a website Source in the org's Collection, linked
 *  to the Assistant that answers from it (#733). */
function seedFor(
  conversations: InboxConversation[],
  messages: InsightsMessage[]
): InsightsSeed {
  return {
    organizationId: ORG,
    assistants: ASSISTANTS.map((a) => ({ id: a.id, title: a.title })),
    sources: CHANNELS.map((ch) => ({
      id: ch.id,
      name: ch.name,
      url: ch.url,
      assistantId: ch.assistantId,
    })),
    conversations: conversations.map((c) => ({
      id: c.id,
      assistantId: c.assistantId,
      teammateId: c.teammateId,
      subjectType: c.subjectType,
      subjectId: c.subjectId,
      createdAt: c.createdAt,
      metadata: c.metadata,
    })),
    messages: messages.map((m) => ({
      conversationId: m.conversationId,
      role: m.role,
      feedback: m.feedback,
      createdAt: m.createdAt,
      // Seeded as real notification parts, so the SQL derives the flag itself
      // rather than being handed the oracle's answer (#546).
      proactive: m.proactive === true,
    })),
    responseTargets: responseTargets.filter((t) => conversations.some((c) => c.id === t.conversationId)),
  };
}

let harness: InsightsHarness;
const conversations = fixtureConversations();
const messages = fixtureMessages(conversations);
const responseTargets = fixtureResponseTargets(conversations);

// Generous timeout like db-contract.suite.ts: the harness boots PGlite and
// applies every migration, and parallel suites' boots contend for I/O.
beforeAll(async () => {
  harness = await createInsightsHarness();
}, 120_000);
afterAll(async () => {
  await harness?.close();
});

it.each(FILTER_CASES.map((f, i) => [i, f] as const))(
  "case %i: real SQL matches the TS oracle (%o)",
  async (_i, filter) => {
    const expected = colorizeOverview(
      computeInsightsOverview(conversations, messages, ASSISTANTS, CHANNELS, filter, responseTargets)
    );
    const actual = await harness.run(seedFor(conversations, messages), filter);
    expect(actual).toEqual(expected);
    if (_i === 0) {
      expect(actual.stats).toMatchObject({ firstReplyTargets: 3, firstReplyTargetsMet: 1, firstReplyOnTime: 33, solveTargets: 2, solveTargetsMet: 1, solvedOnTime: 50 });
    }
  },
  30000
);

/**
 * Teammate traffic is not Visitor traffic (#764, #768). The exclusion is not a
 * new rule: a Teammate Conversation is member-subject, and Insights has dropped
 * member subjects since #668. What this pins is that both halves still agree
 * once such a Conversation can exist at all, the oracle by subject type and the
 * SQL by the same condition inside `get_insights_overview`.
 */
it(
  "leaves internal Teammate chat out of the Visitor population, in SQL and in the oracle",
  async () => {
    const filter = FILTER_CASES[0];
    const internal: InboxConversation = {
      ...conversations[0],
      id: "c-teammate",
      assistantId: null,
      teammateId: "tm-parity",
      subjectType: "member",
      subjectId: "member-1",
      assistantTitle: "",
      collectionName: null,
      metadata: {},
      createdAt: "2026-06-15T09:00:00.000Z",
      updatedAt: "2026-06-15T09:00:00.000Z",
    };
    const internalMessages: InsightsMessage[] = [
      {
        ...messages[0],
        conversationId: internal.id,
        role: "user",
        createdAt: internal.createdAt,
      },
      {
        ...messages[0],
        conversationId: internal.id,
        role: "assistant",
        createdAt: internal.createdAt,
      },
    ];

    const withInternal = [...conversations, internal];
    const withInternalMessages = [...messages, ...internalMessages];

    const expected = colorizeOverview(
      computeInsightsOverview(
        withInternal,
        withInternalMessages,
        ASSISTANTS,
        CHANNELS,
        filter,
        responseTargets
      )
    );
    const actual = await harness.run(
      {
        ...seedFor(withInternal, withInternalMessages),
        teammates: [{ id: "tm-parity", name: "Nora" }],
      },
      filter
    );
    expect(actual).toEqual(expected);

    // And the exclusion is real, not two implementations agreeing on a wrong
    // number: the same run without the internal Conversation reports the same
    // KPIs.
    const withoutInternal = await harness.run(
      seedFor(conversations, messages),
      filter
    );
    expect(actual.stats).toEqual(withoutInternal.stats);
  },
  30000
);

/**
 * A Member's reply to a held Conversation is not an AI answer (#1082), and
 * neither is the "joined the conversation" line. Both halves filter on
 * role = 'assistant', so the new roles fall out by construction; this pins
 * that they still agree and that the AI answer count does not move. The added
 * rows reuse an existing message's timestamp, so the conversation-time stat
 * stays comparable and any difference is the role, not the clock.
 */
it(
  "keeps operator replies and system lines out of the AI answer counts, in SQL and in the oracle",
  async () => {
    const filter = FILTER_CASES[0];
    const anchor = messages.find((message) => message.role === "assistant")!;
    const operatorMessages: InsightsMessage[] = [
      { ...anchor, role: "system", feedback: 0, proactive: false },
      { ...anchor, role: "operator", feedback: 0, proactive: false },
      { ...anchor, role: "operator", feedback: 0, proactive: false },
    ];
    const withOperator = [...messages, ...operatorMessages];

    const expected = colorizeOverview(
      computeInsightsOverview(conversations, withOperator, ASSISTANTS, CHANNELS, filter, responseTargets)
    );
    const actual = await harness.run(seedFor(conversations, withOperator), filter);
    expect(actual).toEqual(expected);

    const withoutOperator = await harness.run(seedFor(conversations, messages), filter);
    expect(actual.stats).toEqual(withoutOperator.stats);
  },
  30000
);
