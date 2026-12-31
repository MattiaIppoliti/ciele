/**
 * One model call made outside any Conversation Turn: a summary, an extraction,
 * a verdict, a draft, an image read.
 *
 * Every one of them goes through here, and `gated-call.test.ts` fails on a file
 * that calls the AI SDK another way. The call runs on the Organization's
 * connections or the platform's keys, never on a Member's personal
 * subscription, under the post-turn PII masking scope and behind the spend
 * admission, and its usage row is written even when the answer was malformed.
 * The admission and the row are service role only, so `db` is the system Db.
 *
 * A refusal comes back as a value. Work a person is waiting for shows it
 * (`refusalReason`); work on the job ledger hands it to
 * `postponeRefused`, which has the ledger run the job again tomorrow.
 */

import { NoObjectGeneratedError } from "ai";
import type {
  AiUsageInput,
  ConversationSummaryResult,
  PiiMaskerOptions,
  ProviderConnection,
  StoredMessage,
} from "@agent-hub/core";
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

export type GatedCallRefusal = { refused: "no_model" | AiSpendBlock };

/** One admitted, masked and metered model call. Throws what the call throws. */
export async function gatedCall<R extends { usage?: unknown }>(
  input: {
    db: Db;
    organizationId: string;
    /** The Assistant the call is billed and masked for; null when the words belong to none. */
    assistantId: string | null;
    /** The transcript the masker is seeded from, loaded only when masking is on. */
    messages?: readonly StoredMessage[] | (() => Promise<readonly StoredMessage[]>);
    /**
     * `"caller"` when no scope is opened here: the caller already holds one, or
     * the words are the Organization's own and not a Visitor's.
     */
    masking?: PiiMaskerOptions | "caller";
    /** Which model answers; the cheap classifier tier when left out. Null means none can. */
    model?: (connections: ProviderConnection[]) => ResolvedClassifierModel | null;
    /** What the call may cost at most, when a Conversation's capacity is too small. */
    capacity?: AiSpendCapacity;
    usage: Pick<AiUsageInput, "stage" | "surface" | "conversationId" | "messageId" | "spenders">;
  },
  call: (model: ResolvedClassifierModel["model"]) => Promise<R>
): Promise<GatedCallRefusal | { result: R; modelId: string }> {
  const { db, organizationId, assistantId, messages = [], masking } = input;
  const connections = await db.listProviderConnections(organizationId);
  // No KeyResolution: never a Member's personal subscription.
  const resolved = input.model ? input.model(connections) : getClassifierModel("anthropic", connections);
  if (!resolved) return { refused: "no_model" };
  const admission = await admitAiSpend({
    db,
    organizationId,
    connectionKinds: spendConnectionKinds(resolved.credentialKind),
    capacity: input.capacity ?? CONVERSATION_SPEND_CAPACITY,
  });
  if (admission.blocked) return { refused: admission.blocked };
  const settle = (usage: unknown) =>
    admission.settle([
      {
        ...input.usage,
        organizationId,
        assistantId,
        provider: resolved.provider,
        modelId: resolved.modelId,
        credentialKind: resolved.credentialKind,
        ...usageTotals(usage),
      },
    ]);
  try {
    const run = () => call(resolved.model);
    const answer =
      masking === "caller"
        ? run()
        : withPostTurnMasking(
            db,
            assistantId,
            typeof messages === "function" ? messages : async () => messages,
            run,
            masking
          );
    const result = await answer.catch(async (error: unknown) => {
      // An answer that did not fit the schema was still paid for.
      if (NoObjectGeneratedError.isInstance(error)) await settle(error.usage);
      throw error;
    });
    await settle(result.usage);
    return { result, modelId: resolved.modelId };
  } finally {
    await admission.release();
  }
}

/**
 * Thrown by queued work the spend admission refused. The ledger queues the job
 * for the next day without using up one of its attempts (`runClaimedJob`).
 */
export class SpendRefusedError extends Error {
  readonly name = "SpendRefusedError";
}

/**
 * For work on the job ledger. A spend refusal throws, so the job runs again
 * tomorrow; no model is a configuration fact, which ends the job quietly.
 */
export function postponeRefused({ refused }: GatedCallRefusal): void {
  if (refused !== "no_model") throw new SpendRefusedError(refused.detail);
}

/** A refused call, as the reason a Member is told. */
export function refusalReason({ refused }: GatedCallRefusal): Extract<ConversationSummaryResult, { ok: false }> {
  if (refused === "no_model") return { ok: false, reason: "no_model" };
  return refused.reason === "budget"
    ? { ok: false, reason: "budget" }
    : { ok: false, reason: "blocked", detail: refused.detail };
}
