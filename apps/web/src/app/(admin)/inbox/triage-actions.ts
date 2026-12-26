"use server";

import {
  OperationError,
  listTriageOptionsOp,
  triageConversationsOp,
  type TriageOptions,
} from "@ciele/ops";
import type { ConversationTriagePatch } from "@agent-hub/core";
import { CapabilityRefusedError } from "@/lib/authz";
import { wakeEventFlows } from "@/lib/event-flows";
import type { TriageOutcome } from "@/lib/inbox/triage";
import { runOperation } from "@/lib/operations";

/**
 * Sorting Conversations from the Inbox. Like the operator actions beside it, a
 * refusal is an answer the Member reads, not an error page.
 */
type TriageResult<T> = { ok: true; value: T } | { ok: false; error: string };

async function attempt<T>(run: () => Promise<T>): Promise<TriageResult<T>> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    if (error instanceof OperationError || error instanceof CapabilityRefusedError) {
      return { ok: false, error: error.message };
    }
    throw error;
  }
}

export async function listTriageOptionsAction(assistantIds: string[]): Promise<TriageResult<TriageOptions>> {
  return attempt(() => runOperation(listTriageOptionsOp, { assistantIds }));
}

/**
 * One change over Conversations of any Assistants. The operation takes one
 * Assistant at a time, because the Member's Role can differ on each, so one
 * that refuses does not stop the others.
 */
export async function triageConversationsAction(
  rows: { id: string; assistantId: string }[],
  patch: ConversationTriagePatch
): Promise<TriageResult<TriageOutcome>> {
  const byAssistant = Map.groupBy(rows, (row) => row.assistantId);
  const outcome: TriageOutcome = { conversations: [], skipped: [], failed: 0, error: null };
  for (const group of byAssistant.values()) {
    const ids = group.map((row) => row.id);
    const result = await attempt(() => runOperation(triageConversationsOp, { ids, patch }));
    if (!result.ok) {
      outcome.failed += ids.length;
      outcome.error ??= result.error;
      continue;
    }
    outcome.conversations.push(...result.value.conversations);
    outcome.skipped.push(...result.value.skipped);
  }
  if (outcome.conversations.length > 0 && ("status" in patch || "assigneeId" in patch)) wakeEventFlows();
  if (outcome.failed === rows.length) return { ok: false, error: outcome.error ?? "Could not save the change. Try again." };
  return { ok: true, value: outcome };
}
