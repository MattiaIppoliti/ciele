import { z } from "zod";
import type { Conversation, ConversationShare, SharedChatRead, Teammate } from "@agent-hub/core";
import { isTeammateRetired } from "@agent-hub/core";
import { describeAuditChange } from "./audit";
import { OperationError, defineOperation, type OperationContext } from "./operation";
import { findTeammate, requireReadableTeammate } from "./teammate-access";
import { workPerson } from "./work-access";

const MEMBERS_DECISION = { withheld: "Who may read a Member's own chat is that Member's decision, on a screen that says what the link shows." };

/**
 * Sharing a chat: a Member gives colleagues a link to one of their own chats
 * with a Teammate or Ciele AI.
 *
 * The link reads and nothing else. Row Level Security is the second check of
 * every rule here, and the only one on what a link shows: `readSharedChat` is a
 * database function that returns the words of the chat up to the moment it was
 * shared, never the trace or the metadata.
 *
 * Console only. A share is a person's, so a key, a Teammate and Ciele AI are
 * refused: an agent never widens who reads a chat.
 */

const chatSchema = z.object({
  /** The Teammate. */
  id: z.string().min(1),
  conversationId: z.string().min(1),
});
type ChatInput = z.infer<typeof chatSchema>;

function requirePerson(ctx: OperationContext): void {
  if (!ctx.userId || ctx.teammate || ctx.apiKeyId || ctx.agentAuthor) {
    throw new OperationError("invalid_input", "Only a person can share a chat.");
  }
}

const chatEntities = ({ id }: ChatInput) => [{ kind: "teammate" as const, id }];

async function ownShare(ctx: OperationContext, conversationId: string): Promise<ConversationShare | null> {
  const [share] = await ctx.db
    .table("conversationShares")
    .list({ organizationId: ctx.organizationId, memberId: ctx.userId, conversationId });
  return share ?? null;
}

/** The caller's own chat with this Teammate, one that colleagues may be shown. */
async function requireShareableChat(
  ctx: OperationContext,
  { id, conversationId }: ChatInput
): Promise<{ teammate: Teammate; conversation: Conversation }> {
  requirePerson(ctx);
  const teammate = await requireReadableTeammate(ctx, id);
  const conversation = await ctx.db.getConversation(conversationId);
  if (
    !conversation ||
    conversation.teammateId !== id ||
    conversation.subjectType !== "member" ||
    conversation.subjectId !== ctx.userId
  ) {
    throw new OperationError("not_found", "Conversation not found");
  }
  if (teammate.systemKind === "flows_agent") {
    throw new OperationError("invalid_input", "This chat cannot be shared.");
  }
  if (teammate.visibility !== "org") {
    throw new OperationError("invalid_input", "This Teammate is private, so its chats cannot be shared.");
  }
  if ((await ctx.db.listRecentMessages(conversationId, 1)).length === 0) {
    throw new OperationError("invalid_input", "This chat has no messages to share.");
  }
  // The Teammate's name only: the title and the text are the Member's.
  describeAuditChange({ target: { label: teammate.name } });
  return { teammate, conversation };
}

/** The caller's own links, so the chat can say which are shared. */
export const listChatSharesOp = defineOperation({
  name: "chats.shares.list",
  capability: "teammates:use",
  effect: "read",
  agents: MEMBERS_DECISION,
  input: z.object({}),
  entities: () => [],
  run: async (ctx): Promise<ConversationShare[]> => {
    requirePerson(ctx);
    return ctx.db
      .table("conversationShares")
      .list({ organizationId: ctx.organizationId, memberId: ctx.userId });
  },
});

export const createChatShareOp = defineOperation({
  name: "chats.shares.create",
  capability: "teammates:use",
  effect: "write",
  agents: MEMBERS_DECISION,
  input: chatSchema,
  entities: chatEntities,
  run: async (ctx, input): Promise<ConversationShare> => {
    await requireShareableChat(ctx, input);
    const { conversationId } = input;
    const existing = await ownShare(ctx, conversationId);
    if (existing) return existing;
    try {
      return await ctx.db
        .table("conversationShares")
        .insert({ organizationId: ctx.organizationId, conversationId, memberId: ctx.userId });
    } catch (error) {
      // A second click can win the unique insert. Any other failure stays visible.
      const winner = await ownShare(ctx, conversationId);
      if (winner) return winner;
      throw error;
    }
  },
});

/** Adds what was written since. The database moves the bound on any update. */
export const refreshChatShareOp = defineOperation({
  name: "chats.shares.refresh",
  capability: "teammates:use",
  effect: "write",
  agents: MEMBERS_DECISION,
  input: chatSchema,
  entities: chatEntities,
  run: async (ctx, input): Promise<ConversationShare> => {
    await requireShareableChat(ctx, input);
    const share = await ownShare(ctx, input.conversationId);
    if (!share) throw new OperationError("not_found", "This chat is not shared.");
    return ctx.db.table("conversationShares").update(share.id, {});
  },
});

/** Ends the link for good: sharing again makes a new one. Works also when sharing no longer would. */
export const deleteChatShareOp = defineOperation({
  name: "chats.shares.delete",
  capability: "teammates:use",
  effect: "consequential",
  agents: MEMBERS_DECISION,
  input: chatSchema,
  entities: chatEntities,
  run: async (ctx, { id, conversationId }): Promise<void> => {
    requirePerson(ctx);
    const share = await ownShare(ctx, conversationId);
    if (!share) return;
    const teammate = await findTeammate(ctx, id);
    if (teammate) describeAuditChange({ target: { label: teammate.name } });
    await ctx.db.table("conversationShares").delete(share.id);
  },
});

export interface SharedChat extends Omit<SharedChatRead, "organizationId" | "memberId" | "teammateId"> {
  ownerName: string;
  /** The reader is the one who shared it. */
  own: boolean;
  teammate: Pick<Teammate, "id" | "name" | "title" | "avatarSeed" | "systemKind"> & { retired: boolean };
}

/** What a link shows. Every reason not to show it is the same `not_found`. */
export const openSharedChatOp = defineOperation({
  name: "chats.shares.open",
  capability: "teammates:view",
  effect: "read",
  agents: MEMBERS_DECISION,
  // Any string: one that is no link is as unavailable as a stopped one.
  input: z.object({ shareId: z.string() }),
  entities: () => [],
  run: async (ctx, { shareId }): Promise<SharedChat> => {
    requirePerson(ctx);
    const read = await ctx.db.readSharedChat(shareId);
    // A Member of two Organizations is refused the one they are not working in.
    if (!read || read.organizationId !== ctx.organizationId) {
      throw new OperationError("not_found", "Shared chat not found");
    }
    const { organizationId: _organization, memberId, teammateId, ...chat } = read;
    const [teammate, members] = await Promise.all([
      requireReadableTeammate(ctx, teammateId),
      ctx.db.listMembers(ctx.organizationId),
    ]);
    const owner = members.find((member) => member.userId === memberId);
    if (!owner) throw new OperationError("not_found", "Shared chat not found");
    return {
      ...chat,
      ownerName: workPerson(owner).name,
      own: memberId === ctx.userId,
      teammate: {
        id: teammate.id,
        name: teammate.name,
        title: teammate.title,
        avatarSeed: teammate.avatarSeed,
        systemKind: teammate.systemKind,
        retired: isTeammateRetired(teammate),
      },
    };
  },
});
