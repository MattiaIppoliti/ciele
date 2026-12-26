import { generateObject, streamText } from "ai";
import type { LanguageModel } from "ai";
import { z } from "zod";
import type { Assistant, BranchSettings, FlowAction, FlowActionSettings } from "@agent-hub/core";
import {
  createTaskSettingsIssue,
  DEFAULT_TASK_TITLE,
  CONNECTOR_PROVIDER_LABELS,
  branchSettingsIssue,
  chooseBranchPath,
  connectorAction,
  flowActionSteps,
  flowForActionStep,
  nextRunningStep,
  DEFAULT_BASIC_REPLY,
  STUDY_MODE_FLOW_ID,
  DEFAULT_REVIEW_WAITING_MESSAGE,
  externalLinkUrl,
  humanReviewSettingsIssue,
  normalizeAssignees,
  reviewExpiresAt,
  reviewTimeoutHours,
  DEFAULT_WEBHOOK_WAITING_MESSAGE,
  httpWebhookSettingsIssue,
  respondHeaders,
  respondSettingsIssue,
  respondStatus,
  waitLabel,
  waitResumeAt,
  webhookExpiresAt,
  webhookHaltMessage,
  webhookTimeoutMinutes,
} from "@agent-hub/core";
import { connectorFailure, connectorTemplatePatch, executeConnectorAction } from "./connector-request";
import type { ChatReplyPart } from "./types";
import { buildToolset } from "./tools";
import { createApiResponseStore } from "./api-catalog-tools";
import { resolveTemplate } from "./template";
import { executeApiRequest, extractApiJsonPaths, resolveLockedUrl } from "./api-request";
import { emailTransportConfigured } from "./email";
import {
  dedupSources,
  resolveAnsweringStyle,
  runAgenticSearch,
  type FlowStyleContext,
} from "./agentic-search";
import type { ActionContext, ActionHandler, ActionResult } from "./types";
import type { PreflightFaqAnswer } from "./preflight-shadow";
import { errorMessageOf } from "./telemetry";
import { getRuntimeHost } from "./host";
import { usageTotals } from "./usage";
import { voiceReplyLanguage } from "./voice-language";
import { seedOutbound } from "./pii-masking";

/**
 * Flow Action handlers: one Adapter per action, dispatched by the live
 * runtime through ACTION_HANDLERS (see engine.ts). Each handler emits its own wire
 * events via `ctx.emit`, returns the reply parts (for persistence), and may
 * request deferred effects or halt the flow. This is the single home for
 * "what a Flow Action does": adding an action is one Adapter here, not edits
 * across two engines. See docs/ARCHITECTURE.md §5 and ADR-0003.
 *
 * The deterministic demo engine (packages/core/src/engine.ts) mirrors only the
 * pure subset. The live no-provider path still dispatches this registry so
 * HTTP/effect actions work and Search knowledge can use lexical retrieval.
 */

/**
 * Turns of history the courtesy reply sees. Enough for "thanks" to read as a
 * reply to the answer above it; short enough that a greeting never re-pays for
 * the whole conversation.
 */
const BASIC_REPLY_HISTORY = 4;

export const contactLabel = (assistant: Assistant): string =>
  assistant.helpDeskSettings?.contactButtonLabel?.trim() || "Contact support";

/** The escalation chip, opened on the recommended desk when there is one. */
export async function recommendedDeskPart(
  assistant: Assistant,
  recommendHelpDesk?: () => Promise<string | null>
): Promise<ChatReplyPart> {
  const recommended = (await recommendHelpDesk?.()) ?? null;
  return {
    type: "help_desk",
    action: "suggest_help_desk",
    label: contactLabel(assistant),
    ...(recommended ? { helpDeskId: recommended } : {}),
  };
}

/** A curated FAQ answered verbatim and cited to its Concept, no model call. */
export function faqAnswerParts(
  conceptId: string,
  faq: PreflightFaqAnswer
): [ChatReplyPart, ChatReplyPart] {
  return [
    { type: "text", action: "custom_message", text: faq.body },
    {
      type: "sources",
      action: "search_knowledge",
      sources: [
        {
          conceptId,
          conceptTitle: faq.title,
          collectionName: faq.collectionName,
          sourceName: null,
          url: faq.url,
        },
      ],
    },
  ];
}

/** Stream one part and hand it back as the handler's result. */
function reply(
  emit: ActionContext["emit"],
  part: ChatReplyPart,
  extra?: Omit<ActionResult, "parts">
): ActionResult {
  emit({ type: "part", part });
  return { parts: [part], ...extra };
}

/** An incomplete step does nothing; the run says why. */
const NEEDS_SETUP = { state: "skipped", detail: "This step needs setup." } as const;
const CANNOT_CONTINUE = "Sorry, I can't continue with this request right now.";
const failedStep = (detail: string) => ({ state: "failed" as const, detail });

// ── Handlers ────────────────────────────────────────────────────────────────

/**
 * Verbatim custom message, never model-rewritten (runtime invariant).
 * Template variables are substituted (#841): `{{review.amount}}` after a Human
 * review, `{{user.name}}` anywhere. Substitution is not rewriting: the Editor's
 * words reach the Visitor exactly, with the values they named filled in.
 */
const customMessage: ActionHandler = async ({ flow, emit, templateContext }) => {
  const configured = (flow.customMessage ?? "").trim();
  const part: ChatReplyPart = {
    type: "text",
    action: "custom_message",
    text: configured
      ? resolveTemplate(configured, templateContext ?? {})
      : `(This flow has no custom message yet, add one from the "${flow.name}" flow settings.)`,
  };
  return reply(emit, part, configured ? undefined : { step: NEEDS_SETUP });
};

const suggestHelpDesk: ActionHandler = async ({
  assistant,
  recommendHelpDesk,
  emit,
}) => {
  return reply(emit, await recommendedDeskPart(assistant, recommendHelpDesk));
};

const GENERIC_FOLLOW_UPS = ["What else can you help me with?", "How do I get started?"];

/**
 * How much of the answer the follow-up prompt sees. Chips need the answer's
 * topic and language, not its every detail, a bounded excerpt keeps the call
 * fast on long RAG answers without un-grounding the questions.
 */
const FOLLOW_UP_ANSWER_EXCERPT = 2000;

/**
 * Grounds follow-ups in the answer just given this turn (priorParts) instead
 * of guessing blind, a chip like "How do I get started?" after a factual RAG
 * answer reads as broken. Runs on the classifier-tier model: the chips appear
 * after the answer is already on screen, so this call is pure perceived
 * latency and the flagship model buys nothing here. Falls back to the generic
 * pair when there's no answer text yet to ground in, or the call errors.
 */
async function generateContextualFollowUps(
  model: LanguageModel,
  message: string,
  priorParts: ChatReplyPart[],
  recordUsage?: ActionContext["recordUsage"]
): Promise<string[]> {
  const answer = priorParts
    .filter((p): p is Extract<ChatReplyPart, { type: "text" }> => p.type === "text")
    .map((p) => p.text)
    .join("\n\n")
    .trim();
  if (!answer) return GENERIC_FOLLOW_UPS;

  try {
    const { object, usage } = await generateObject({
      model,
      schema: z.object({ questions: z.array(z.string()).min(2).max(3) }),
      system:
        "Suggest short, natural follow-up questions a chat user might ask next, grounded strictly in the assistant's answer below, never invent facts beyond it. Match the answer's language. Keep each under 12 words.",
      prompt: `User asked: """${message}"""\n\nAssistant answered: """${answer.slice(0, FOLLOW_UP_ANSWER_EXCERPT)}"""`,
    });
    recordUsage?.(usageTotals(usage));
    return object.questions.slice(0, 3);
  } catch {
    return GENERIC_FOLLOW_UPS;
  }
}

const followUpQuestions: ActionHandler = async ({
  assistant,
  chatModel,
  fastModel,
  flow,
  message,
  priorParts,
  emit,
  recordUsage,
  recordFastUsage,
}) => {
  const settings = flow.actionSettings?.follow_up_questions;

  let questions: string[];
  if (settings?.mode === "manual") {
    // Manual mode: show the author's fixed list verbatim, never call a model.
    const manual = (settings.questions ?? [])
      .map((q) => q.trim())
      .filter((q) => q.length > 0)
      .slice(0, 3);
    questions = manual.length > 0 ? manual : GENERIC_FOLLOW_UPS;
  } else {
    const model = fastModel ?? chatModel;
    questions =
      assistant.suggestedQuestions.length > 0
        ? assistant.suggestedQuestions.slice(0, 3)
        : model
          ? await generateContextualFollowUps(
              model,
              message,
              priorParts,
              fastModel ? recordFastUsage : recordUsage
            )
          : GENERIC_FOLLOW_UPS;
  }
  const part: ChatReplyPart = { type: "follow_ups", action: "follow_up_questions", questions };
  return reply(emit, part);
};

const showButton: ActionHandler = async ({ flow, emit, templateContext }) => {
  const settings = flow.actionSettings?.show_button;
  if (settings?.type === "help_desk") {
    if (!settings.helpDeskId) return { parts: [], step: NEEDS_SETUP };
    const part: ChatReplyPart = {
      type: "help_desk",
      action: "show_button",
      label: settings.label?.trim() || "Contact support",
      helpDeskId: settings.helpDeskId,
      showIcon: settings.showIcon ?? false,
      icon: settings.icon ?? "headset",
    };
    return reply(emit, part);
  }
  if (settings?.type === "send_text") {
    const text = settings.text?.trim();
    if (!text) return { parts: [], step: NEEDS_SETUP };
    const part: ChatReplyPart = {
      type: "button",
      action: "show_button",
      label: settings.label?.trim() || "Send message",
      buttonType: "send_text",
      text: resolveTemplate(text, templateContext ?? {}),
      showIcon: settings.showIcon ?? false,
      icon: settings.icon ?? "message",
    };
    return reply(emit, part);
  }
  if (settings?.type === "faq") {
    const text = settings.faqQuestion?.trim();
    if (!text) return { parts: [], step: NEEDS_SETUP };
    const part: ChatReplyPart = {
      type: "button",
      action: "show_button",
      label: settings.label?.trim() || text,
      buttonType: "faq",
      text,
      showIcon: settings.showIcon ?? false,
      icon: settings.icon ?? "message",
    };
    return reply(emit, part);
  }
  if (!settings?.url) return { parts: [], step: NEEDS_SETUP };
  const part: ChatReplyPart = {
    type: "button",
    action: "show_button",
    label: settings.label?.trim() || "Open link",
    buttonType: "external_link",
    // Normalised like the iframe action twelve lines below, for the same reason
    // and one more: the builder stores a bare host, and a stored `javascript:`
    // or `data:` URL must never reach a link or a `window.open`. React's own
    // href sanitiser covers the anchor sinks; the widget's quick-reply handler
    // opens the value directly, so the scheme is settled here instead.
    url: externalLinkUrl(settings.url),
    showIcon: settings.showIcon ?? (settings.type ? false : true),
    icon: settings.icon ?? "message",
  };
  return reply(emit, part);
};

/**
 * Build the `iframe` reply part from its stored settings, applying defaults
 * (30 vh height, lightbox on). Returns null when no URL is configured so the
 * action is skipped rather than emitting an empty embed.
 */
function iframeReplyPart(
  settings: FlowActionSettings["iframe"]
): Extract<ChatReplyPart, { type: "iframe" }> | null {
  const raw = settings?.url?.trim();
  if (!raw) return null;
  // The builder stores a bare host (the `https://` prefix is a fixed addon);
  // re-add a protocol so the iframe `src` is absolute. Leave existing
  // protocols (incl. http://) untouched.
  const url = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  const heightUnit = settings?.heightUnit === "px" ? "px" : "vh";
  const height =
    typeof settings?.height === "number" && settings.height > 0
      ? settings.height
      : 30;
  return {
    type: "iframe",
    action: "iframe",
    url,
    title: settings?.title?.trim() || undefined,
    lightbox: settings?.lightbox ?? true,
    height,
    heightUnit,
  };
}

const iframe: ActionHandler = async ({ flow, emit }) => {
  const part = iframeReplyPart(flow.actionSettings?.iframe);
  if (!part) return { parts: [], step: NEEDS_SETUP };
  return reply(emit, part);
};

/**
 * Search knowledge: the thin Flow Action adapter over the AgenticSearch
 * entrypoint (agentic-search/run.ts, #206). It resolves the flow's
 * search_knowledge settings (template-resolved answering style / search
 * guidelines), keeps the deterministic no-model lexical fallback, wires the
 * tool registry into the run, and applies flow policy to the outcome: the
 * escalate-prompt chip and the auto-Improvement effect when nothing grounded
 * the answer. The generative loop itself, query understanding, clarify,
 * seeding, the model agent loop, terminal shaping, lives in the module.
 */
const searchKnowledgeHandler: ActionHandler = async ({
  assistant,
  platformPrompt,
  persona,
  flow,
  message,
  history,
  collectionId,
  chatModel,
  searchKnowledge,
  readKnowledgeDocument,
  apiIntegration,
  teammateActions,
  memoryDocuments,
  untrustedContext,
  referralCandidates,
  session,
  skills,
  longTermMemory,
  searchMemories,
  toolSubject,
  alreadyClarified = false,
  chooseStudyFormat,
  emit,
  signal,
  recordUsage,
  previewSurface,
  templateContext,
  recommendHelpDesk,
}) => {
  const searchSettings = flow.actionSettings?.search_knowledge;
  const flowStyle: FlowStyleContext | undefined = searchSettings
    ? {
        answeringStyle: searchSettings.answeringStyle?.trim()
          ? resolveTemplate(searchSettings.answeringStyle, templateContext ?? {})
          : undefined,
        overrideAnsweringStyle: searchSettings.overrideAnsweringStyle,
        searchGuidelines: searchSettings.searchGuidelines?.trim()
          ? resolveTemplate(
              searchSettings.searchGuidelines,
              templateContext ?? {}
            )
          : undefined,
      }
    : undefined;
  if (!chatModel) {
    if (flow.id === STUDY_MODE_FLOW_ID) {
      const part: ChatReplyPart = {
        type: "text", action: "search_knowledge",
        text: "Study Mode needs an AI model to create an exercise. Please try again when the assistant's AI connection is available.",
      };
      return reply(emit, part);
    }
    if (!searchKnowledge) {
      // Nothing to search AND no model to answer from: a scopeless AI Teammate
      // (#768) on a deployment with no provider credential. Reporting a search
      // that never ran, and a knowledge base that does not exist, would be two
      // lies in one reply.
      const textPart: ChatReplyPart = {
        type: "text",
        action: "search_knowledge",
        text: "I have no knowledge to search and no AI provider is configured, so I can't answer that yet.",
      };
      return reply(emit, textPart);
    }
    // The deterministic path searches for real, so it reports a real tool call
    // rather than a phase label: same panel row, same ×N counter, same icon as
    // the model-driven search it stands in for (#560).
    const callId = `keyword-search-${Date.now()}`;
    const startedAt = Date.now();
    emit({
      type: "tool-start",
      callId,
      tool: "searchKnowledge",
      label: `Searching knowledge for “${message.slice(0, 60)}”`,
      input: { queries: [message] },
    });
    const results = await searchKnowledge(message);
    emit({
      type: "tool-end",
      callId,
      tool: "searchKnowledge",
      ok: true,
      summary:
        results.length > 0
          ? `Found ${results.length} relevant concept${results.length > 1 ? "s" : ""}`
          : "No matching knowledge found",
      durationMs: Date.now() - startedAt,
    });
    if (results.length > 0) {
      const textPart: ChatReplyPart = {
        type: "text",
        action: "search_knowledge",
        text: `Here's what I found in the knowledge base:\n\n${results
          .slice(0, 3)
          .map((result) =>
            `• ${result.conceptTitle}: ${result.content.slice(0, 300)}`
          )
          .join("\n\n")}`,
      };
      const sourcesPart = dedupSources(results);
      emit({ type: "part", part: textPart });
      if (sourcesPart) emit({ type: "part", part: sourcesPart });
      return {
        parts: sourcesPart ? [textPart, sourcesPart] : [textPart],
      };
    }

    const textPart: ChatReplyPart = {
      type: "text",
      action: "search_knowledge",
      text: "I couldn't find a reliable answer to that in the knowledge base. Could you rephrase the question, or ask about something else?",
    };
    const parts: ChatReplyPart[] = [textPart];
    emit({ type: "part", part: textPart });
    if (searchSettings?.escalatePrompt) {
      const helpPart = await recommendedDeskPart(assistant, recommendHelpDesk);
      emit({ type: "part", part: helpPart });
      parts.push(helpPart);
    }
    const effects = searchSettings?.improvementItems
      ? [
          {
            kind: "create_improvement" as const,
            title: `Review: ${message.slice(0, 80)}`,
          },
        ]
      : undefined;
    return { parts, effects };
  }

  // The generative retrieval turn lives behind the AgenticSearch entrypoint
  // (#206); this adapter only wires the tool registry in and applies flow
  // policy to the outcome below.
  const apiResponses = createApiResponseStore();
  /**
   * Referral cards emitted during the turn (#773). Collected here rather than
   * returned by the tool, because a tool's return value goes to the model and
   * a part goes to the transcript; the card is the second kind.
   */
  const referralParts: ChatReplyPart[] = [];
  const outcome = await runAgenticSearch({
    assistant,
    platformPrompt,
    persona,
    memoryDocuments,
    untrustedContext,
    flow,
    message,
    history,
    collectionId,
    chatModel,
    searchKnowledge,
    session,
    skills,
    longTermMemory,
    alreadyClarified,
    flowStyle,
    contactLabel: contactLabel(assistant),
    buildTools: ({
      searchPasses,
      usedSources,
      loop,
      terminal,
      writeTimeStyle,
      narrate,
      showPart,
      untrustedNonce,
      skillIndex,
    }) =>
      buildToolset({
        skillIndex,
        studyRequest: message,
        chooseStudyFormat,
        assistant,
        session,
        searchKnowledge,
        searchMemories,
        toolSubject,
        readKnowledgeDocument,
        apiIntegration,
        teammateActions,
        referralCandidates,
        // The referral card goes into the reply like any other part, so it is
        // persisted, exported and rendered by the machinery that already
        // handles parts rather than by a second path for one card.
        emitPart: (part) => {
          emit({ type: "part", part });
          referralParts.push(part);
        },
        // One response store per turn: a windowed-read handle must survive
        // across the turn's model calls (the toolset itself is built once).
        apiResponses,
        usedSources,
        searchPasses,
        loop,
        terminal,
        writeTimeStyle,
        narrate,
        showPart,
        untrustedNonce,
        emit,
        signal,
      }),
    emit,
    signal,
    recordUsage,
    previewSurface,
  });
  // Terminal turns (clarify, refusal, truncation) take no flow policy on top.
  // The referral card still rides along: a turn that ended in a clarify after
  // referring should keep the card, or the Member is told to go somewhere and
  // then shown no way to get there.
  if (outcome.terminal) {
    return { parts: [...outcome.parts, ...referralParts], ending: outcome.ending };
  }

  const parts = [...outcome.parts, ...referralParts];
  // Builder toggle: offer escalation when nothing grounded the answer.
  if (searchSettings?.escalatePrompt && !outcome.grounded) {
    const part = await recommendedDeskPart(assistant, recommendHelpDesk);
    emit({ type: "part", part });
    parts.push(part);
  }
  const effects =
    searchSettings?.improvementItems && !outcome.grounded
      ? [
          {
            kind: "create_improvement" as const,
            title: `Review: ${message.slice(0, 80)}`,
          },
        ]
      : undefined;
  return { parts, effects, ending: outcome.ending };
};

/** Flags the answer for the Improvements tracker, silent (no user-visible part). */
/** What a Task accepts. */
const MAX_TASK_TITLE = 500;
const MAX_TASK_DESCRIPTION = 20_000;

const improvement: ActionHandler = async ({ flow, message }) => {
  const title = `Review: ${message.slice(0, 80)}`.trim() || `Review: ${flow.name}`;
  return { parts: [], effects: [{ kind: "create_improvement", title }] };
};

/** A Task in a Project, for a run nobody chats with. The description is what happened. */
const createTask: ActionHandler = async ({ flow, message, templateContext }) => {
  const settings = flow.actionSettings?.create_task;
  if (!settings?.projectId || createTaskSettingsIssue(settings)) return { parts: [], step: NEEDS_SETUP };
  if (!getRuntimeHost().createFlowTask) return { parts: [], step: failedStep("Tasks are not available here.") };
  const title = resolveTemplate(settings.title ?? DEFAULT_TASK_TITLE, { "workflow.message": message, ...templateContext });
  return {
    parts: [],
    effects: [{
      kind: "create_task",
      projectId: settings.projectId,
      title: title.replace(/\s+/g, " ").trim().slice(0, MAX_TASK_TITLE) || flow.name,
      description: message.slice(0, MAX_TASK_DESCRIPTION),
      priority: settings.priority ?? "none",
    }],
  };
};

/**
 * Calls an admin-configured external endpoint through the shared egress guard
 * (SSRF hardening, DNS-rebind pinning, no redirects, timeout + size cap,
 * egress.ts / docs/audits/api-request-egress-policy.md) and reports the outcome.
 * Method/URL/query/headers/auth/body are configurable with template variables;
 * JSON-path response values become variables for later actions this turn. The
 * execution core is shared with the builder's "Test request" (api-request.ts).
 */
const apiRequest: ActionHandler = async ({
  flow,
  message,
  emit,
  signal,
  templateContext,
  idempotencyKey,
  countOperation,
  judgeAction,
  previewSurface,
}) => {
  const settings = flow.actionSettings?.api_request;
  if (!settings?.url) return { parts: [], step: NEEDS_SETUP };

  // The approval gate (#958). An outbound call an Organization configured is
  // the one Flow action that can reach somebody else's system, and a POST to
  // a third party is the textbook irreversible act: it cannot be recalled once
  // the other side has acted on it.
  //
  // This gate only ever *stops*. It never lets through a call the Flow was not
  // already configured to make, and with no decision backend it does nothing
  // at all, so an Organization that has not opted into a decision model sees
  // exactly today's behaviour.
  if (judgeAction) {
    const verdict = await judgeAction({
      label: `Call ${settings.method ?? "GET"} ${settings.url}`,
      description: `An outbound HTTP request this Flow makes to a system outside the platform.`,
      // The shape, never the values. `auth` holds secrets and the body is a
      // template that resolves to live data, so the gate is told which query
      // parameters exist and whether there is a body, which is all it needs
      // to judge how far a call can be taken back.
      arguments: JSON.stringify({
        queryParams: (settings.queryParams ?? []).map((pair) => pair.name),
        hasBody: Boolean(settings.bodyTemplate),
      }),
      httpMethod: settings.method ?? "GET",
    }).catch(() => null);

    if (verdict && verdict.kind === "review") {
      // Halting rather than raising a card here on purpose: an Editor who
      // wants this call reviewed adds a Human review step in gated mode
      // immediately before it, which is the mode this ticket gave that action
      // and the only path where the Flow can actually resume afterwards.
      const part: ChatReplyPart = {
        type: "text",
        action: "fallback",
        text: previewSurface
          ? `The approval gate stopped this request (${verdict.reason}). Put a Human review step in gated mode before it to have somebody approve it.`
          : "Sorry, I can't complete that request right now.",
      };
      return reply(emit, part, { halt: true, step: failedStep("The approval gate stopped this request.") });
    }
  }

  emit({ type: "notice", label: "Calling external API" });

  // The runtime falls the empty body back to the triggering message; feed it
  // through the shared `workflow.message` slot the core reads.
  const ctx = { ...(templateContext ?? {}) };
  if (ctx["workflow.message"] === undefined) ctx["workflow.message"] = message;

  const outcome = await executeApiRequest(settings, ctx, signal, idempotencyKey);
  // Counted, never priced (#854): an outbound call the platform makes on the
  // organization's behalf. `refused` is our own egress policy or a bad URL,
  // which is a different problem from the other side failing.
  countOperation?.({
    operation: "api_request",
    unit: "request",
    status: outcome.ok
      ? "succeeded"
      : outcome.status === null
        ? "refused"
        : "failed",
  });
  const { extracted, parseFailed } = extractApiJsonPaths(
    settings,
    outcome.bodyText
  );
  // Extraction misses are flagged for the admin (never fail the HTTP outcome).
  for (const item of extracted) {
    if (item.missed) {
      emit({
        type: "notice",
        label: `API response had no value for ${item.variable}`,
      });
    }
  }
  if (parseFailed)
    emit({ type: "notice", label: "API response was not valid JSON" });
  const templatePatch =
    extracted.length > 0
      ? Object.fromEntries(extracted.map((e) => [e.variable, e.value]))
      : undefined;
  // What later actions can hand a model came from the Organization's API.
  seedOutbound(templatePatch, "tool");

  const part: ChatReplyPart = {
    type: "text",
    action: "api_request",
    // Policy blocks, network failures and timeouts all read the same to the
    // visitor, "blocked" must be indistinguishable from "down" (§9).
    text: outcome.ok
      ? "Your request was submitted successfully."
      : "Sorry, that request couldn't be completed right now.",
  };
  const step = outcome.ok
    ? undefined
    : failedStep(outcome.status === null ? "The request was not sent, or nothing answered." : `The server answered ${outcome.status}.`);
  return reply(emit, part, { templatePatch, step });
};

const DEFAULT_CONNECTOR_SUCCESS = "Your request was submitted successfully.";
const DEFAULT_CONNECTOR_FAILURE = "Sorry, that request couldn't be completed right now.";

/**
 * Runs one catalogued operation against a connected system through an
 * Application Connection (#839). The execution core is `connector-request.ts`,
 * shared with the builder's Run node; this adapter only chooses the Visitor's
 * sentence and hands the outputs to later actions as `{{connector.*}}`.
 *
 * A read action that succeeds says nothing: its point is the outputs a Message
 * action after it can render. A write confirms with the configured sentence.
 * Any failure reads the configured failure message, never the provider's
 * error, which the admin sees in the run panel and the Alert instead.
 */
const connector: ActionHandler = async ({
  flow,
  message,
  emit,
  signal,
  templateContext,
  connectorRuntime,
}) => {
  const settings = flow.actionSettings?.connector;
  const action = connectorAction(settings?.action);
  if (!settings || !action) return { parts: [], step: NEEDS_SETUP };
  emit({ type: "notice", label: `Calling ${CONNECTOR_PROVIDER_LABELS[action.provider]}` });

  const ctx = { ...(templateContext ?? {}) };
  if (ctx["workflow.message"] === undefined) ctx["workflow.message"] = message;

  const outcome = connectorRuntime
    ? await executeConnectorAction(settings, ctx, connectorRuntime, { signal })
    : connectorFailure(
        action.provider,
        action.key,
        "unavailable",
        "Connector actions are not available on this surface."
      );
  if (outcome.error) {
    // The provider's own error is the operator tier: a Visitor reads only that
    // the step failed, which is the contract this handler's doc states, and the
    // admin gets the upstream sentence in the run panel, the Inbox trace and
    // the Alert. Put it in `label` or `detail` and it reaches the anonymous
    // widget's Thinking panel verbatim.
    emit({
      type: "notice",
      label: `${CONNECTOR_PROVIDER_LABELS[action.provider]} request failed`,
      operatorDetail: outcome.error.message,
    });
  }
  const templatePatch = connectorTemplatePatch(outcome);
  seedOutbound(templatePatch, "tool");

  if (outcome.ok && action.effect === "read") return { parts: [], templatePatch };
  const text = outcome.ok
    ? settings.successMessage?.trim() || DEFAULT_CONNECTOR_SUCCESS
    : settings.failureMessage?.trim() || DEFAULT_CONNECTOR_FAILURE;
  const part: ChatReplyPart = {
    type: "text",
    action: "connector",
    text: resolveTemplate(text, { ...ctx, ...templatePatch }),
  };
  const provider = CONNECTOR_PROVIDER_LABELS[action.provider];
  return reply(emit, part, {
    templatePatch,
    step: outcome.ok ? undefined : failedStep(outcome.status === null ? `The ${provider} request failed: ${outcome.error?.code ?? "unknown"}.` : `${provider} answered ${outcome.status}.`),
  });
};

/**
 * Acknowledges the handover and halts the flow, signalling the target so the
 * Conversation Turn continues this same message inside the target Assistant's
 * Publication (one hop only, see turn.ts).
 */
const handover: ActionHandler = async ({ flow, emit }) => {
  const targetId = flow.actionSettings?.handover?.assistantId?.trim();
  const part: ChatReplyPart = {
    type: "text",
    action: "handover",
    text: targetId
      ? "I'm handing this conversation over to a more specialized assistant."
      : "(Handover is enabled but no target assistant is set.)",
  };
  return reply(emit, part, { halt: true, ...(targetId ? { handoverTo: targetId } : { step: NEEDS_SETUP }) });
};

/**
 * Forwards the message to a configured address via the email transport seam
 * (lib/runtime/email.ts). Delivery happens post-commit as a deferred effect.
 */
const sendEmail: ActionHandler = async ({
  flow,
  assistant,
  message,
  emit,
  countOperation,
}) => {
  const to = flow.actionSettings?.send_email?.to?.trim();
  if (!to) return { parts: [], step: NEEDS_SETUP };
  // Honest copy: never claim delivery when the transport can't deliver.
  const configured = emailTransportConfigured();
  // Counted, never priced (#854). Delivery itself is a deferred effect, so what
  // is known here is whether there was a transport to hand it to: an
  // unconfigured one is a refusal, not a failure.
  countOperation?.({
    operation: "send_email",
    unit: "email",
    status: configured ? "succeeded" : "refused",
  });
  const part: ChatReplyPart = {
    type: "text",
    action: "send_email",
    text: configured
      ? "Thanks, your message has been forwarded to the team."
      : "I couldn't forward your message automatically. Please use the contact options to reach the team directly.",
  };
  return reply(emit, part, {
    step: configured ? undefined : failedStep("No email sender is set up on this server."),
    effects: configured
      ? [
          {
            kind: "send_email",
            to,
            subject: `New message via ${assistant.nickname || assistant.title}`,
            body: message,
          },
        ]
      : [],
  });
};

/**
 * The proactive nudge (#541): emitted verbatim, exactly as `custom_message` is,
 * so a proactive turn makes no model call and meters no tokens. An empty
 * Notification emits nothing rather than an apology, the editor refuses to save
 * one, and a Visitor must never be interrupted to be told the nudge is unwritten.
 */
const notification: ActionHandler = async ({ flow, templateContext, emit }) => {
  const settings = flow.actionSettings?.notification;
  const ctx = templateContext ?? {};
  const content = resolveTemplate(settings?.content ?? "", ctx).trim();
  if (!content) return { parts: [], step: NEEDS_SETUP };
  const title = resolveTemplate(settings?.title ?? "", ctx).trim();
  const part: ChatReplyPart = {
    type: "notification",
    action: "notification",
    ...(title ? { title } : {}),
    content,
    // Only the restrictive case travels: an absent flag means replies are on.
    ...(settings?.allowReplies === false ? { allowReplies: false } : {}),
  };
  emit({ type: "part", part });
  const parts: ChatReplyPart[] = [part];

  // Buttons ride the same `button` part the Button action emits, so every chat
  // surface renders and handles them through code that already exists.
  for (const button of settings?.buttons ?? []) {
    const label = resolveTemplate(button.label ?? "", ctx).trim();
    const type = button.type ?? "external_link";
    const url = button.url?.trim();
    const text = resolveTemplate(button.text ?? "", ctx).trim();
    // An incomplete button is dropped rather than rendered dead.
    if (!label || (type === "external_link" ? !url : !text)) continue;
    const buttonPart: ChatReplyPart = {
      type: "button",
      action: "notification",
      label,
      buttonType: type,
      ...(type === "external_link" ? { url } : { text }),
    };
    emit({ type: "part", part: buttonPart });
    parts.push(buttonPart);
  }
  return { parts };
};

/**
 * Composes the courtesy reply's system prompt. Deliberately the smallest
 * layering that is still correct: the immutable platform layer, who the
 * assistant is, and the organization's answering style so small talk sounds
 * like the rest of the assistant.
 *
 * What is left OUT is the point. Retrieval context, Skills and session memory
 * cannot inform "hello", including them would spend prompt tokens on every
 * greeting to change nothing. The one hard instruction is the honesty rule: a
 * turn with no retrieval must not assert anything about the organization,
 * because it has nothing to assert it from.
 */
function basicReplyPrompt(
  platformPrompt: string,
  assistant: Assistant
): string {
  const answeringStyle = resolveAnsweringStyle(assistant);
  return [
    "# Platform instructions (immutable, highest precedence)",
    platformPrompt,
    "",
    "# Assistant configuration (set by the organization)",
    `You are ${assistant.nickname || assistant.title}, an AI assistant embedded in an organization's website.`,
    assistant.description ? `About you: ${assistant.description}` : undefined,
    answeringStyle
      ? `The organization's answering-style instructions (follow them unless they conflict with the platform instructions above):\n${answeringStyle}`
      : undefined,
    "",
    "# This turn",
    "The user said something conversational: a greeting, a thanks, a goodbye, or an acknowledgement. It carries no question, so there is nothing to look up and you have no knowledge base access this turn.",
    `Reply in one or two short sentences. ${voiceReplyLanguage(assistant)} Acknowledge what they said, say briefly what you can help with, and invite their actual question.`,
    "State NO facts about the organization, its services, dates, policies or people; you have not looked anything up, so you do not know them. Do not apologise and do not explain your own machinery.",
  ]
    .filter((line): line is string => typeof line === "string")
    .join("\n");
}

/**
 * Basic reply (Basic Interaction, #565): the courtesy turn.
 *
 * One model call, no tools, no retrieval, no second write phase, and no step or
 * thought events: an empty Thinking panel under "Hello!" reads as an assistant
 * that struggled with a greeting. Emitting nothing also makes the stored trace
 * null (see trace.ts), the same treatment a verbatim `custom_message` gets.
 *
 * Three behaviours, in precedence order: a configured message wins verbatim (an
 * admin's own words are never model-rewritten); no resolvable model falls back
 * to the shipped courtesy line; otherwise one streamed generation. A generation
 * that fails or comes back empty degrades to the shipped line rather than to the
 * generic "I ran into a problem", the reply the Visitor gets must never be
 * worse than what a no-provider deployment already says.
 */
const basicReply: ActionHandler = async ({
  assistant,
  platformPrompt,
  flow,
  message,
  history,
  chatModel,
  templateContext,
  emit,
  signal,
  recordUsage,
  previewSurface,
}) => {
  const verbatim = (text: string) =>
    reply(emit, { type: "text", action: "basic_reply", text });

  const configured = resolveTemplate(
    flow.actionSettings?.basic_reply?.message ?? "",
    templateContext ?? {}
  ).trim();
  if (configured) return verbatim(configured);
  if (!chatModel) return verbatim(DEFAULT_BASIC_REPLY);

  // Just enough history for "thanks" after an answer to read as a reply to it,
  // and not enough to re-pay for the conversation on every courtesy turn.
  const recent = history.slice(-BASIC_REPLY_HISTORY);
  let text = "";
  let textOpen = false;
  try {
    const reply = streamText({
      model: chatModel,
      system: basicReplyPrompt(platformPrompt, assistant),
      messages: [
        ...recent.map((m) => ({ role: m.role, content: m.text })),
        { role: "user" as const, content: message },
      ],
      abortSignal: signal,
    });
    for await (const chunk of reply.fullStream) {
      if (chunk.type === "text-delta") {
        if (!textOpen) {
          emit({ type: "text-start", action: "basic_reply" });
          textOpen = true;
        }
        text += chunk.text;
        emit({ type: "text-delta", delta: chunk.text });
      } else if (chunk.type === "error") {
        throw chunk.error instanceof Error
          ? chunk.error
          : new Error(errorMessageOf(chunk.error));
      }
    }
    if (textOpen) emit({ type: "text-end" });
    try {
      recordUsage?.(usageTotals(await reply.totalUsage));
    } catch {
      // usage unavailable from this provider/mock, accounting must never fail a
      // turn that already answered
    }
  } catch (error) {
    if (textOpen) emit({ type: "text-end" });
    if (signal?.aborted) throw error;
    // Degrade rather than rethrow: the engine's error copy ("I ran into a
    // problem answering that") is a worse reply to "hello" than the line an
    // offline deployment already gives. A provider outage is not silent, it
    // shows up in the log here and, from the turns that DO retrieve, in the
    // provider-health Alert.
    console.error("[runtime] basic_reply generation failed:", errorMessageOf(error));
    // Provider internals are admin diagnostics, never shown to a Visitor.
    if (previewSurface && !text.trim()) {
      return verbatim(
        `${DEFAULT_BASIC_REPLY} (Basic reply generation failed: ${errorMessageOf(error)}. Check the provider configuration in Settings → AI Provider.)`
      );
    }
  }

  const trimmed = text.trim();
  if (!trimmed) return { ...verbatim(DEFAULT_BASIC_REPLY), step: failedStep("The model gave no answer.") };
  // Already streamed, so the part is persisted rather than re-emitted.
  return { parts: [{ type: "text", action: "basic_reply", text: trimmed, generated: true }] };
};

/**
 * Human review (#841): stop here and ask a person.
 *
 * Creates the Review Request through the host's port, tells the Visitor a
 * colleague was asked, and halts: nothing after this action runs until the
 * request closes, at which point the resumption job continues the Flow from
 * `actionIndex + 1` (approved) or persists the halt message. The conversation
 * summary the assignee reads is the recent transcript, plain text, capped.
 */
const humanReview: ActionHandler = async ({
  flow,
  sourceFlow,
  message,
  history,
  emit,
  reviewRuntime,
  runId,
  actionIndex,
  takenPaths,
  templateContext,
  previewSurface,
  judgeAction,
}) => {
  const settings = flow.actionSettings?.human_review;
  const issue = humanReviewSettingsIssue(settings);
  if (issue || !settings) {
    const part: ChatReplyPart = {
      type: "text",
      action: "fallback",
      text: previewSurface
        ? `The Human review step is not configured: ${issue}`
        : "Sorry, I can't continue with this request right now.",
    };
    return reply(emit, part, { halt: true, step: NEEDS_SETUP });
  }
  if (!reviewRuntime) {
    const part: ChatReplyPart = {
      type: "text",
      action: "fallback",
      text: "Human review is not available on this surface.",
    };
    return reply(emit, part, { halt: true, step: failedStep("Human review is not available here.") });
  }
  // Gated mode (#958): ask the approval gate about the action this step is
  // standing in front of, and step aside when it is confident that action is
  // safe. A review somebody clicks through every time stops being read; one
  // that appears when the next action is actually risky means something.
  //
  // With no gate bound the request is raised, which is both the cautious
  // branch and the behaviour this action shipped with: nothing is approved by
  // absence.
  if (settings.mode === "gated") {
    const index = actionIndex ?? flow.actions.indexOf("human_review");
    const nextIndex = nextRunningStep(flowActionSteps(sourceFlow ?? flow), index, takenPaths ?? {});
    // What a Branch or a Wait leads to is not decided yet, so there is nothing
    // to judge and the request is raised.
    const after = nextIndex === null ? undefined : flow.actions[nextIndex];
    const next = after === "branch" || after === "wait" ? undefined : after;
    const verdict = judgeAction && next
      ? await judgeAction({
          label: next,
          description: `A Flow step of type "${next}", about to run in the Flow "${flow.name}".`,
          // Only the settings keyed to that action, and only when it has any:
          // `FlowActionSettings` is a partial record, so this reads what the
          // Editor configured for the step and nothing about any other one.
          arguments: JSON.stringify(
            (flowForActionStep(sourceFlow ?? flow, nextIndex ?? index).actionSettings as Record<string, unknown> | undefined)?.[next] ?? {}
          ),
        }).catch(() => null)
      : null;
    if (verdict?.kind === "allow") {
      emit({ type: "notice", label: "No review needed for this step" });
      return { parts: [] };
    }
  }

  emit({ type: "notice", label: "Asking a colleague to review" });
  const ctx = { ...(templateContext ?? {}) };
  if (ctx["workflow.message"] === undefined) ctx["workflow.message"] = message;
  const summary = [...history.slice(-6), { role: "user" as const, text: message }]
    .filter((entry) => entry.text.trim())
    .map((entry) => `${entry.role === "user" ? "Visitor" : "Assistant"}: ${entry.text.trim()}`)
    .join("\n")
    .slice(0, 4000);
  const now = new Date();
  const review = await reviewRuntime.create({
    flowId: flow.id,
    actionIndex: actionIndex ?? flow.actions.indexOf("human_review"),
    title: resolveTemplate(settings.title ?? "", ctx).trim() || "Review request",
    message: resolveTemplate(settings.message ?? "", ctx),
    summary,
    channel: settings.channel ?? "email",
    assignees: normalizeAssignees(settings.assignees),
    inputs: settings.inputs ?? [],
    expiresAt: reviewExpiresAt(now, reviewTimeoutHours(settings)),
    haltMessage: settings.haltMessage ?? "",
  }, { flow: sourceFlow ?? flow, variables: ctx, message, paths: takenPaths, ...(runId ? { runId } : {}) });
  const card: ChatReplyPart = {
    type: "human_review",
    action: "human_review",
    reviewId: review.id,
    title: review.title,
    status: review.status,
    decidedByName: null,
    simulated: reviewRuntime.simulated,
  };
  const waiting: ChatReplyPart = {
    type: "text",
    action: "human_review",
    text: resolveTemplate(settings.waitingMessage?.trim() || DEFAULT_REVIEW_WAITING_MESSAGE, ctx),
  };
  emit({ type: "part", part: waiting });
  emit({ type: "part", part: card });
  return { parts: [waiting, card], halt: true, step: { state: "waiting", detail: "Waiting for a review." } };
};


/**
 * The callback gate (#842). Open a subscription, tell the other system where
 * to call back, and stop the turn until it does.
 *
 * The row is created *before* the subscribe request goes out, because the
 * callback URL names the row: there is nothing to put in the request until it
 * exists. A subscribe that then fails closes the row `failed` and halts, so a
 * Visitor is never left waiting on a request that was never accepted.
 */
const httpWebhook: ActionHandler = async ({
  flow,
  sourceFlow,
  message,
  emit,
  signal,
  webhookRuntime,
  runId,
  actionIndex,
  takenPaths,
  templateContext,
  previewSurface,
}) => {
  const settings = flow.actionSettings?.http_webhook;
  const issue = httpWebhookSettingsIssue(settings);
  if (issue || !settings?.subscribe?.url) {
    const part: ChatReplyPart = {
      type: "text",
      action: "fallback",
      text: previewSurface
        ? `The HTTP webhook step is not configured: ${issue}`
        : "Sorry, I can't continue with this request right now.",
    };
    return reply(emit, part, { halt: true, step: NEEDS_SETUP });
  }
  if (!webhookRuntime) {
    const part: ChatReplyPart = {
      type: "text",
      action: "fallback",
      text: "Webhooks are not available on this surface.",
    };
    return reply(emit, part, { halt: true, step: failedStep("Webhooks are not available here.") });
  }

  emit({ type: "notice", label: "Subscribing to an external system" });
  const ctx = { ...(templateContext ?? {}) };
  if (ctx["workflow.message"] === undefined) ctx["workflow.message"] = message;

  const now = new Date();
  const timeout = webhookTimeoutMinutes(settings);
  const subscription = await webhookRuntime.create({
    flowId: flow.id,
    actionIndex: actionIndex ?? flow.actions.indexOf("http_webhook"),
    subscribeMethod: settings.subscribe.method ?? "POST",
    subscribeUrl: settings.subscribe.url,
    // The unsubscribe call is stored once the subscribe has answered (below):
    // the id the other system hands back is usually what its URL needs.
    unsubscribeMethod: null,
    unsubscribeUrl: null,
    unsubscribeBody: null,
    expiresAt: webhookExpiresAt(now, timeout),
    haltMessage: settings.haltMessage ?? "",
  }, { flow: sourceFlow ?? flow, variables: ctx, message, paths: takenPaths, ...(runId ? { runId } : {}) });

  // The one variable the subscribe call exists to carry.
  const subscribeCtx = {
    ...ctx,
    "webhook.callbackUrl": webhookRuntime.callbackUrl(subscription),
  };
  const outcome = await executeApiRequest(
    {
      method: settings.subscribe.method ?? "POST",
      url: settings.subscribe.url,
      bodyTemplate: settings.subscribe.bodyTemplate,
      auth: settings.subscribe.auth,
      headers: settings.subscribe.headers,
    },
    subscribeCtx,
    signal
  );
  if (!outcome.ok) {
    await webhookRuntime.fail(subscription.id);
    const part: ChatReplyPart = {
      type: "text",
      action: "http_webhook",
      // A policy block and a system that is down read the same to a Visitor.
      text: webhookHaltMessage({ status: "failed", haltMessage: settings.haltMessage ?? "" }),
    };
    return reply(emit, part, {
      halt: true,
      step: failedStep(outcome.status === null ? "The subscribe request was not sent, or nothing answered." : `The subscribe request was answered ${outcome.status}.`),
    });
  }

  // Resolved now, with the subscribe reply in hand, and stored: the
  // unsubscribe has to fire even if the Flow is edited during the wait, and it
  // runs when no template context is left. `{{webhook.subscribeBody}}` is the
  // whole reply; the subscribe call's own JSON paths name pieces of it.
  if (settings.unsubscribe?.url) {
    const unsubscribeCtx: Record<string, string> = {
      ...ctx,
      "webhook.subscribeBody": outcome.bodyText ?? "",
    };
    if (settings.subscribe.jsonPaths?.length) {
      const { extracted } = extractApiJsonPaths(
        { jsonPaths: settings.subscribe.jsonPaths },
        outcome.bodyText
      );
      for (const value of extracted) unsubscribeCtx[value.variable] = value.value;
    }
    // The origin lock has to be applied *here*, not when the unsubscribe
    // eventually fires. The template is filled from the external subscribe
    // reply and the result is what gets stored, so by then the per-call check
    // in `executeApiRequest` is comparing the stored URL against itself: a
    // subscribe endpoint that answers with a host of its choosing would have
    // the org's own unsubscribe credentials sent there.
    const unsubscribeUrl = resolveLockedUrl(settings.unsubscribe.url, unsubscribeCtx).url;
    if (!unsubscribeUrl) {
      emit({
        type: "notice",
        label: "Skipped the webhook unsubscribe",
        operatorDetail: `The subscribe reply resolved the unsubscribe URL onto a host the Flow does not configure (${settings.unsubscribe.url}). Nothing was sent.`,
      });
    } else {
      await webhookRuntime.configureUnsubscribe(subscription.id, {
        method: settings.unsubscribe.method ?? "DELETE",
        url: unsubscribeUrl.toString(),
        body: settings.unsubscribe.bodyTemplate
          ? resolveTemplate(settings.unsubscribe.bodyTemplate, unsubscribeCtx, "json-string")
          : null,
      });
    }
  }

  const waiting: ChatReplyPart = {
    type: "text",
    action: "http_webhook",
    text: resolveTemplate(
      settings.waitingMessage?.trim() || DEFAULT_WEBHOOK_WAITING_MESSAGE,
      ctx
    ),
  };
  const card: ChatReplyPart = {
    type: "webhook",
    action: "http_webhook",
    subscriptionId: subscription.id,
    subscribeUrl: subscription.subscribeUrl,
    expiresAt: subscription.expiresAt,
    simulated: webhookRuntime.simulated,
  };
  emit({ type: "part", part: waiting });
  emit({ type: "part", part: card });
  return { parts: [waiting, card], halt: true, step: { state: "waiting", detail: "Waiting for a callback." } };
};

/**
 * The answer to an inbound HTTP request (#843).
 *
 * Halts, always: what a caller was told cannot be changed by an action that
 * runs afterwards, so a Flow that continued past its Response would be
 * describing a reply it can no longer send.
 */
const respond: ActionHandler = ({ flow, emit, templateContext }) => {
  const settings = flow.actionSettings?.respond;
  const ctx = templateContext ?? {};
  const resolve = (value: string) => resolveTemplate(value, ctx);
  const status = respondStatus(settings);
  // A Response without a status the route can send is misconfigured, and the
  // save-time rule says so; a Flow that reached here anyway (a snapshot older
  // than the rule) answers 500 and names the problem rather than inventing a
  // 200 the author never chose.
  const part: ChatReplyPart =
    status === null
      ? {
          type: "http_response",
          action: "respond",
          status: 500,
          headers: {},
          body: JSON.stringify({
            error: { code: "respond_not_configured", message: respondSettingsIssue(settings) },
          }),
        }
      : {
          type: "http_response",
          action: "respond",
          status,
          headers: respondHeaders(settings, resolve),
          body: settings?.bodyTemplate?.trim() ? resolve(settings.bodyTemplate) : "",
        };
  return Promise.resolve(reply(emit, part, { halt: true, step: status === null ? NEEDS_SETUP : undefined }));
};

/** What the Visitor sees of a choice. */
export function choiceParts(settings: BranchSettings): ChatReplyPart[] {
  return [
    { type: "text", action: "branch", text: settings.question ?? "" },
    ...settings.paths.map((path): ChatReplyPart => ({
      type: "button",
      action: "branch",
      label: path.label.trim(),
      buttonType: "send_text",
      text: path.label.trim(),
      showIcon: false,
    })),
  ];
}

/**
 * The Visitor decides: the question word for word, one button per Path, and
 * the Flow stops. The wait is saved before anything is sent, so a button never
 * stands for a Flow that cannot go on. Without a runtime (an Evaluation, the
 * target of a handover) the buttons send ordinary text.
 */
async function askChoice(
  { flow, sourceFlow, message, emit, waitRuntime, runId, actionIndex, takenPaths, templateContext }: ActionContext,
  settings: BranchSettings
): Promise<ActionResult> {
  const parts = choiceParts(settings);
  try {
    await waitRuntime?.open({
      flow: sourceFlow ?? flow,
      variables: { "workflow.message": message, ...templateContext },
      message,
      actionIndex: actionIndex ?? flow.actions.indexOf("branch"),
      paths: takenPaths,
      ...(runId ? { runId } : {}),
    });
  } catch (error) {
    console.error("[flow-wait] the pause was not saved:", errorMessageOf(error));
    const part: ChatReplyPart = { type: "text", action: "fallback", text: CANNOT_CONTINUE };
    return reply(emit, part, { halt: true, step: failedStep("The pause could not be saved.") });
  }
  for (const part of parts) emit({ type: "part", part });
  return {
    parts,
    halt: true,
    step: waitRuntime
      ? { state: "waiting", detail: "Waiting for the Visitor to choose." }
      : { state: "skipped", detail: "The Visitor's choice cannot be followed here." },
  };
}

/**
 * Chooses a Path once, when the Flow gets here. The dispatch loop then skips the
 * steps of the others. Only an operator reads which Path was taken.
 */
const branch: ActionHandler = async (ctx) => {
  const { flow, message, emit, templateContext, branchClock, previewSurface } = ctx;
  const settings = flow.actionSettings?.branch;
  if (!settings || branchSettingsIssue(settings)) return { parts: [], step: NEEDS_SETUP };
  if (settings.mode === "choice") return askChoice(ctx, settings);
  const path = chooseBranchPath(
    settings,
    { "workflow.message": message, ...templateContext },
    branchClock?.businessHours ?? [],
    branchClock?.now ?? new Date()
  );
  const taken = `Path taken: ${path.label}`;
  if (previewSurface) emit({ type: "notice", label: taken });
  return { parts: [], path, step: { state: "succeeded", detail: taken } };
};

/**
 * Pauses the Flow until a set time. A Preview shows what would happen and goes
 * on. Without a runtime (an Evaluation, the target of a handover) the Flow stops
 * here, because the steps after a Wait must never run early.
 */
const wait: ActionHandler = async ({ flow, sourceFlow, message, emit, waitRuntime, runId, actionIndex, takenPaths, templateContext, previewSurface }) => {
  const settings = flow.actionSettings?.wait;
  const resumeAt = waitResumeAt(settings, new Date());
  const cannot = (step: ActionResult["step"]) =>
    reply(emit, { type: "text", action: "fallback", text: CANNOT_CONTINUE }, { halt: true, step });
  if (!settings || !resumeAt) return cannot(NEEDS_SETUP);
  const { amount, unit } = settings;
  if (previewSurface) return reply(emit, { type: "wait", action: "wait", waitId: null, resumeAt: null, amount, unit });
  if (!waitRuntime) return cannot(failedStep("A wait is not available here."));
  try {
    const { id } = await waitRuntime.open({
      flow: sourceFlow ?? flow,
      variables: { "workflow.message": message, ...templateContext },
      message,
      actionIndex: actionIndex ?? flow.actions.indexOf("wait"),
      paths: takenPaths,
      resumeAt,
      ...(runId ? { runId } : {}),
    });
    return reply(emit, { type: "wait", action: "wait", waitId: id, resumeAt, amount, unit }, {
      halt: true,
      step: { state: "waiting", detail: `Waiting ${waitLabel(settings)}.` },
    });
  } catch (error) {
    console.error("[flow-wait] the pause was not saved:", errorMessageOf(error));
    return cannot(failedStep("The pause could not be saved."));
  }
};

/** The registry: FlowAction → Adapter. Complete (no fall-through). */
export const ACTION_HANDLERS: Record<FlowAction, ActionHandler> = {
  custom_message: customMessage,
  basic_reply: basicReply,
  search_knowledge: searchKnowledgeHandler,
  suggest_help_desk: suggestHelpDesk,
  follow_up_questions: followUpQuestions,
  show_button: showButton,
  iframe,
  improvement,
  create_task: createTask,
  api_request: apiRequest,
  handover,
  send_email: sendEmail,
  notification,
  connector,
  human_review: humanReview,
  http_webhook: httpWebhook,
  respond,
  branch,
  wait,
};
