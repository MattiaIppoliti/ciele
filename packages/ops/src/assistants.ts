import { z } from "zod";
import { allowedModelsSchema, modelSourceSchema } from "./model-allow-list";
import type {
  Assistant,
  AssistantGuardrail,
  AssistantPatch,
  FlowInput,
  HelpDeskSettings,
  Provider,
  QuickReplyButton,
} from "@agent-hub/core";
import {
  EVALUATION_STAGES,
  FRAME_ANCESTORS_MAX_CHARS,
  GUARDRAIL_TYPES,
  darkenForWhiteText,
  externalLinkUrl,
  guardrailListProblem,
  normalizeAllowedDomains,
  sortFlows,
  widgetFrameAncestors,
} from "@agent-hub/core";
import { OperationError, defineOperation } from "./operation";
import { moveToTrash } from "./trash";

/**
 * The Assistants domain (#620): the first extraction from the web app's
 * server actions, and the pattern every later domain follows: the action and
 * the /api/v1 route both call these, so behavior can't drift between the two
 * surfaces.
 */

/**
 * Scalars are validated for real; structured config fields (quick replies,
 * style, help-desk settings, tools) are shape-trusted via z.custom; they are
 * editor-authored configuration whose deep validation lives with the editors
 * that build them, and tightening one later is additive here.
 */
export const assistantPatchSchema = z
  .object({
    title: z.string().min(1).max(200),
    nickname: z.string().max(200),
    description: z.string().max(500),
    avatarUrl: z.string(),
    welcomeMessage: z.string().max(10000),
    aiDisclaimer: z.string().max(1000),
    suggestedQuestions: z.array(z.string().max(500)).max(50),
    // Shape-trusted like the other structured config, with one exception: an
    // `external_link` quick reply's URL is opened by the widget with
    // `window.open`, so its scheme is normalised here rather than trusted. A
    // stored `javascript:` value would otherwise reach that call directly, with
    // no framework sanitiser in between (the Flow `show_button` action applies
    // the same rule at render time).
    quickReplies: z
      .custom<QuickReplyButton[]>(Array.isArray)
      .transform((buttons) =>
        buttons.map((button) =>
          button.type === "external_link" && button.url
            ? { ...button, url: externalLinkUrl(button.url) }
            : button
        )
      ),
    answeringStyle: z.string().max(10000),
    simplifiedThinking: z.boolean(),
    chatLauncherEnabled: z.boolean(),
    modelProvider: z.custom<Provider>((v) => typeof v === "string"),
    modelId: z.string().max(200),
    modelSource: modelSourceSchema,
    allowedModels: allowedModelsSchema,
    attachmentsEnabled: z.boolean(),
    satisfactionSurvey: z.boolean(),
    voice: z.object({
      enabled: z.boolean(),
      transcription: z.object({
        provider: z.enum(["google", "openai", "elevenlabs"]),
        modelId: z.string().max(200).regex(/^[a-zA-Z0-9._-]*$/),
      }),
      speech: z.object({
        provider: z.enum(["google", "openai", "elevenlabs"]),
        modelId: z.string().max(200).regex(/^[a-zA-Z0-9._-]*$/),
      }),
      voiceId: z.string().max(200).regex(/^[a-zA-Z0-9._-]*$/),
      inputLanguage: z.enum(["auto", "en", "it", "es", "fr", "de", "pt"]).optional(),
      outputLanguage: z.enum(["auto", "en", "it", "es", "fr", "de", "pt"]).optional(),
      voiceLanguages: z.record(
        z.string().regex(/^(google|openai|elevenlabs):[a-zA-Z0-9._-]{1,200}$/),
        z.enum(["auto", "en", "it", "es", "fr", "de", "pt"]),
      ).refine((languages) => Object.keys(languages).length <= 100, "Too many voice preferences").optional(),
    }).refine((voice) => !voice.enabled || Boolean(
      voice.transcription.modelId && voice.speech.modelId && voice.voiceId
    ), "Choose transcription, playback model and voice before enabling voice mode"),
    style: z.custom<Assistant["style"]>(
      (v) => typeof v === "object" && v !== null
    ),
    // The websites that may embed the Widget. Normalised here, not only in the
    // Publish form: the origin check compares bare host names, so a value sent
    // through `/api/v1`, the CLI or the MCP server with a scheme or a path
    // used to be stored as typed and matched no website at all. An entry that
    // names no host is refused instead of saved.
    allowedDomains: z
      .array(z.string().max(253))
      .max(100)
      .describe(
        "Host names of the websites that may embed the Widget, for example example.com. A host name also allows its subdomains. A scheme, a path or a port is dropped, and an entry that is not a host name is refused. An empty list allows every website. The change is live after the next Publication."
      )
      .transform((entries, ctx) => {
        const { domains, invalid } = normalizeAllowedDomains(entries);
        if (invalid.length > 0) {
          ctx.addIssue({
            code: "custom",
            message: `"${invalid[0]}" is not a domain. Send host names such as example.com.`,
          });
          return z.NEVER;
        }
        if ((widgetFrameAncestors(domains) ?? "").length > FRAME_ANCESTORS_MAX_CHARS) {
          ctx.addIssue({
            code: "custom",
            message:
              "The allowed domains do not fit in one response header. Remove host names, or list a parent domain in place of its subdomains.",
          });
          return z.NEVER;
        }
        return domains;
      }),
    helpDeskSettings: z.custom<HelpDeskSettings>(
      (v) => typeof v === "object" && v !== null
    ),
    tools: z.custom<Assistant["tools"]>(
      (v) => typeof v === "object" && v !== null
    ).superRefine((tools, ctx) => {
      // `forwarded`: the text is the nested parse's own, not one written here,
      // so the console does not show it to a Member as a sentence.
      if (tools.remoteMcp !== undefined) {
        const selected = z.array(z.object({ serverId: z.string().min(1).max(200), tools: z.array(z.object({ name: z.string().min(1).max(200), definitionHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict()).max(200) }).strict()).max(20).safeParse(tools.remoteMcp);
        if (!selected.success) for (const issue of selected.error.issues) ctx.addIssue({ code: "custom", path: ["remoteMcp", ...issue.path], message: issue.message, params: { forwarded: true } });
      }
      if (tools.evaluationModels !== undefined) {
        const defaults = z.partialRecord(z.enum(EVALUATION_STAGES), z.object({
          provider: z.enum(["google", "anthropic", "openai", "openai_compatible", "typesafe", "voyage"]),
          modelId: z.string().min(1).max(200),
        }).strict()).safeParse(tools.evaluationModels);
        if (!defaults.success) for (const issue of defaults.error.issues)
          ctx.addIssue({ code: "custom", path: ["evaluationModels", ...issue.path], message: issue.message, params: { forwarded: true } });
      }
      if (tools.studyMode === undefined) return;
      const parsed = z.object({
        enabled: z.boolean(),
        formats: z.array(z.enum(["multiple_choice", "drag_words", "true_false", "flashcards"])).min(1).max(4).refine(values => new Set(values).size === values.length),
        instructions: z.string().max(10000),
      }).strict().safeParse(tools.studyMode);
      if (!parsed.success) ctx.addIssue({ code: "custom", message: "Study Mode needs at least one distinct supported format and instructions up to 10000 characters.", path: ["studyMode"] });
    }),
    requireSignIn: z.boolean(),
    // Deep-validated, unlike the other structured config: a guardrail runs on
    // every Visitor message, and a regex that does not compile or a stream rule
    // with no stop marker is a broken guarantee, not a cosmetic slip.
    guardrails: z
      .custom<AssistantGuardrail[]>(
        (v) =>
          Array.isArray(v) &&
          v.every(
            (g) =>
              typeof g === "object" &&
              g !== null &&
              (GUARDRAIL_TYPES as readonly string[]).includes((g as { type?: unknown }).type as string)
          ),
        "Unknown guardrail type"
      )
      .superRefine((guardrails, ctx) => {
        const problem = guardrailListProblem(guardrails);
        if (problem) ctx.addIssue({ code: "custom", message: problem });
      }),
  })
  .partial() satisfies z.ZodType<AssistantPatch, AssistantPatch>;

const idSchema = z.object({ id: z.string().min(1) });

/** Shared guard: id → Assistant in the caller's Organization, or not_found. */
export async function requireAssistant(
  ctx: { organizationId: string; db: { getAssistant(id: string): Promise<Assistant | null> } },
  id: string
): Promise<Assistant> {
  const assistant = await ctx.db.getAssistant(id);
  if (!assistant || assistant.organizationId !== ctx.organizationId) {
    throw new OperationError("not_found", "Assistant not found");
  }
  return assistant;
}

export const listAssistantsOp = defineOperation({
  name: "assistants.list",
  capability: "assistants:view",
  effect: "read",
  agents: "offered",
  input: z.object({}),
  entities: () => [],
  run: (ctx) => ctx.db.listAssistants(ctx.organizationId),
});

export const listAssistantsPageOp = defineOperation({
  name: "assistants.listPage",
  capability: "assistants:view",
  effect: "read",
  agents: "offered",
  input: z.object({
    limit: z.number().int().min(1).max(100),
    cursor: z.string().min(1).nullable().optional(),
  }),
  entities: () => [],
  run: (ctx, input) => ctx.db.listAssistantsPage(ctx.organizationId, input),
});

export const getAssistantOp = defineOperation({
  name: "assistants.get",
  capability: "assistants:view",
  effect: "read",
  agents: "offered",
  input: idSchema,
  entities: () => [],
  run: (ctx, { id }) => requireAssistant(ctx, id),
});

export const createAssistantOp = defineOperation({
  name: "assistants.create",
  capability: "assistants:edit",
  effect: "write",
  agents: "offered",
  input: z.object({
    title: z.string().min(1).max(200),
    nickname: z.string().max(200).optional(),
    description: z.string().max(500).optional(),
  }),
  entities: () => [{ kind: "assistantList" as const }],
  run: async (ctx, input) => {
    // A new Assistant starts in the Organization's color, shaded so the
    // widget's white text stays readable. Existing Assistants never change.
    const branding = (await ctx.db.getOrganizationBrand(ctx.organizationId))?.branding;
    const style = branding?.enabled && branding.color ? { brandColor: darkenForWhiteText(branding.color) } : undefined;
    return ctx.db.createAssistant(ctx.organizationId, { ...input, ...(style ? { style } : {}) });
  },
});

export const updateAssistantOp = defineOperation({
  name: "assistants.update",
  capability: "assistants:edit",
  effect: "write",
  agents: "offered",
  input: z.object({ id: z.string().min(1), patch: assistantPatchSchema }),
  entities: ({ id }) => [{ kind: "assistant" as const, id }],
  run: async (ctx, { id, patch }) => {
    await requireAssistant(ctx, id);
    try {
      return await ctx.db.updateAssistant(id, patch);
    } catch (error) {
      const details = error as { code?: string; message?: string } | null;
      if (patch.voice && ["PGRST204", "42703"].includes(details?.code ?? "") && /voice/.test(details?.message ?? "")) {
        throw new OperationError("invalid_input", "Voice settings require the latest database migration. Apply the assistant_voice_and_elevenlabs migration and try again.");
      }
      throw error;
    }
  },
});

export const deleteAssistantOp = defineOperation({
  name: "assistants.delete",
  capability: "assistants:delete",
  effect: "consequential",
  agents: "offered",
  input: idSchema,
  entities: () => [{ kind: "assistantList" as const }, { kind: "trash" as const }],
  run: async (ctx, { id }): Promise<{ trashId: string }> => {
    await requireAssistant(ctx, id);
    // PRD #726 contract: knowledge is org-owned and shared through
    // assistant↔source links, so deleting an Assistant only drops its links
    // (FK cascade), Collections and Concepts survive for every other linked
    // Assistant.
    await ctx.ports?.unsubscribeAssistantWebhooks?.(id);
    const trashId = await moveToTrash(ctx, "assistant", id);
    // The Widget serves a cached Publication: without this it would go on
    // answering for a day.
    await ctx.ports?.invalidatePublication?.(id);
    return { trashId };
  },
});

/**
 * "Duplicate assistant": copies configuration (general settings, style,
 * help-desk settings, attached Skills) and all Flows. Knowledge,
 * Publications and Conversations stay with the original.
 */
export const duplicateAssistantOp = defineOperation({
  name: "assistants.duplicate",
  capability: "assistants:edit",
  // It creates a new Organization Assistant: the Organization Role decides,
  // never a Role held on the one being copied.
  assistant: () => null,
  effect: "write",
  agents: "offered",
  input: idSchema,
  entities: () => [{ kind: "assistantList" as const }],
  run: async (ctx, { id }): Promise<Assistant> => {
    const source = await requireAssistant(ctx, id);

    const copy = await ctx.db.createAssistant(ctx.organizationId, {
      title: `${source.title} (copy)`,
      nickname: source.nickname,
      description: source.description,
    });
    await ctx.db.updateAssistant(copy.id, {
      avatarUrl: source.avatarUrl,
      welcomeMessage: source.welcomeMessage,
      aiDisclaimer: source.aiDisclaimer,
      suggestedQuestions: source.suggestedQuestions,
      quickReplies: source.quickReplies,
      answeringStyle: source.answeringStyle,
      chatLauncherEnabled: source.chatLauncherEnabled,
      modelProvider: source.modelProvider,
      modelId: source.modelId,
      ...(source.modelSource ? { modelSource: source.modelSource } : {}),
      allowedModels: source.allowedModels,
      attachmentsEnabled: source.attachmentsEnabled,
      ...(source.satisfactionSurvey ? { satisfactionSurvey: true } : {}),
      voice: source.voice,
      style: source.style,
      allowedDomains: source.allowedDomains,
      helpDeskSettings: source.helpDeskSettings,
      tools: source.tools,
    });
    // Skills are org-level, so the copy can share the source's attachments.
    const attachedSkills = await ctx.db.listAssistantSkills(source.id);
    if (attachedSkills.length > 0) {
      await ctx.db.setAssistantSkills(
        copy.id,
        attachedSkills.map((s) => s.id)
      );
    }

    // createAssistant seeds the built-in flow set; overwrite the seeds with
    // the source's versions (matched by name) and recreate any custom flows.
    const [sourceFlows, copyFlows] = await Promise.all([
      ctx.db.listFlows(source.id).then(sortFlows),
      ctx.db.listFlows(copy.id).then(sortFlows),
    ]);
    const consumed = new Set<string>();
    const orderedCopyIds: string[] = [];
    for (const flow of sourceFlows) {
      const input: FlowInput = {
        name: flow.name,
        description: flow.description,
        trigger: flow.trigger,
        triggerSettings: flow.triggerSettings,
        conditionLogic: flow.conditionLogic,
        conditions: flow.conditions,
        actions: flow.actions,
        actionSettings: flow.actionSettings,
        customMessage: flow.customMessage,
      };
      const seed = copyFlows.find(
        (f) =>
          !consumed.has(f.id) &&
          f.name === flow.name &&
          f.builtIn === flow.builtIn &&
          f.isDefault === flow.isDefault
      );
      if (seed) {
        consumed.add(seed.id);
        await ctx.db.updateFlow(seed.id, { ...input, enabled: flow.enabled });
        if (!flow.isDefault) orderedCopyIds.push(seed.id);
      } else {
        const created = await ctx.db.createFlow(copy.id, input);
        if (!flow.enabled) await ctx.db.updateFlow(created.id, { enabled: false });
        orderedCopyIds.push(created.id);
      }
    }
    // Seeded flows the source no longer has (e.g. a deleted built-in).
    for (const leftover of copyFlows) {
      if (!consumed.has(leftover.id) && !leftover.isDefault) {
        await ctx.db.deleteFlow(leftover.id);
      }
    }
    await ctx.db.reorderFlows(copy.id, orderedCopyIds);

    // The `copy` in hand predates the config patch, return the stored row.
    return (await ctx.db.getAssistant(copy.id)) ?? copy;
  },
});

/** The longest question `assistants.ask` accepts. */
const ASK_QUESTION_MAX = 4000;

/** Exported so the v1 registry documents the body as this schema minus `id`. */
export const askAssistantInput = z.object({
  id: z.string().min(1),
  question: z
    .string()
    .trim()
    .min(1, "Question is required")
    .max(ASK_QUESTION_MAX, `Question is longer than ${ASK_QUESTION_MAX} characters`),
  conversationId: z.string().min(1).optional(),
});

/**
 * Ask an Assistant a question and get its answer back whole, with the Sources
 * it cited (third-party access to Ciele): for a caller with no model of its
 * own, a Salesforce Flow, a script, or an agent that wants the Assistant's own
 * answer rather than passages (`knowledge.search` returns those).
 *
 * The real turn on the latest Publication, Flows and escalation included, so
 * a key gets the answer the widget would have given. It is a Conversation the
 * key's creator can review in the Inbox, marked with the key, and like the
 * Preview it is a Member's traffic, so it stays out of Insights. Asking costs
 * a model turn on the Organization's connections; a member capability, the
 * same reach an anonymous Visitor has through the widget.
 */
export const askAssistantOp = defineOperation({
  name: "assistants.ask",
  capability: "assistants:chat",
  effect: "write",
  agents: "offered",
  input: askAssistantInput,
  entities: () => [{ kind: "inbox" as const }],
  run: async (ctx, input) => {
    const ask = ctx.ports?.askAssistant;
    if (!ask) {
      throw new OperationError("invalid_input", "Asking an Assistant is not available on this surface");
    }
    await requireAssistant(ctx, input.id);
    const answer = await ask({
      assistantId: input.id,
      question: input.question,
      conversationId: input.conversationId ?? null,
    });
    if (!answer) {
      throw new OperationError("conflict", "This Assistant is not published. Publish it first.");
    }
    return answer;
  },
});
