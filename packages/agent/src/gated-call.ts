/**
 * One classifier call made because a Member, or an escalation, asked for it,
 * outside any Conversation Turn.
 *
 * It runs on the Organization's connections or the platform's keys, never on a
 * Member's personal subscription, under the post-turn PII masking scope, and
 * behind the spend admission. The admission and the usage row are service role
 * only, so `db` is the system Db.
 */

import { NoObjectGeneratedError } from "ai";
import type { AiUsageInput, ConversationSummaryResult, PiiMaskerOptions, StoredMessage } from "@agent-hub/core";
import type { Db } from "@agent-hub/db";
import { getClassifierModel, type ResolvedClassifierModel } from "./models";
import { withPostTurnMasking } from "./pii-masking";
import {
  CONVERSATION_SPEND_CAPACITY,
  admitAiSpend,
  spendConnectionKinds,
  type AiSpendBlock,
  type AiSpendCapacity,
} from "./spend-admission";
import { usageTotals } from "./usage";

type Refusal = { refused: "no_model" | AiSpendBlock };

/** One admitted, masked and metered classifier call. Throws what the call throws. */
export async function gatedCall<R extends { usage?: unknown }>(
  input: {
    db: Db;
    organizationId: string;
    /** Whose PII masking applies; null when the words belong to no Assistant. */
    assistantId: string | null;
    /** The transcript the masker is seeded from. */
    messages: readonly StoredMessage[];
    masking?: PiiMaskerOptions;
    /** What the call may cost at most, when a Conversation's capacity is too small. */
    capacity?: AiSpendCapacity;
    usage: Pick<AiUsageInput, "stage" | "surface" | "conversationId" | "spenders">;
  },
  call: (model: ResolvedClassifierModel["model"]) => Promise<R>
): Promise<Refusal | { result: R; modelId: string }> {
  const { db, organizationId, assistantId } = input;
  const connections = await db.listProviderConnections(organizationId);
  // No KeyResolution: never a Member's personal subscription.
  const classifier = getClassifierModel("anthropic", connections);
  if (!classifier) return { refused: "no_model" };
  const admission = await admitAiSpend({
    db,
    organizationId,
    connectionKinds: spendConnectionKinds(classifier.credentialKind),
    capacity: input.capacity ?? CONVERSATION_SPEND_CAPACITY,
  });
  if (admission.blocked) return { refused: admission.blocked };
  const settle = (usage: unknown) =>
    admission.settle([
      {
        ...input.usage,
        organizationId,
        assistantId,
        provider: classifier.provider,
        modelId: classifier.modelId,
        credentialKind: classifier.credentialKind,
        ...usageTotals(usage),
      },
    ]);
  try {
    const result = await withPostTurnMasking(
      db,
      assistantId,
      async () => input.messages,
      () => call(classifier.model),
      input.masking
    ).catch(async (error: unknown) => {
      // An answer that did not fit the schema was still paid for.
      if (NoObjectGeneratedError.isInstance(error)) await settle(error.usage);
      throw error;
    });
    await settle(result.usage);
    return { result, modelId: classifier.modelId };
  } finally {
    await admission.release();
  }
}

/** A refused call, as the reason a Member is told. */
export function refusalReason({ refused }: Refusal): Extract<ConversationSummaryResult, { ok: false }> {
  if (refused === "no_model") return { ok: false, reason: "no_model" };
  return refused.reason === "budget"
    ? { ok: false, reason: "budget" }
    : { ok: false, reason: "blocked", detail: refused.detail };
}
