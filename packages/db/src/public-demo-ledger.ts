import type { AiUsageInput, Flow, RuntimeEventInput, StoredMessage, UsageSurface } from "@agent-hub/core";

import type { MockStore } from "./mock";
import { HISTORY_DAYS, TEAMMATES_DAYS, seededRandom } from "./public-demo-history";

/**
 * What the public demo's activity cost and how it went: AI usage, finished
 * turns, answer verdicts, crawls and availability checks.
 *
 * **Counted, not invented.** Every widget turn here is an answer a visitor of
 * the demo can open in the Inbox, so the number of answers on Insights, the
 * turns on Observability and the euros on Costs and Usage agree. Only the
 * colleagues' own Teammate chats and Previews have no Conversation to open:
 * those are private to the Member who had them.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
export function seedPublicDemoLedger(store: MockStore, org: string, assistants: { support: string; team: string }): void {
  // The generic demo's rows: one call of 196,400 tokens and a crawl of 320 pages.
  store.aiUsage.length = 0;
  store.runtimeEvents.length = 0;

  const random = seededRandom(0x2f6e2b1);
  const between = (lo: number, hi: number) => Math.round(lo + random() * (hi - lo));
  const now = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString();

  type Spend = Pick<AiUsageInput, "stage" | "provider" | "modelId" | "inputTokens" | "outputTokens">;
  type Where = Pick<AiUsageInput, "assistantId" | "spenders" | "conversationId" | "messageId"> & { surface: UsageSurface | null; createdAt: string };
  // Acme pays Google with its own key; the routing and reranking models are the platform's.
  const spend = (where: Where, row: Spend) =>
    store.aiUsage.push({ organizationId: org, credentialKind: row.provider === "google" ? "api_key" : "platform", ...where, ...row });
  const turn = (row: Pick<RuntimeEventInput, "assistantId" | "surface" | "flowName" | "durationMs" | "toolCalls" | "conversationId" | "messageId"> & { createdAt: string }, error?: string) =>
    store.runtimeEvents.push({ organizationId: org, kind: "chat_turn", status: error ? "failed" : "succeeded", errorClass: error ?? null, outcome: error ? null : "answered", ...row });

  /** One question to an Assistant that searched the knowledge and answered. */
  const answered = (where: Where) => {
    spend(where, { stage: "decide", provider: "typesafe", modelId: "typesafe-ai/jev", inputTokens: between(450, 700), outputTokens: between(40, 90) });
    spend(where, { stage: "embed", provider: "google", modelId: "gemini-embedding-001", inputTokens: between(12, 40), outputTokens: 0 });
    spend(where, { stage: "rerank", provider: "voyage", modelId: "voyage/rerank-2.5", inputTokens: between(1_800, 3_600), outputTokens: 0 });
    spend(where, { stage: "generate", provider: "google", modelId: "gemini-3.5-flash", inputTokens: between(3_200, 7_400), outputTokens: between(150, 420) });
  };

  // What visitors asked.
  const runs = new Map([...store.httpFlowRuns.values()].map((run) => [run.id, run]));
  for (const message of store.messages.values()) {
    const conversation = store.conversations.get(message.conversationId);
    // A Wait's second message and an email are not turns of their own.
    if (message.role !== "assistant" || !conversation?.assistantId || !message.flowId || message.id.endsWith("-w")) continue;
    const at = Date.parse(message.createdAt);
    const searched = message.trace !== null;
    const where: Where = {
      assistantId: conversation.assistantId, conversationId: conversation.id, messageId: message.id, surface: "widget",
      spenders: { flowId: message.flowId }, createdAt: message.createdAt,
    };
    turn({
      assistantId: conversation.assistantId, conversationId: conversation.id, messageId: message.id, surface: "widget", flowName: message.flowName,
      durationMs: runs.get(`run-${message.id}`)?.durationMs ?? turnMs(random(), searched), toolCalls: searched ? between(1, 2) : 0, createdAt: message.createdAt,
    });
    if (!searched) continue;
    answered(where);
    // The verifier reads about half of the answers, within the hour.
    if (random() < 0.5 && at + HOUR < now) {
      verdict(store, org, conversation.assistantId, message, iso(at + between(5, 55) * 60_000));
      spend(where, { stage: "verify", provider: "google", modelId: "gemini-2.5-flash-lite", inputTokens: between(1_500, 3_000), outputTokens: between(20, 60) });
    }
  }

  // What the demo's visitor can open: their own Teammate chats and the group chats.
  const teammateTurn = (createdAt: string, surface: "teammate" | "channel" | "routine", spenders: NonNullable<AiUsageInput["spenders"]>, error?: string) => {
    turn({ assistantId: null, surface: "teammate", durationMs: Math.round(2_600 + random() * 5_200), toolCalls: between(1, 3), createdAt }, error);
    if (error) return;
    spend({ assistantId: null, surface, spenders, createdAt }, { stage: "generate", provider: "google", modelId: "gemini-3.5-flash", inputTokens: between(8_000, 19_000), outputTokens: between(350, 1_300) });
  };
  for (const message of store.messages.values()) {
    const conversation = store.conversations.get(message.conversationId);
    if (message.role === "assistant" && conversation?.teammateId) {
      teammateTurn(message.createdAt, "teammate", { teammateId: conversation.teammateId, memberId: conversation.subjectId });
    }
  }
  for (const message of store.channelMessages.values()) {
    if (message.authorType !== "teammate") continue;
    const asked = message.chainId ? store.channelMessages.get(message.chainId) : null;
    teammateTurn(message.createdAt, "channel", { teammateId: message.authorTeammateId, memberId: asked?.authorUserId ?? null });
  }

  // What the rest of the team did, day by day.
  const colleagues = ["u-martina", "u-andrea", "u-valeria", "u-marco"];
  const teammates = ["tm-nora", "tm-leo", "tm-iris"];
  const flows = [...store.flows.values()].filter((flow: Flow) => flow.assistantId === assistants.support && flow.trigger === "message");
  const midnight = Math.floor(now / DAY) * DAY;
  for (let back = HISTORY_DAYS - 1; back >= 0; back -= 1) {
    const day = midnight - back * DAY;
    const weekday = new Date(day).getUTCDay();
    const working = weekday !== 0 && weekday !== 6;
    const at = () => day + between(8 * 60, 17 * 60) * 60_000;
    const past = (ms: number) => ms < now;

    if (back < TEAMMATES_DAYS) {
      // Colleagues get used to them: about one question a day at first, five now.
      const questions = working ? between(1, 2) + Math.round(((TEAMMATES_DAYS - back) / TEAMMATES_DAYS) * between(1, 4)) : 0;
      for (let i = 0; i < questions; i += 1) {
        const ms = at();
        const memberId = colleagues[between(0, colleagues.length - 1)]!;
        const teammateId = teammates[between(0, teammates.length - 1)]!;
        if (past(ms)) teammateTurn(iso(ms), "teammate", { memberId, teammateId }, random() < 0.015 ? "provider_timeout" : undefined);
      }
    }
    for (const routine of store.teammateRoutines.values()) {
      const ms = day + routine.hour * HOUR + 60_000;
      const due = routine.cadence === "daily" || weekday === 1;
      if (due && past(ms) && ms >= Date.parse(routine.createdAt)) {
        teammateTurn(iso(ms), "routine", { teammateId: routine.teammateId, routineId: routine.id, memberId: routine.createdBy });
      }
    }

    // Somebody tries a change in the Preview now and then. The team's own Assistant is new.
    const previews = working ? between(0, 2) : 0;
    for (let i = 0; i < previews; i += 1) {
      const ms = at();
      if (!past(ms)) continue;
      const team = back < 8 && random() < 0.6;
      const assistantId = team ? assistants.team : assistants.support;
      const flowName = team ? "Default behavior" : flows[between(0, flows.length - 1)]!.name;
      const error = random() < 0.06 ? (random() < 0.6 ? "provider_timeout" : "rate_limited") : undefined;
      turn({ assistantId, surface: "preview", flowName: error ? null : flowName, durationMs: error ? 12_000 : turnMs(random(), true), toolCalls: error ? 0 : 1, createdAt: iso(ms) }, error);
      if (!error) answered({ assistantId, surface: "preview", spenders: { memberId: colleagues[i % 2 === 0 ? 0 : 1] }, createdAt: iso(ms) });
    }
  }

  // The help center is read again every week. The last crawl is the one the Alert is about.
  for (let hours = 30, week = 0; hours < HISTORY_DAYS * 24; hours += 168, week += 1) {
    const createdAt = iso(now - hours * HOUR);
    const pageCount = week === 0 ? 6 : 8;
    store.runtimeEvents.push({ organizationId: org, assistantId: assistants.support, kind: "crawl", status: "succeeded", crawlerProvider: "crawl4ai", pageCount, durationMs: between(21_000, 48_000), createdAt });
    spend({ assistantId: assistants.support, surface: "ingestion", createdAt }, { stage: "embed", provider: "google", modelId: "gemini-embedding-001", inputTokens: pageCount * between(240, 420), outputTokens: 0 });
  }
  for (const run of store.evaluationRuns.values()) {
    for (const result of run.results) {
      spend({ assistantId: run.assistantId, surface: "scheduled", createdAt: run.createdAt }, {
        stage: "evaluation", provider: "google", modelId: result.candidate.modelId, inputTokens: result.inputTokens, outputTokens: result.outputTokens,
      });
    }
  }

  seedAvailability(store, org, now);
}

/** A turn's duration from a random share: most take two to four seconds, a few much longer. */
const turnMs = (share: number, searched: boolean) => Math.round((searched ? 2_100 : 650) * Math.exp((share - 0.35) * 1.3));

/** The verifier agrees with the visitors: a thumbs down is an answer its Sources do not hold. */
function verdict(store: MockStore, org: string, assistantId: string, message: StoredMessage, createdAt: string) {
  const pass = message.feedback !== -1;
  store.answerVerdicts.set(message.id, {
    messageId: message.id, organizationId: org, assistantId, flowId: null, verdict: pass ? "pass" : "fail",
    reason: pass ? "Supported by the cited sources." : "The cited source does not cover what the customer asked.",
    modelId: "gemini-2.5-flash-lite", createdAt,
  });
}

/**
 * Every published Assistant is checked from outside. One check an hour for the
 * days gone by, and one every five minutes for the twelve hours this store may
 * live, because only a check of the last ten minutes says "up now"; the read
 * leaves out the ones still to come.
 */
function seedAvailability(store: MockStore, org: string, now: number) {
  const STEP = 5 * 60_000;
  const start = Math.floor(now / STEP) * STEP;
  for (const assistant of store.assistants.values()) {
    const since = Math.min(90 * 24, (now - Date.parse(assistant.createdAt)) / HOUR);
    const add = (ms: number, slow: boolean) =>
      store.availabilityChecks.set(`${assistant.id}:${ms / STEP}`, {
        assistantId: assistant.id, organizationId: org, checkedAt: new Date(ms).toISOString(),
        status: slow ? "degraded" : "up", latencyMs: slow ? 3_400 : 180 + ((ms / STEP) % 90), issue: slow ? "slow_response" : null,
      });
    // Two slow hours, three weeks ago.
    for (let hour = Math.floor(since); hour >= 1; hour -= 1) add(start - hour * HOUR, hour === 509 || hour === 510);
    for (let step = 0; step <= 12 * 13; step += 1) add(start + step * STEP, false);
  }
}
