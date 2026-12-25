import type { CapabilityRequirement, Role } from "@agent-hub/core";
import { capabilitiesAllow, memberRoleRank, roleLabel } from "@agent-hub/core";

/**
 * What the console shows a Member (ADR-0028): every control is gated on the
 * Capability the operation behind it requires, the same check the server
 * makes, so a narrowed Role does not see a button it would be refused on.
 *
 * Pages pass {@link Access} from `requirePageMember` (or, on an Assistant's
 * pages, `requireAssistantPageAccess`, which applies the Member's Role on that
 * Assistant). The ladder helpers below it are what is left of the tier model
 * and gate only the console's Settings entry; which tabs open behind it is
 * each tab's own rule (`settings-nav.ts`).
 */

/** How a Role reads in the console; the one copy lives in `@agent-hub/core`. */
export { roleLabel };

export interface Access {
  role: Role | null;
  capabilities: readonly string[];
}

/** Whether the Member may do what an operation requiring `capability` does. */
export function can(access: Access | null | undefined, capability: CapabilityRequirement): boolean {
  return Boolean(access) && capabilitiesAllow(access!.capabilities, capability);
}

/**
 * Whether the console offers its Organization Settings entry, and General, the
 * tab it lands on. A tier on purpose; every other tab names its Capability.
 */
export function canManageMembers(role: Role | null): boolean {
  return memberRoleRank(role) >= 3;
}
