import type { Capability, ExportJobKind, Role } from "@agent-hub/core";
import { requireMember, requirePageMember, type MemberCapability, type PageMemberContext } from "@/lib/authz";
import { can } from "@/lib/rbac";
import { INSIGHTS_CAPABILITY } from "@/lib/insights/access";
import { readInsightsAssistantView } from "@/lib/insights/assistant-view";

/**
 * What an export job of this kind needs, to request it, list it, retry it and
 * download it. The job table holds two different things: Insights numbers, and
 * the audit log, which a Role can read without Insights.
 */
export function exportKindCapability(kind: ExportJobKind): Capability {
  return kind === "audit_log" ? "audit:view" : INSIGHTS_CAPABILITY;
}

/** Shown on the page and answered by the server, so both say the same thing. */
export const LIMITED_EXPORTS_MESSAGE =
  "An Insights export covers every Assistant in the Organization, and your access is limited to some of them. Ask an Owner for the file.";

/**
 * Why this Member cannot have an Insights export although their Role includes
 * Insights, or null when they can. The runner builds a file from the whole
 * Organization on the service role, so for a Member limited to some Assistants
 * the file would hold the numbers the Insights pages keep from them. An Owner
 * is never limited.
 */
export async function insightsExportRefusal(
  member: { organizationId: string; userId: string; role: Role | null },
  visibleAssistants?: PromiseLike<readonly { id: string }[]>,
): Promise<string | null> {
  const { limited } = await readInsightsAssistantView(member, visibleAssistants);
  return limited ? LIMITED_EXPORTS_MESSAGE : null;
}

/** {@link insightsExportRefusal} for the Member calling a server action. */
export async function callerInsightsExportRefusal(capability: MemberCapability): Promise<string | null> {
  const { session, organizationId } = await requireMember(capability);
  return insightsExportRefusal({ organizationId, userId: session.userId, role: session.role });
}

export interface ExportsPageAccess {
  member: PageMemberContext;
  /** The Member may have Insights exports: the Capability, and no Assistant limit. */
  insights: boolean;
  /** The Member may have audit log exports. */
  audit: boolean;
  /** Said in place of the Insights exports the Member's Assistant limit takes away. */
  refusal: string | null;
}

/** What the Exports page may read for this Member, or null when that is nothing. */
export async function requireExportsPageAccess(): Promise<ExportsPageAccess | null> {
  const member = await requirePageMember();
  const audit = can(member, "audit:view");
  if (!can(member, INSIGHTS_CAPABILITY)) return audit ? { member, insights: false, audit, refusal: null } : null;
  const refusal = await insightsExportRefusal(
    { organizationId: member.organizationId, userId: member.session.userId, role: member.role },
    member.reads.assistantShellSummaries(),
  );
  return { member, insights: !refusal, audit, refusal };
}
