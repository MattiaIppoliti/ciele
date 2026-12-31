import { z } from "zod";
import type {
  TeammateActionCeiling,
  TeammateGrantDomain,
} from "@agent-hub/core";
import {
  TEAMMATE_CAPABILITY_CEILINGS,
  TEAMMATE_GRANT_DOMAINS,
} from "@agent-hub/core";
import { OperationError, contextAllows, defineOperation } from "./operation";
import { grantedCapabilities } from "./teammate-actions";
import { requireReadableTeammate } from "./teammate-access";

/**
 * Granting an AI Teammate its capabilities (#770).
 *
 * Two operations, and the asymmetry between them is the point. **Reading** is a
 * Member right over the roster they already have: what the org's Teammates may
 * do is something the colleagues working with them should be able to check, and
 * hiding it would only mean finding out by watching one act. It stops at
 * visibility, though, because a private Teammate is private from the roster
 * outward and answering for one would disclose it. **Writing** is
 * `manageMembers`, a rung above
 * the Editor who may rename a Teammate and pick its Knowledge Scope, because
 * handing an agent the ability to move the board or write knowledge is the same
 * kind of decision as handing a person a Role.
 *
 * The write is a whole-set replace rather than add/remove calls. Grants are a
 * checkbox list in the UI and a set in the model, and a set is not something to
 * mutate one element at a time across two round-trips that can half-fail.
 */

const domainSchema = z.enum(TEAMMATE_GRANT_DOMAINS);
const ceilingSchema = z.enum(TEAMMATE_CAPABILITY_CEILINGS);

/** The whole governance state of one Teammate, as one screen reads it. */
export interface TeammateGovernance {
  teammateId: string;
  domains: TeammateGrantDomain[];
  ceiling: TeammateActionCeiling;
  approvalBypass: boolean;
}

export const listTeammateGrantsOp = defineOperation({
  name: "teammates.grants.list",
  capability: "teammates:view",
  effect: "read",
  agents: "offered",
  input: z.object({ id: z.string().min(1) }),
  entities: () => [],
  run: async (ctx, { id }): Promise<TeammateGovernance> => {
    const teammate = await requireReadableTeammate(ctx, id);
    // Guarded through the Teammate above, not the row.
    const grants = await ctx.db.table("teammateGrants").list({ teammateId: id });
    return {
      teammateId: teammate.id,
      domains: grants.map((grant) => grant.domain),
      ceiling: teammate.actionCeiling,
      approvalBypass: teammate.approvalBypass,
    };
  },
});

export const setTeammateGrantsOp = defineOperation({
  name: "teammates.grants.set",
  // Admin, deliberately not the Editor capability the rest of the Teammate
  // takes. Renaming a colleague's agent and arming it are different acts.
  capability: "teammates:grants",
  effect: "consequential",
  agents: "offered",
  input: z.object({
    id: z.string().min(1),
    domains: z.array(domainSchema).max(TEAMMATE_GRANT_DOMAINS.length),
    ceiling: ceilingSchema.optional(),
    approvalBypass: z.boolean().optional(),
  }),
  entities: ({ id }) => [
    { kind: "teammate" as const, id },
    { kind: "teammateList" as const },
  ],
  run: async (ctx, input): Promise<TeammateGovernance> => {
    const teammate = await requireReadableTeammate(ctx, input.id);
    const wanted = new Set(input.domains);
    // A grant is a delegation: the Teammate may do no more than its granter.
    const ceilingAfter = input.ceiling ?? teammate.actionCeiling;
    const missing = [...new Set([...wanted].flatMap((domain) => grantedCapabilities(domain, ceilingAfter)))]
      .filter((capability) => !contextAllows(ctx, capability as never));
    if (ctx.role !== "owner" && missing.length) {
      throw new OperationError(
        "invalid_input",
        `You cannot give a Teammate what your role does not allow: ${missing.join(", ")}`
      );
    }
    const held = await ctx.db.table("teammateGrants").list({ teammateId: input.id });
    const heldDomains = new Set(held.map((grant) => grant.domain));

    // Revoke first. If the two halves cannot both land, the state to be caught
    // in is the one holding fewer capabilities, not more.
    await Promise.all(
      held
        .filter((grant) => !wanted.has(grant.domain))
        .map((grant) => ctx.db.table("teammateGrants").delete(grant.id))
    );
    await Promise.all(
      [...wanted]
        .filter((domain) => !heldDomains.has(domain))
        .map((domain) =>
          ctx.db.table("teammateGrants").insert({
            organizationId: ctx.organizationId,
            teammateId: input.id,
            domain,
            grantedBy: ctx.userId || null,
          })
        )
    );

    const ceiling = input.ceiling ?? teammate.actionCeiling;
    const approvalBypass = input.approvalBypass ?? teammate.approvalBypass;
    if (
      ceiling !== teammate.actionCeiling ||
      approvalBypass !== teammate.approvalBypass
    ) {
      await ctx.db
        .table("teammates")
        .update(input.id, { actionCeiling: ceiling, approvalBypass });
    }
    return {
      teammateId: input.id,
      domains: TEAMMATE_GRANT_DOMAINS.filter((domain) => wanted.has(domain)),
      ceiling,
      approvalBypass,
    };
  },
});
