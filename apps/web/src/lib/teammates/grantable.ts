import { TEAMMATE_GRANT_DOMAINS, type Capability } from "@agent-hub/core";
import { grantedCapabilities } from "@ciele/ops";
import { can, type Access } from "@/lib/rbac";
import type { GrantableDomains } from "@/lib/teammates/templates";

/**
 * The domains this Member may hand to a Teammate, at each limit: the question
 * `setTeammateGrantsOp` answers on save, asked before the form is drawn. Server
 * only, because it reads the whole action catalogue.
 */
export function grantableDomains(access: Access): GrantableDomains {
  const at = (ceiling: keyof GrantableDomains) =>
    can(access, "teammates:grants")
      ? TEAMMATE_GRANT_DOMAINS.filter(
          (domain) =>
            access.role === "owner" ||
            grantedCapabilities(domain, ceiling).every((capability) => can(access, capability as Capability))
        )
      : [];
  return { member: at("member"), edit: at("edit") };
}
