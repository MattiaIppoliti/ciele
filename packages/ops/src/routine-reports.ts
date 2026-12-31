import { z } from "zod";
import type { InboxConversation, InboxQuery, StoredMessage } from "@agent-hub/core";
import { TASK_STATUSES, addDays, memberDisplayName, messageText, taskKey } from "@agent-hub/core";
import { findOpenImprovementForConversation } from "@agent-hub/db";
import { lastVisitorQuestion } from "./improvements";
import { readInboxSummaryWindowOp } from "./inbox";
import { defineOperation, type OperationContext } from "./operation";
import { listTasksOp } from "./tasks";
import { readableProjects } from "./work-access";

const ROUTINE_REPORT = { withheld: "Made for a Teammate's Routine, over all its grant reaches. Ciele AI has the filtered reads of its Member." };

/**
 * The three reads behind the ready Routines.
 *
 * A Routine is a sentence, and a sentence alone cannot make these reports: an
 * action's result reaches the model cut at 8,000 characters, the model is not
 * told today's date, and `tasks.list` answers with ids. So each report is one
 * call with no arguments that is already dated, named, ordered and short. The
 * model writes the text; what is in it is decided here.
 */

/** Under the runtime's 8,000 (`ACTION_RESULT_MAX_CHARS`), or the end is cut off. */
const REPORT_MAX_CHARS = 7_500;
const PERIOD_DAYS = 7;
const WINDOW_LIMIT = 1_000;

export interface ReportFrame {
  /** When it was read, so a run never has to guess the date. */
  asOf: string;
  /** Start of the period the counts cover; null when the report has none. */
  from: string | null;
  total: number;
  /** Found but not listed. */
  omitted: number;
}

export type OpenConversationsDigest = ReportFrame & {
  newInPeriod: number;
  escalatedInPeriod: number;
  ratedDownInPeriod: number;
  items: {
    title: string;
    assistant: string;
    updatedAt: string;
    reason: "open" | "escalated" | "waiting";
    link: string;
  }[];
};

export type KnowledgeGaps = ReportFrame & {
  items: {
    question: string;
    reason: "rated_down" | "escalated";
    /** The open Improvement already on it, or null. */
    improvement: string | null;
    link: string;
  }[];
};

export type OverdueTasks = ReportFrame & {
  items: {
    id: string;
    key: string;
    title: string;
    project: string;
    assignee: string | null;
    dueDate: string;
    daysOverdue: number;
    /** Whether this run should leave a reminder on it. */
    remind: boolean;
    link: string;
  }[];
};

const clip = (text: string, max: number) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
};

const conversationLink = (id: string) => `/inbox?conversation=${encodeURIComponent(id)}`;

/** Drops items from the end until the whole report fits, and says how many. */
function fitted<T extends ReportFrame & { items: unknown[] }>(report: T): T {
  const items = [...report.items];
  let fit = { ...report, items, omitted: report.total - items.length };
  while (items.length && JSON.stringify(fit).length > REPORT_MAX_CHARS) {
    items.pop();
    fit = { ...report, items, omitted: report.total - items.length };
  }
  return fit;
}

const periodStart = (now: Date) => new Date(now.getTime() - PERIOD_DAYS * 86_400_000).toISOString();

async function conversationsSince(
  ctx: OperationContext,
  since: string,
  query: InboxQuery = {}
): Promise<InboxConversation[]> {
  const { conversations } = await readInboxSummaryWindowOp.run(ctx, {
    // The Inbox filters by whole day, so the first day is cut to the hour here.
    query: { ...query, from: since.slice(0, 10) },
    limit: WINDOW_LIMIT,
  });
  return conversations.filter((row) => Date.parse(row.updatedAt) >= Date.parse(since));
}

const escalatedSince = (row: InboxConversation, since: string) =>
  Boolean(row.metadata.escalated) &&
  Date.parse(row.metadata.escalatedAt ?? row.updatedAt) >= Date.parse(since);

export const openConversationsDigestOp = defineOperation({
  name: "inbox.conversations.digest",
  capability: "inbox:view",
  effect: "read",
  agents: ROUTINE_REPORT,
  input: z.object({}),
  entities: () => [],
  run: async (ctx): Promise<OpenConversationsDigest> => {
    const now = new Date();
    const from = periodStart(now);
    const [recent, ratedDown, open] = await Promise.all([
      conversationsSince(ctx, from),
      conversationsSince(ctx, from, { feedback: "down" }),
      // Open work of any date: the oldest is what a digest is for.
      readInboxSummaryWindowOp.run(ctx, { query: { status: "open" }, limit: WINDOW_LIMIT }),
    ]);
    const items = open.conversations
      .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
      .slice(0, 15)
      .map((row) => ({
        title: clip(row.title || "Untitled conversation", 160),
        assistant: clip(row.assistantTitle, 80),
        updatedAt: row.updatedAt,
        reason:
          row.operator?.state === "waiting"
            ? ("waiting" as const)
            : row.metadata.escalated
              ? ("escalated" as const)
              : ("open" as const),
        link: conversationLink(row.id),
      }));
    return fitted({
      asOf: now.toISOString(),
      from,
      total: open.conversations.length,
      omitted: 0,
      newInPeriod: recent.filter((row) => Date.parse(row.createdAt) >= Date.parse(from)).length,
      escalatedInPeriod: recent.filter((row) => escalatedSince(row, from)).length,
      ratedDownInPeriod: ratedDown.length,
      items,
    });
  },
});

/** What the Visitor asked: before the first answer rated down, else their last message. */
function gapQuestion(messages: StoredMessage[]): string {
  const flagged = messages.find((message) => message.role === "assistant" && message.feedback === -1);
  const before = flagged ? lastVisitorQuestion(messages, flagged.id) : "";
  if (before) return before;
  const last = messages.filter((message) => message.role === "user").at(-1);
  return messageText(last?.content ?? [], " ").trim();
}

export const knowledgeGapsOp = defineOperation({
  name: "improvements.gaps",
  capability: "improvements:view",
  effect: "read",
  agents: ROUTINE_REPORT,
  input: z.object({}),
  entities: () => [],
  run: async (ctx): Promise<KnowledgeGaps> => {
    const now = new Date();
    const from = periodStart(now);
    const [ratedDown, escalated] = await Promise.all([
      conversationsSince(ctx, from, { feedback: "down" }),
      conversationsSince(ctx, from, { escalation: "escalated" }),
    ]);
    // Rated down last, so it is the reason kept for a Conversation that is both.
    const found = new Map<string, { row: InboxConversation; reason: "rated_down" | "escalated" }>();
    for (const row of escalated) if (escalatedSince(row, from)) found.set(row.id, { row, reason: "escalated" });
    for (const row of ratedDown) found.set(row.id, { row, reason: "rated_down" });
    const newest = [...found.values()]
      .sort((a, b) => b.row.updatedAt.localeCompare(a.row.updatedAt))
      .slice(0, 20);
    const items = await Promise.all(
      newest.map(async ({ row, reason }) => {
        const [messages, improvement] = await Promise.all([
          ctx.db.listMessages(row.id),
          findOpenImprovementForConversation(ctx.db, row.id),
        ]);
        return {
          question: clip(gapQuestion(messages) || row.title || "No question was recorded", 200),
          reason,
          improvement: improvement ? `IMP-${improvement.seq}` : null,
          link: conversationLink(row.id),
        };
      })
    );
    return fitted({ asOf: now.toISOString(), from, total: found.size, omitted: 0, items });
  },
});

/** Reminders one run may leave, so a neglected board does not become a flood. */
const REMINDER_CAP = 10;

export const overdueTasksOp = defineOperation({
  name: "tasks.overdue",
  capability: "projects:view",
  effect: "read",
  agents: ROUTINE_REPORT,
  input: z.object({}),
  entities: () => [],
  run: async (ctx): Promise<OverdueTasks> => {
    const now = new Date();
    const today = now.toISOString().slice(0, 10);
    const [page, projects, members, reminders] = await Promise.all([
      listTasksOp.run(ctx, {
        // A Task due today is not late yet.
        dueTo: addDays(today, -1),
        status: TASK_STATUSES.filter((status) => status !== "done"),
        limit: WINDOW_LIMIT,
      }),
      readableProjects(ctx),
      ctx.db.listMembers(ctx.organizationId),
      ctx.teammate
        ? ctx.db
            .table("taskComments")
            .list(
              { organizationId: ctx.organizationId, authorTeammateId: ctx.teammate.id },
              { orderBy: "createdAt", ascending: false, limit: 500 }
            )
        : Promise.resolve([]),
    ]);
    const projectOf = new Map(projects.map((project) => [project.id, project]));
    const nameOf = new Map(members.map((member) => [member.userId, memberDisplayName(member)]));
    // Any comment of its own counts, deleted ones too: somebody who removed a
    // reminder did not ask for another one tomorrow.
    const weekAgo = Date.parse(periodStart(now));
    const reminded = new Set(
      reminders.filter((comment) => Date.parse(comment.createdAt) > weekAgo).map((comment) => comment.taskId)
    );
    let left = REMINDER_CAP;
    const items = page.items
      .flatMap((task) => (task.dueDate ? [{ ...task, dueDate: task.dueDate }] : []))
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
      .slice(0, 25)
      .map((task) => {
        const project = projectOf.get(task.projectId);
        const remind = Boolean(task.assigneeMemberId) && !reminded.has(task.id) && left > 0;
        if (remind) left -= 1;
        return {
          id: task.id,
          key: taskKey(project?.key ?? "", task.seq),
          title: clip(task.title, 90),
          project: clip(project?.name ?? "", 40),
          assignee: task.assigneeMemberId ? clip(nameOf.get(task.assigneeMemberId) ?? "A former Member", 60) : null,
          dueDate: task.dueDate,
          daysOverdue: Math.round((Date.parse(today) - Date.parse(task.dueDate)) / 86_400_000),
          remind,
          link: `/tasks/${encodeURIComponent(task.id)}`,
        };
      });
    return fitted({ asOf: now.toISOString(), from: null, total: page.items.length, omitted: 0, items });
  },
});
