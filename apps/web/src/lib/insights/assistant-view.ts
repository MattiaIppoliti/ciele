import type { DashboardFacts, MemberAssistantScope, Role } from "@agent-hub/core";
import { createOrgPinnedDb, isSupabaseConfigured } from "@agent-hub/db";

import { getDb } from "@/lib/data";
import { insightsViewerKey } from "@/lib/insights/cache";
import { getServiceRoleDb } from "@/lib/service-db";
import { isSupabaseServiceConfigured } from "@/lib/supabase/service";

/**
 * Whose Costs and Observability numbers these are: the Assistants the Member
 * can read, and whether that is fewer than the Organization has.
 *
 * The usage, turn and verdict ledgers are readable by every Member of the
 * Organization (their RLS is membership, they are runtime tables), so the
 * database does not narrow them for a Member limited to some Assistants. The
 * facts carry the Assistant, so the narrowing happens here, before the pivot.
 */
export interface InsightsAssistantView {
  /** The Assistants the Member can read, on their own RLS session. */
  assistantIds: readonly string[];
  /** True when the Member does not reach every Assistant of the Organization. */
  limited: boolean;
}

/**
 * Whether a Member is limited. An Owner never is. Anyone else is when their
 * Assistant scope is "selected", or when the Organization has an Assistant
 * they cannot read (a denial on that Assistant). `organizationAssistantIds`
 * is null when it could not be read; a Member who is not an Owner then counts
 * as limited, because the other answer shows them everything.
 */
export function resolveInsightsAssistantView(input: {
  role: Role | null;
  scope: MemberAssistantScope | null;
  visibleAssistantIds: readonly string[];
  organizationAssistantIds: readonly string[] | null;
}): InsightsAssistantView {
  const assistantIds = [...new Set(input.visibleAssistantIds)].sort();
  if (input.role === "owner") return { assistantIds, limited: false };
  if (input.scope === "selected" || !input.organizationAssistantIds) {
    return { assistantIds, limited: true };
  }
  const visible = new Set(assistantIds);
  return {
    assistantIds,
    limited: input.organizationAssistantIds.some((id) => !visible.has(id)),
  };
}

/**
 * The facts a Member may see. An unlimited Member gets them unchanged. A
 * limited Member gets only the rows of an Assistant they can read: rows of
 * another Assistant go, and so do rows that belong to no Assistant (Teammate
 * chat, ingestion, scheduled and API work), because nothing in the product
 * says a Member limited to some Assistants may read the rest of the
 * Organization's spend.
 */
export function limitDashboardFacts(facts: DashboardFacts, view: InsightsAssistantView): DashboardFacts {
  if (!view.limited) return facts;
  const visible = new Set(view.assistantIds);
  const mine = (row: { assistantId: string | null }) => row.assistantId !== null && visible.has(row.assistantId);
  return {
    usage: facts.usage.filter(mine),
    turns: facts.turns.filter(mine),
    verdicts: facts.verdicts.filter(mine),
    conversations: facts.conversations.filter(mine),
  };
}

/**
 * {@link resolveInsightsAssistantView} for the signed-in Member. The visible
 * Assistants come from their own RLS session, which is what makes the answer
 * theirs. What they are compared with, the Organization's whole list and the
 * Member's Assistant scope, is by definition not readable on that session, so
 * it is one read on the service role pinned to the Organization. In demo mode
 * both sides are the in-memory store.
 */
export async function readInsightsAssistantView(
  member: { organizationId: string; userId: string; role: Role | null },
  /** The Assistants the Member can read, when the caller already has them. */
  visibleAssistants?: PromiseLike<readonly { id: string }[]>,
): Promise<InsightsAssistantView> {
  const visible = await (visibleAssistants ??
    getDb().then((db) => db.listAssistantShellSummaries(member.organizationId)));
  const visibleAssistantIds = visible.map((assistant) => assistant.id);
  if (member.role === "owner") {
    return resolveInsightsAssistantView({
      role: member.role,
      scope: null,
      visibleAssistantIds,
      organizationAssistantIds: null,
    });
  }
  // Without the service role there is nothing to compare with: fail closed.
  if (isSupabaseConfigured() && !isSupabaseServiceConfigured()) {
    return resolveInsightsAssistantView({
      role: member.role,
      scope: null,
      visibleAssistantIds,
      organizationAssistantIds: null,
    });
  }
  const organizationDb = createOrgPinnedDb(getServiceRoleDb(), member.organizationId);
  const [all, grant] = await Promise.all([
    organizationDb.listAssistantShellSummaries(member.organizationId),
    // No Assistant in particular: only the Member's own scope is read here.
    organizationDb.getMemberAssistantGrant(member.organizationId, member.userId, ""),
  ]);
  return resolveInsightsAssistantView({
    role: member.role,
    scope: grant?.scope ?? null,
    visibleAssistantIds,
    organizationAssistantIds: all.map((assistant) => assistant.id),
  });
}

/**
 * The part of a cached key that names this view: `insightsViewerKey` plus
 * whether the Member is limited. Two Members can read the same Assistants and
 * still differ, one limited to exactly those and one not, and only the second
 * sees the rows that belong to no Assistant.
 */
export function insightsAssistantViewKey(view: InsightsAssistantView): string {
  return `${view.limited ? "limited" : "all"}:${insightsViewerKey(view.assistantIds)}`;
}
