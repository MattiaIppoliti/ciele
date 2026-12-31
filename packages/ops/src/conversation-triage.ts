import { z } from "zod";
import type { Conversation, ConversationTriage, TaskLabel } from "@agent-hub/core";
import {
  CONVERSATION_STATUS_LABELS,
  MAX_CONVERSATION_LABELS,
  NO_TRIAGE,
  TASK_PRIORITIES,
  TASK_PRIORITY_LABELS,
  effectiveOperatorState,
  memberDisplayName,
} from "@agent-hub/core";
import { describeAuditChange } from "./audit";
import { OperationError, authorizeOperation, defineOperation, type OperationContext } from "./operation";
import { raiseConversationAssignments } from "./member-notifications";
import { membersWhoCan } from "./members-who-can";
import { workPerson, type WorkPerson } from "./work-access";

/**
 * Status, priority, Labels and assignee on Conversations: Members sorting the
 * Inbox as work. Console and Ciele AI only, no machine route.
 *
 * What opens a Conversation by itself (an escalation, a wait, a takeover, a new
 * Visitor message in a closed one) is the database's, not an operation's.
 */

const ids = z.array(z.string().min(1)).min(1).max(100);
const labelIds = z.array(z.string().min(1)).max(MAX_CONVERSATION_LABELS);

const patchSchema = z
  .object({
    status: z.enum(["open", "closed"]).nullable().optional(),
    priority: z.enum(TASK_PRIORITIES).optional(),
    assigneeId: z.string().min(1).nullable().optional(),
    addLabelIds: labelIds.optional(),
    removeLabelIds: labelIds.optional(),
  })
  .refine((patch) => Object.values(patch).some((value) => value !== undefined), "Say what to change");

/** One real change of assignee, for whoever tells people about it. */
export interface ConversationAssignment {
  conversationId: string;
  assistantId: string;
  fromMemberId: string | null;
  toMemberId: string | null;
  actorMemberId: string;
  at: string;
}

export interface TriagedConversation {
  id: string;
  assistantId: string;
  triage: ConversationTriage;
}

export interface TriageConversationsResult {
  conversations: TriagedConversation[];
  /** A close leaves out a Conversation somebody answers or waits in. */
  skipped: { id: string; reason: "held" | "waiting"; holderName: string | null }[];
  assignments: ConversationAssignment[];
}

/** The Conversations, refused unless all belong to one Assistant the caller can open. */
async function requireOneAssistant(ctx: OperationContext, wanted: readonly string[]) {
  const conversations = await Promise.all(wanted.map((id) => ctx.db.getConversation(id)));
  const assistantIds = new Set(conversations.map((row) => row?.assistantId ?? null));
  if (assistantIds.has(null)) throw new OperationError("not_found", "Conversation not found");
  if (assistantIds.size > 1) {
    throw new OperationError("invalid_input", "Change the conversations of one assistant at a time");
  }
  const assistantId = [...assistantIds][0]!;
  if ((await ctx.db.getAssistant(assistantId))?.organizationId !== ctx.organizationId) {
    throw new OperationError("not_found", "Conversation not found");
  }
  return { assistantId, conversations: conversations as Conversation[] };
}

function organizationLabels(ctx: OperationContext): Promise<TaskLabel[]> {
  return ctx.db
    .table("taskLabels")
    .list({ organizationId: ctx.organizationId }, { orderBy: "name", ascending: true });
}

export const triageConversationsOp = defineOperation({
  name: "inbox.conversations.triage",
  capability: "inbox:triage",
  // Every id shares one Assistant, so the first one's Role answers for all.
  assistant: async (ctx, input) => {
    const first = (input as { ids?: string[] }).ids?.[0];
    return first ? ((await ctx.db.getConversation(first))?.assistantId ?? null) : null;
  },
  effect: "write",
  agents: "offered",
  input: z.object({ ids, patch: patchSchema }),
  entities: () => [{ kind: "inboxTriage" as const }],
  run: async (ctx, input): Promise<TriageConversationsResult> => {
    const wanted = [...new Set(input.ids)];
    const { patch } = input;
    const { assistantId, conversations } = await requireOneAssistant(ctx, wanted);
    if (conversations.some((row) => !row.triage)) {
      throw new OperationError("invalid_input", "This is not available yet. Try again in a few minutes.");
    }
    const [members, labels] = await Promise.all([
      patch.assigneeId !== undefined ? ctx.db.listMembers(ctx.organizationId) : [],
      patch.addLabelIds?.length || patch.removeLabelIds?.length ? organizationLabels(ctx) : [],
    ]);
    const memberName = (id: string | null) => {
      const member = members.find((row) => row.userId === id);
      return member ? memberDisplayName(member) : null;
    };
    if (patch.assigneeId && !(await membersWhoCan(ctx, assistantId, "inbox:triage")).includes(patch.assigneeId)) {
      throw new OperationError("invalid_input", `${memberName(patch.assigneeId) ?? "That person"} cannot open this conversation.`);
    }
    if (patch.addLabelIds?.some((id) => !labels.some((label) => label.id === id))) {
      throw new OperationError("not_found", "Label not found");
    }
    if (patch.addLabelIds?.length) {
      const removed = new Set(patch.removeLabelIds);
      const most = Math.max(
        ...conversations.map(
          (row) => [...new Set([...row.triage!.labelIds, ...patch.addLabelIds!])].filter((id) => !removed.has(id)).length
        )
      );
      if (most > MAX_CONVERSATION_LABELS) {
        throw new OperationError("invalid_input", `A conversation can have at most ${MAX_CONVERSATION_LABELS} labels.`);
      }
    }

    const written = await ctx.db.triageConversations({ ids: wanted, patch, actorId: ctx.userId || null });
    const after = new Map(written.map((row) => [row.id, row]));
    const now = new Date();
    const skipped = await Promise.all(
      conversations
        .filter((row) => !after.has(row.id))
        .map(async (row) => {
          // Read again: a takeover may have won the race with this close.
          const operator = (await ctx.db.getConversation(row.id))?.operator ?? row.operator;
          const state = effectiveOperatorState(operator, now);
          if (patch.status !== "closed" || state === "ai") {
            throw new OperationError("conflict", "Could not save the change. Try again.");
          }
          return { id: row.id, reason: state, holderName: state === "held" ? (operator?.memberName ?? null) : null };
        })
    );
    const changed = conversations.filter((row) => after.has(row.id));
    describeTriage(changed, after, { memberName, labels });
    const assignments = changed.flatMap((before): ConversationAssignment[] => {
      const triage = after.get(before.id)!.triage ?? NO_TRIAGE;
      const fromMemberId = before.triage!.assigneeMemberId;
      if (triage.assigneeMemberId === fromMemberId) return [];
      return [
        {
          conversationId: before.id,
          assistantId,
          fromMemberId,
          toMemberId: triage.assigneeMemberId,
          actorMemberId: ctx.userId,
          at: triage.assignedAt ?? now.toISOString(),
        },
      ];
    });
    await raiseConversationAssignments(ctx, assignments);
    return {
      conversations: changed.map(({ id }) => ({ id, assistantId, triage: after.get(id)!.triage ?? NO_TRIAGE })),
      skipped,
      assignments,
    };
  },
});

/** Names the Conversation by its id only: a title and a name are the Visitor's words. */
function describeTriage(
  changed: readonly Conversation[],
  after: ReadonlyMap<string, Conversation>,
  names: { memberName: (id: string | null) => string | null; labels: readonly TaskLabel[] }
): void {
  if (changed.length !== 1) {
    if (changed.length) describeAuditChange({ target: { label: `${changed.length} conversations` } });
    return;
  }
  const row = changed[0]!;
  const [from, to] = [row.triage!, after.get(row.id)!.triage ?? NO_TRIAGE];
  const status = (triage: ConversationTriage) => (triage.status ? CONVERSATION_STATUS_LABELS[triage.status] : "No status");
  const labelNames = (triage: ConversationTriage) =>
    triage.labelIds.map((id) => names.labels.find((label) => label.id === id)?.name ?? "Label");
  describeAuditChange({
    target: { label: `Conversation ${row.id}` },
    changes: {
      ...(from.status !== to.status ? { Status: { before: status(from), after: status(to) } } : {}),
      ...(from.priority !== to.priority
        ? { Priority: { before: TASK_PRIORITY_LABELS[from.priority], after: TASK_PRIORITY_LABELS[to.priority] } }
        : {}),
      ...(from.assigneeMemberId !== to.assigneeMemberId
        ? {
            Assignee: {
              before: names.memberName(from.assigneeMemberId),
              after: names.memberName(to.assigneeMemberId),
            },
          }
        : {}),
      ...(from.labelIds.join() !== to.labelIds.join() ? { Labels: { before: labelNames(from), after: labelNames(to) } } : {}),
    },
  });
}

export interface TriageOptions {
  /** Every Member, to name an assignee under their current name. */
  people: WorkPerson[];
  /** The Members who can be assigned on every Assistant asked about. */
  assignableIds: string[];
  labels: TaskLabel[];
  /** The Assistants asked about on which the caller may change anything. */
  editableAssistantIds: string[];
}

/**
 * What the triage pickers and the list rows name. It reads Labels itself, so a
 * Role without `projects:view` still sees them on a Conversation.
 */
export const listTriageOptionsOp = defineOperation({
  name: "inbox.triage.options",
  capability: "inbox:view",
  effect: "read",
  agents: "offered",
  input: z.object({ assistantIds: z.array(z.string().min(1)).max(20) }),
  entities: () => [],
  run: async (ctx, input): Promise<TriageOptions> => {
    const asked = [...new Set(input.assistantIds)];
    const [members, labels, can, editable] = await Promise.all([
      ctx.db.listMembers(ctx.organizationId),
      organizationLabels(ctx),
      Promise.all(asked.map((assistantId) => membersWhoCan(ctx, assistantId, "inbox:triage"))),
      Promise.all(
        asked.map((assistantId) =>
          authorizeOperation(
            ctx,
            { name: triageConversationsOp.name, capability: triageConversationsOp.capability, assistant: async () => assistantId },
            undefined
          )
        )
      ),
    ]);
    return {
      people: members.map(workPerson),
      assignableIds: can.length
        ? members.map((member) => member.userId).filter((id) => can.every((list) => list.includes(id)))
        : [],
      labels,
      editableAssistantIds: asked.filter((_id, index) => editable[index]!.allowed),
    };
  },
});
