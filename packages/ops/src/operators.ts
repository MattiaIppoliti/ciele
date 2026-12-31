import { z } from "zod";
import type { Conversation, ConversationEmail, EmailStatus, OperatorDraftResult, ResponseTarget, StoredMessage } from "@agent-hub/core";
import { AI_OPERATOR, EMAIL_RESEND_HOURS, OPERATOR_REPLY_MAX_CHARS, mostUrgentTarget, roleAllowsCapability, waitingQueue } from "@agent-hub/core";
import type { OperationContext } from "./operation";
import { OperationError, defineOperation } from "./operation";
import { requireConversation } from "./inbox";
import { assignWaitingConversations } from "./operator-staffing";

const ANSWERS_AS_A_PERSON = { withheld: "The Visitor is answered under a Member's name, so the Member does it (#1082)." };
const EMAIL_TO_A_MEMBER = { withheld: "An email is a stranger's words sent to a Member, and sending one again is that Member's act." };

/**
 * A Member answering a Visitor from the Inbox (#1082).
 *
 * Take over, reply and release are their own capability, `operate`, a named
 * check rather than a rung on the Role ladder: the Support Agent Role (#1086)
 * may do this and nothing else an Editor may. None of the three is in a
 * Teammate's curated catalogue, a Visitor is answered by a person here.
 */

/** The name the Visitor sees beside an operator's reply. */
function operatorName(ctx: OperationContext): string {
  const name = ctx.actorName?.trim();
  if (name) return name;
  const email = ctx.actorEmail?.trim();
  if (email) return email.split("@")[0]!;
  return "Support";
}

function requireUser(ctx: OperationContext): string {
  if (!ctx.userId) {
    throw new OperationError("invalid_input", "Taking over a conversation needs a signed-in Member");
  }
  return ctx.userId;
}

/** The Conversation, refused unless this Member holds it. */
async function requireHeldConversation(ctx: OperationContext, id: string, userId: string, notHeld: string) {
  const conversation = await requireConversation(ctx, id);
  const operator = conversation.operator;
  if (operator?.state !== "held" || operator.memberId !== userId) {
    throw new OperationError(
      "conflict",
      operator?.state === "held"
        ? `${operator.memberName ?? "Another Member"} is answering this conversation`
        : notHeld
    );
  }
  return { conversation, operator };
}

export interface TakeOverResult {
  conversation: Conversation;
  /** The "joined the conversation" line, shown to the Visitor and in the Inbox. */
  line: StoredMessage;
}

export const takeOverConversationOp = defineOperation({
  name: "inbox.conversations.takeover",
  capability: "inbox:operate",
  assistant: async (ctx, input) => { const ref = input as { id?: string; conversationId?: string }; const id = ref.conversationId ?? ref.id; return id ? (await ctx.db.getConversation(id))?.assistantId ?? null : null; },
  effect: "write",
  agents: ANSWERS_AS_A_PERSON,
  input: z.object({ id: z.string().min(1) }),
  entities: () => [{ kind: "inbox" as const }],
  run: async (ctx, { id }): Promise<TakeOverResult> => {
    const userId = requireUser(ctx);
    const existing = await requireConversation(ctx, id);
    const name = operatorName(ctx);
    const conversation = await ctx.db.takeOverConversation({
      conversationId: id,
      memberId: userId,
      memberName: name,
      now: new Date().toISOString(),
    });
    if (!conversation) {
      const holder = (await ctx.db.getConversation(id))?.operator ?? existing.operator;
      throw new OperationError(
        "conflict",
        holder?.memberId === userId
          ? "You already hold this conversation"
          : `${holder?.memberName ?? "Another Member"} is already answering this conversation`
      );
    }
    const line = await ctx.db.appendOperatorMessage({
      conversationId: id,
      role: "system",
      text: `${name} joined the conversation`,
      authorMemberId: userId,
      authorName: name,
    });
    return { conversation, line };
  },
});

/** Sends a saved reply. The text is safe by now, so a failure is a status. */
async function sendEmail(ctx: OperationContext, messageId: string): Promise<EmailStatus> {
  try {
    return (await requireEmailPort(ctx).send(messageId)).status;
  } catch {
    return "failed";
  }
}

function requireEmailPort(ctx: OperationContext) {
  const port = ctx.ports?.inboundEmail;
  if (!port) throw new OperationError("invalid_input", "Email is not set up here, so this reply cannot be sent");
  return port;
}

/** A saved reply; `emailStatus` when it answers an email. */
export type OperatorReply = StoredMessage & { emailStatus?: EmailStatus };

export const replyToConversationOp = defineOperation({
  name: "inbox.conversations.reply",
  capability: "inbox:operate",
  assistant: async (ctx, input) => { const ref = input as { id?: string; conversationId?: string }; const id = ref.conversationId ?? ref.id; return id ? (await ctx.db.getConversation(id))?.assistantId ?? null : null; },
  // It reaches a Visitor, which is what consequential means.
  effect: "consequential",
  agents: ANSWERS_AS_A_PERSON,
  input: z.object({
    id: z.string().min(1),
    text: z.string().trim().min(1).max(OPERATOR_REPLY_MAX_CHARS),
  }),
  entities: () => [{ kind: "inbox" as const }],
  run: async (ctx, { id, text }): Promise<OperatorReply> => {
    const userId = requireUser(ctx);
    const { conversation, operator } = await requireHeldConversation(ctx, id, userId, "Take the conversation over before replying");
    const byEmail = conversation.metadata.origin === "email";
    // Before the save: a reply nobody can send must not look like an answer.
    if (byEmail) requireEmailPort(ctx);
    const message = await ctx.db.appendOperatorMessage({
      conversationId: id,
      role: "operator",
      text,
      authorMemberId: userId,
      authorName: operator.memberName ?? operatorName(ctx),
    });
    return byEmail ? { ...message, emailStatus: await sendEmail(ctx, message.id) } : message;
  },
});

/** A send takes at most 20 seconds, so an older one that says "sending" was interrupted. */
const SENDING_MS = 30_000;

const messageAssistant = async (ctx: OperationContext, input: unknown) => {
  const message = await ctx.db.getMessage((input as { messageId: string }).messageId);
  return message ? ((await ctx.db.getConversation(message.conversationId))?.assistantId ?? null) : null;
};

/** The message, refused unless it belongs to an email Conversation of this Organization. */
async function requireEmailMessage(ctx: OperationContext, messageId: string): Promise<StoredMessage> {
  const message = await ctx.db.getMessage(messageId);
  const conversation = message ? await requireConversation(ctx, message.conversationId) : null;
  if (!message || conversation?.metadata.origin !== "email") {
    throw new OperationError("not_found", "Email not found");
  }
  return message;
}

/** Sends a reply again that never left. */
export const resendEmailOp = defineOperation({
  name: "inbox.conversations.resendEmail",
  capability: "inbox:operate",
  assistant: messageAssistant,
  effect: "consequential",
  agents: EMAIL_TO_A_MEMBER,
  input: z.object({ messageId: z.string().min(1) }),
  entities: () => [{ kind: "inbox" as const }],
  run: async (ctx, { messageId }): Promise<{ emailStatus: EmailStatus }> => {
    const userId = requireUser(ctx);
    const message = await requireEmailMessage(ctx, messageId);
    await requireHeldConversation(ctx, message.conversationId, userId, "Take the conversation over before replying");
    requireEmailPort(ctx);
    if (message.role !== "operator") throw new OperationError("invalid_input", "Only a reply can be sent again");
    // No row: the send was interrupted before it started.
    const status = (await ctx.db.table("emailMessages").get(messageId))?.status ?? "sending";
    const age = Date.now() - Date.parse(message.createdAt);
    if (status === "sent" || status === "bounced") {
      throw new OperationError("conflict", "This reply was already sent");
    }
    if (status === "sending" && age < SENDING_MS) throw new OperationError("conflict", "This reply is being sent");
    if (age > EMAIL_RESEND_HOURS * 60 * 60_000) {
      throw new OperationError("conflict", "Too late to try again. Write a new reply.");
    }
    return { emailStatus: await sendEmail(ctx, messageId) };
  },
});

export interface ConversationEmails {
  /** Whether a reply can be sent from here. */
  canSend: boolean;
  /** One per message that came or left by email, oldest first. */
  emails: ConversationEmail[];
}

/**
 * The email side of a Conversation. Its own read, not part of the review one:
 * Ciele AI may call that, and only the few email Conversations need this.
 */
export const listConversationEmailsOp = defineOperation({
  name: "inbox.conversations.emails",
  capability: "inbox:view",
  assistant: async (ctx, input) => (await ctx.db.getConversation((input as { id: string }).id))?.assistantId ?? null,
  effect: "read",
  agents: EMAIL_TO_A_MEMBER,
  input: z.object({ id: z.string().min(1) }),
  entities: () => [],
  run: async (ctx, { id }): Promise<ConversationEmails> => {
    const conversation = await requireConversation(ctx, id);
    return {
      canSend: !!ctx.ports?.inboundEmail,
      emails:
        conversation.metadata.origin === "email"
          ? await ctx.db.table("emailMessages").list({ organizationId: ctx.organizationId, conversationId: id })
          : [],
    };
  },
});

/** Where one file of an email can be downloaded now; null when it is gone. */
export const readEmailFileOp = defineOperation({
  name: "inbox.conversations.emailFile",
  capability: "inbox:view",
  assistant: messageAssistant,
  effect: "read",
  agents: EMAIL_TO_A_MEMBER,
  input: z.object({ messageId: z.string().min(1), fileId: z.string().min(1) }),
  entities: () => [],
  run: async (ctx, { messageId, fileId }): Promise<{ url: string | null }> => {
    await requireEmailMessage(ctx, messageId);
    const email = await ctx.db.table("emailMessages").get(messageId);
    if (!email?.providerEmailId || !email.attachments.some((file) => file.id === fileId)) {
      throw new OperationError("not_found", "File not found");
    }
    return { url: await requireEmailPort(ctx).fileUrl({ providerEmailId: email.providerEmailId, fileId }) };
  },
});

/**
 * A reply proposed to the Member who holds the Conversation. A read: it saves
 * nothing and reaches nobody, only {@link replyToConversationOp} does.
 */
export const draftConversationReplyOp = defineOperation({
  name: "inbox.conversations.draft",
  capability: "inbox:operate",
  assistant: async (ctx, input) => { const ref = input as { id?: string; conversationId?: string }; const id = ref.conversationId ?? ref.id; return id ? (await ctx.db.getConversation(id))?.assistantId ?? null : null; },
  effect: "read",
  agents: { withheld: "A draft is for the reply box of the Member who asked for it." },
  input: z.object({
    id: z.string().min(1),
    /** What the Member already typed, for the draft to complete. */
    started: z.string().max(OPERATOR_REPLY_MAX_CHARS).optional(),
  }),
  entities: () => [],
  run: async (ctx, { id, started }): Promise<OperatorDraftResult> => {
    const userId = requireUser(ctx);
    const { conversation } = await requireHeldConversation(ctx, id, userId, "Take the conversation over before you draft a reply");
    if (!ctx.ports?.draftOperatorReply) {
      throw new OperationError("invalid_input", "Drafting a reply is not available on this surface");
    }
    return ctx.ports.draftOperatorReply({
      conversation,
      memberId: userId,
      started: started?.trim() || null,
      signal: ctx.signal,
    });
  },
});

export interface ConversationLive {
  operator: Conversation["operator"] | null;
  /** Messages at or after `after`, oldest first; the caller de-duplicates by id. */
  messages: StoredMessage[];
}

/**
 * What the Inbox polls while a Conversation is held or waiting: who answers
 * it, and what arrived since the last look. Any Member may read it, like the
 * rest of the Inbox.
 */
export const readConversationLiveOp = defineOperation({
  name: "inbox.conversations.live",
  capability: "inbox:view",
  assistant: async (ctx, input) => { const ref = input as { id?: string; conversationId?: string }; const id = ref.conversationId ?? ref.id; return id ? (await ctx.db.getConversation(id))?.assistantId ?? null : null; },
  effect: "read",
  agents: "offered",
  input: z.object({ id: z.string().min(1), after: z.string().datetime({ offset: true }) }),
  entities: () => [],
  run: async (ctx, { id, after }): Promise<ConversationLive> => {
    const conversation = await requireConversation(ctx, id);
    return {
      // A Conversation nobody ever took over may carry no operator at all. It
      // is still the AI's: without a state the Inbox shows no Take over.
      operator: conversation.operator ?? AI_OPERATOR,
      messages: await ctx.db.listMessagesSince(id, after),
    };
  },
});

/** One row of the Inbox Waiting view (#1083). */
export interface WaitingConversation {
  conversationId: string;
  title: string;
  subjectId: string;
  helpDeskId: string | null;
  helpDeskName: string | null;
  waitingSince: string;
  waitedMs: number;
  expiresAt: string;
  /** The operator it was assigned to (#1084), or null while unassigned. */
  assignedMemberId: string | null;
  /** The running response clock that is due first, or null without one. */
  target: ResponseTarget | null;
}

/**
 * The Waiting view: Visitors who asked for a person through a Live operator
 * channel and are still waiting, oldest first. A wait that ran out is gone
 * from it, the Conversation is the AI's again. Its length is the sidebar
 * badge, so one read answers both.
 */
export const listWaitingConversationsOp = defineOperation({
  name: "inbox.conversations.waiting",
  capability: "inbox:view",
  effect: "read",
  agents: "offered",
  input: z.object({}),
  entities: () => [],
  run: async (ctx): Promise<WaitingConversation[]> => {
    const [conversations, desks] = await Promise.all([
      ctx.db.listOperatorConversations(ctx.organizationId),
      ctx.db.listHelpDesks(ctx.organizationId),
    ]);
    const deskNames = new Map(desks.map((desk) => [desk.id, desk.name]));
    const queue = waitingQueue(conversations, new Date());
    const targets = queue.length
      ? await ctx.db.listResponseTargets(ctx.organizationId, {
          conversationIds: queue.map((entry) => entry.conversation.id),
        })
      : [];
    return queue.map((entry) => ({
      conversationId: entry.conversation.id,
      title: entry.conversation.title,
      subjectId: entry.conversation.subjectId,
      helpDeskId: entry.conversation.operator?.waitingHelpDeskId ?? null,
      helpDeskName: deskNames.get(entry.conversation.operator?.waitingHelpDeskId ?? "") ?? null,
      waitingSince: entry.waitingSince,
      waitedMs: entry.waitedMs,
      expiresAt: entry.expiresAt,
      assignedMemberId: entry.conversation.operator?.assignedMemberId ?? null,
      target: mostUrgentTarget(targets.filter((row) => row.conversationId === entry.conversation.id)),
    }));
  },
});

export const releaseConversationOp = defineOperation({
  name: "inbox.conversations.release",
  capability: "inbox:operate",
  assistant: async (ctx, input) => { const ref = input as { id?: string; conversationId?: string }; const id = ref.conversationId ?? ref.id; return id ? (await ctx.db.getConversation(id))?.assistantId ?? null : null; },
  effect: "write",
  agents: ANSWERS_AS_A_PERSON,
  input: z.object({ id: z.string().min(1) }),
  entities: () => [{ kind: "inbox" as const }],
  run: async (ctx, { id }): Promise<TakeOverResult> => {
    const userId = requireUser(ctx);
    const existing = await requireConversation(ctx, id);
    // The holder releases their own; an admin may hand back one a colleague
    // left held, so a Conversation is never stuck without the AI.
    const asAdmin = roleAllowsCapability(ctx.role, "manageMembers");
    const conversation = await ctx.db.releaseConversation({
      conversationId: id,
      memberId: asAdmin ? null : userId,
    });
    if (!conversation) {
      throw new OperationError(
        "conflict",
        existing.operator?.state === "held"
          ? "Only the Member answering this conversation can hand it back"
          : "Nobody is answering this conversation"
      );
    }
    // The operator freed a slot: a waiting Visitor may now be assigned (#1084).
    await assignWaitingConversations(ctx.db, ctx.organizationId).catch(() => []);
    // The line names whoever held it; its author is whoever released it,
    // which is a different Member when an admin hands a colleague's back.
    const holder = existing.operator?.memberName ?? operatorName(ctx);
    const line = await ctx.db.appendOperatorMessage({
      conversationId: id,
      role: "system",
      text:
        existing.metadata.origin === "email"
          ? `${holder} stopped answering this email.`
          : `${holder} left the conversation. The assistant will answer from here.`,
      authorMemberId: userId,
      authorName: operatorName(ctx),
    });
    return { conversation, line };
  },
});
