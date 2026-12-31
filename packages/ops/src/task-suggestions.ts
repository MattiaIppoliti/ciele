import { z } from "zod";
import type { Task, TaskStatus, TaskSuggestion } from "@agent-hub/core";
import { closestTitle, summarizableMessages, taskKey } from "@agent-hub/core";
import { aiRefusal } from "./inbox";
import { requireImprovement } from "./improvements";
import { meetingTranscript, requireWritableMeeting } from "./meetings";
import { OperationError, authorizeOperation, defineOperation, type OperationContext, type OperationPorts } from "./operation";
import { requireTaskConversation } from "./tasks";
import { readableProjects, requireWritableProject } from "./work-access";
import { workId as id } from "./work-schemas";

/**
 * Tasks suggested by AI. Reads one source, answers a list and stores nothing:
 * the Member reviews it and creates each row they keep with `tasks.create`.
 */

/** Titles handed to the model, the newest first. */
const MAX_EXISTING = 100;

export interface SuggestedTask extends TaskSuggestion {
  /** A Task the caller can read that looks like the same work. */
  similar: { id: string; key: string; title: string; status: TaskStatus } | null;
}

const suggestSchema = z.discriminatedUnion("source", [
  z.object({ source: z.literal("conversation"), id }),
  z.object({ source: z.literal("project"), id }),
  z.object({ source: z.literal("improvement"), id }),
  z.object({ source: z.literal("meeting"), id }),
  z.object({ source: z.literal("text"), text: z.string().trim().min(1).max(20_000), projectId: id.optional() }),
]);

type SuggestInput = z.infer<typeof suggestSchema>;

/** The words to read, for a caller who may read them, and which Tasks already track them. */
async function readSource(
  ctx: OperationContext,
  input: SuggestInput
): Promise<
  Pick<Parameters<NonNullable<OperationPorts["suggestTasks"]>>[0], "text" | "messages" | "conversation" | "improvementId"> & {
    tracks: (task: Task) => boolean;
  }
> {
  switch (input.source) {
    case "conversation": {
      const conversation = await requireTaskConversation(ctx, input.id, "inbox:triage");
      const messages = await ctx.db.listMessages(conversation.id);
      if (!summarizableMessages(messages).length) {
        throw new OperationError("invalid_input", "This conversation has no messages to read.");
      }
      return {
        text: "",
        messages,
        conversation: { id: conversation.id, assistantId: conversation.assistantId! },
        tracks: (task) => task.conversationId === conversation.id,
      };
    }
    case "project": {
      const { project } = await requireWritableProject(ctx, input.id);
      if (!project.description.trim()) {
        throw new OperationError("invalid_input", "Write a description of the project first.");
      }
      return {
        text: `${project.name}\n\n${project.description}`,
        messages: [],
        conversation: null,
        tracks: (task) => task.projectId === project.id,
      };
    }
    case "improvement": {
      const allowed = await authorizeOperation(ctx, { name: "tasks.improvement", capability: "improvements:view" }, {});
      if (!allowed.allowed) throw new OperationError("not_found", "Improvement not found");
      const improvement = await requireImprovement(ctx, input.id);
      const fix = await ctx.db.getImprovementProposal(improvement.id);
      return {
        text: [
          improvement.title,
          improvement.description,
          // A dismissed fix is one somebody decided against.
          ...(fix && fix.status !== "dismissed"
            ? [`Suggested fix:\n${fix.payload.draftQuestion}\n${fix.payload.draftAnswer}`, fix.payload.rationale]
            : []),
        ]
          .filter((part) => part.trim())
          .join("\n\n"),
        messages: [],
        conversation: null,
        improvementId: improvement.id,
        tracks: (task) => task.improvementId === improvement.id,
      };
    }
    case "meeting": {
      const { meeting } = await requireWritableMeeting(ctx, input.id);
      const transcript = await meetingTranscript(ctx, meeting.id);
      const words = [meeting.summary, meeting.decisions.map((decision) => `- ${decision}`).join("\n"), transcript?.body ?? ""];
      if (!words.some((part) => part.trim())) {
        throw new OperationError("invalid_input", "Add a transcript or a summary first.");
      }
      return {
        text: [`${meeting.title} (${meeting.metOn})`, ...words].filter((part) => part.trim()).join("\n\n"),
        messages: [],
        conversation: null,
        tracks: (task) => task.meetingId === meeting.id,
      };
    }
    case "text": {
      if (input.projectId) await requireWritableProject(ctx, input.projectId);
      return {
        text: input.text,
        messages: [],
        conversation: null,
        tracks: (task) => task.projectId === input.projectId,
      };
    }
  }
}

export const suggestTasksOp = defineOperation({
  name: "tasks.suggest",
  capability: "projects:edit",
  effect: "read",
  agents: { withheld: "Another model's list, made to be reviewed on a screen. An agent reads the source and creates the Tasks itself." },
  input: suggestSchema,
  entities: () => [],
  run: async (ctx, input): Promise<SuggestedTask[]> => {
    const { tracks, ...source } = await readSource(ctx, input);
    if (!ctx.ports?.suggestTasks) {
      throw new OperationError("invalid_input", "Suggesting tasks is not available on this surface");
    }
    const [projects, rows] = await Promise.all([
      readableProjects(ctx),
      ctx.db.table("tasks").list({ organizationId: ctx.organizationId }),
    ]);
    const keys = new Map(projects.map((project) => [project.id, project.key]));
    const tasks = rows.filter((task) => !task.archivedAt && keys.has(task.projectId));
    const result = await ctx.ports.suggestTasks({
      source: input.source,
      ...source,
      existing: tasks.filter(tracks).slice(-MAX_EXISTING).map((task) => task.title),
      memberId: ctx.userId,
      signal: ctx.signal,
    });
    if (!result.ok) throw aiRefusal(result, "Could not suggest tasks. Try again.");
    return result.suggestions.map((suggestion) => {
      const same = closestTitle(suggestion.title, tasks);
      return {
        ...suggestion,
        similar: same && {
          id: same.id,
          key: taskKey(keys.get(same.projectId)!, same.seq),
          title: same.title,
          status: same.status,
        },
      };
    });
  },
});
