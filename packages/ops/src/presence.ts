import { z } from "zod";
import type { PresentMember } from "@agent-hub/core";
import { OperationError, defineOperation } from "./operation";
import { workPerson } from "./work-access";

/**
 * Presence: one beat that says "I have this Conversation open" and answers who
 * else has. Console only. No key, CLI, MCP client, Teammate, Ciele AI, export
 * or Visitor surface carries it, and it must never join
 * `readConversationLiveOp` or a widget route.
 *
 * `capability: "member"`, because the rule depends on the target: the database
 * function checks `inbox:view` on the Conversation's Assistant in the same
 * statement as the beat. A Conversation the caller cannot open is `not_found`.
 *
 * `effect: "read"` on purpose, although a beat writes a row. That row is the
 * current moment and is gone in 90 seconds, and any other effect would add an
 * audit row every few seconds and keep a history of who looked at what.
 */
export const touchPresenceOp = defineOperation({
  name: "presence.touch",
  capability: "member",
  effect: "read",
  agents: { withheld: "Who has what open is between colleagues: no model learns where a Member is." },
  input: z.object({
    kind: z.literal("conversation"),
    id: z.string().min(1).max(100),
    writing: z.enum(["reply", "note"]).optional(),
    leave: z.boolean().optional(),
  }),
  entities: () => [],
  run: async (ctx, input): Promise<PresentMember[]> => {
    if (ctx.teammate) throw new OperationError("invalid_input", "Teammates have no presence");
    if (!ctx.userId) throw new OperationError("invalid_input", "Presence needs a signed-in Member");
    const others = await ctx.db.touchMemberPresence({
      organizationId: ctx.organizationId,
      memberId: ctx.userId,
      ...input,
    });
    if (!others) throw new OperationError("not_found", "Conversation not found");
    // Most beats find nobody, and then nobody needs a name.
    if (others.length === 0) return [];
    const writing = new Map(others.map((row) => [row.memberId, row.writing]));
    return (await ctx.db.listMembers(ctx.organizationId))
      .filter((member) => writing.has(member.userId))
      .map((member) => ({
        userId: member.userId,
        name: workPerson(member).name,
        writing: writing.get(member.userId) ?? null,
      }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.userId.localeCompare(b.userId));
  },
});
