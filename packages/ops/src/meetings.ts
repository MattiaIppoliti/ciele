import { z } from "zod";
import type { MeetingTranscript, Project, ProjectMeeting, Task } from "@agent-hub/core";
import {
  MEETING_DECISIONS_MAX,
  MEETING_DECISION_MAX_CHARS,
  MEETING_SUMMARY_MAX_CHARS,
  MEETING_TRANSCRIPT_MAX_CHARS,
  appendProjectDecisions,
  canReadProject,
  cleanTranscript,
  projectHasDecision,
} from "@agent-hub/core";
import { MemoryDocumentConflictError } from "@agent-hub/db";
import { describeAuditChange } from "./audit";
import { aiRefusal } from "./inbox";
import { OperationError, defineOperation, type OperationContext } from "./operation";
import { readableProjects, recordActivity, requireReadableProject, requireWritableProject } from "./work-access";
import { isoDay, workId as id } from "./work-schemas";

/**
 * Meetings: a Project's record of what was said, decided and handed out.
 *
 * The Project decides who reads and who writes. The audit log and the Work
 * Activity learn the title and nothing else, because the rest is colleagues'
 * speech and both outlive the Meeting.
 */

const title = z.string().trim().min(1, "A meeting needs a title.").max(200);
const attendeeIds = z.array(id).max(100);
const guests = z.string().trim().max(500);
const transcript = z.string().max(MEETING_TRANSCRIPT_MAX_CHARS, "A transcript can have up to 200,000 characters.");
const decisions = z.array(z.string().trim().min(1).max(MEETING_DECISION_MAX_CHARS)).max(MEETING_DECISIONS_MAX);

const meetingEntities = (projectId: string) => [{ kind: "project" as const, id: projectId }];

/** A Meeting the caller can see, or `not_found`, whatever hides it. */
async function requireReadableMeeting(
  ctx: OperationContext,
  meetingId: string
): Promise<{ meeting: ProjectMeeting; project: Project; memberIds: string[] }> {
  const meeting = await ctx.db.table("projectMeetings").get(meetingId);
  if (!meeting || meeting.organizationId !== ctx.organizationId) {
    throw new OperationError("not_found", "Meeting not found");
  }
  try {
    return { meeting, ...(await requireReadableProject(ctx, meeting.projectId)) };
  } catch (error) {
    if (error instanceof OperationError && error.code === "not_found") {
      throw new OperationError("not_found", "Meeting not found");
    }
    throw error;
  }
}

export async function requireWritableMeeting(ctx: OperationContext, meetingId: string) {
  const found = await requireReadableMeeting(ctx, meetingId);
  await requireWritableProject(ctx, found.project.id);
  return found;
}

/** The Meeting a Task came from, for a caller who can read it. */
export async function readableMeeting(
  ctx: OperationContext,
  meetingId: string | null
): Promise<{ id: string; title: string; projectId: string } | null> {
  if (!meetingId) return null;
  try {
    const { meeting } = await requireReadableMeeting(ctx, meetingId);
    return { id: meeting.id, title: meeting.title, projectId: meeting.projectId };
  } catch (error) {
    if (error instanceof OperationError && error.code === "not_found") return null;
    throw error;
  }
}

export async function meetingTranscript(ctx: OperationContext, meetingId: string): Promise<MeetingTranscript | null> {
  const [row] = await ctx.db.table("meetingTranscripts").list({ meetingId });
  return row ?? null;
}

/** People who were there: Members who can see the Project. One already listed may have left since. */
async function requireAttendees(
  ctx: OperationContext,
  project: Project,
  memberIds: readonly string[],
  ids: readonly string[],
  listed: readonly string[] = []
): Promise<string[]> {
  const unique = [...new Set(ids)];
  const added = unique.filter((userId) => !listed.includes(userId));
  if (added.length) {
    const members = new Map((await ctx.db.listMembers(ctx.organizationId)).map((member) => [member.userId, member]));
    for (const userId of added) {
      const member = members.get(userId);
      if (!member || !canReadProject(project, memberIds, { userId, role: member.role })) {
        throw new OperationError("invalid_input", "Everyone you add must be a Member who can see this project.");
      }
    }
  }
  return unique;
}

async function saveTranscript(ctx: OperationContext, meeting: ProjectMeeting, body: string): Promise<MeetingTranscript> {
  const current = await meetingTranscript(ctx, meeting.id);
  return current
    ? ctx.db.table("meetingTranscripts").update(current.id, { body, createdAt: new Date().toISOString() })
    : ctx.db.table("meetingTranscripts").insert({
        organizationId: ctx.organizationId,
        projectId: meeting.projectId,
        meetingId: meeting.id,
        body,
      });
}

// Reads ----------------------------------------------------------------------------

export interface MeetingListItem extends ProjectMeeting {
  /** Tasks created from it, of the ones the caller can see. */
  tasks: { done: number; total: number };
}

/** The Tasks that came from Meetings, in the Projects the caller can see. */
async function meetingTasks(
  ctx: OperationContext,
  filter: { meetingId?: string }
): Promise<{ task: Task; project: Project }[]> {
  const [projects, tasks] = await Promise.all([
    readableProjects(ctx, { includeArchived: true }),
    ctx.db.table("tasks").list({ organizationId: ctx.organizationId, ...filter }),
  ]);
  const byId = new Map(projects.map((project) => [project.id, project]));
  return tasks.flatMap((task) => {
    const project = byId.get(task.projectId);
    return project && task.meetingId && !task.archivedAt ? [{ task, project }] : [];
  });
}

export const listMeetingsOp = defineOperation({
  name: "meetings.list",
  capability: "projects:view",
  effect: "read",
  agents: "offered",
  input: z.object({ projectId: id }),
  entities: () => [],
  run: async (ctx, input): Promise<MeetingListItem[]> => {
    const { project } = await requireReadableProject(ctx, input.projectId);
    const meetings = await ctx.db.table("projectMeetings").list({ projectId: project.id });
    const linked = meetings.length ? await meetingTasks(ctx, {}) : [];
    return meetings
      .map((meeting) => {
        const own = linked.filter(({ task }) => task.meetingId === meeting.id);
        return { ...meeting, tasks: { done: own.filter(({ task }) => task.status === "done").length, total: own.length } };
      })
      .sort((a, b) => b.metOn.localeCompare(a.metOn) || b.createdAt.localeCompare(a.createdAt));
  },
});

export interface MeetingDetail {
  meeting: ProjectMeeting;
  project: Project;
  transcript: MeetingTranscript | null;
  tasks: Task[];
  /** The keys of the Projects those Tasks are in now. */
  projects: Pick<Project, "id" | "key">[];
  /** A private Project's Members (empty for an Organization-wide one), for who can be listed. */
  memberIds: string[];
  /** The decisions that are in the Project's document already. */
  recorded: string[];
}

export const getMeetingOp = defineOperation({
  name: "meetings.get",
  capability: "projects:view",
  effect: "read",
  agents: "offered",
  input: z.object({ id }),
  entities: () => [],
  run: async (ctx, input): Promise<MeetingDetail> => {
    const { meeting, project, memberIds } = await requireReadableMeeting(ctx, input.id);
    const [text, linked, document] = await Promise.all([
      meetingTranscript(ctx, meeting.id),
      meetingTasks(ctx, { meetingId: meeting.id }),
      meeting.decisions.length
        ? ctx.db.getMemoryDocument(ctx.organizationId, { scope: "project", projectId: project.id })
        : null,
    ]);
    const projects = new Map(linked.map((row) => [row.project.id, { id: row.project.id, key: row.project.key }]));
    return {
      meeting,
      project,
      transcript: text,
      tasks: linked.map((row) => row.task),
      projects: [...projects.values()],
      memberIds: [...memberIds],
      recorded: meeting.decisions.filter((decision) => projectHasDecision(document?.body ?? "", decision)),
    };
  },
});

// Writes ---------------------------------------------------------------------------

export const createMeetingOp = defineOperation({
  name: "meetings.create",
  capability: "projects:edit",
  effect: "write",
  agents: "offered",
  input: z.object({
    projectId: id,
    title,
    metOn: isoDay,
    attendeeIds: attendeeIds.optional(),
    guests: guests.optional(),
    transcript: transcript.optional(),
  }),
  entities: ({ projectId }) => meetingEntities(projectId),
  run: async (ctx, input): Promise<ProjectMeeting> => {
    const { project, memberIds } = await requireWritableProject(ctx, input.projectId);
    const meeting = await ctx.db.table("projectMeetings").insert({
      organizationId: ctx.organizationId,
      projectId: project.id,
      title: input.title,
      metOn: input.metOn,
      attendeeIds: await requireAttendees(ctx, project, memberIds, input.attendeeIds ?? []),
      guests: input.guests ?? "",
      createdBy: ctx.userId || null,
    });
    describeAuditChange({ target: { label: meeting.title } });
    const body = cleanTranscript("", input.transcript ?? "");
    if (body) {
      try {
        await saveTranscript(ctx, meeting, body);
      } catch (error) {
        // Half a Meeting would look saved while its words are gone.
        await ctx.db.table("projectMeetings").delete(meeting.id);
        throw error;
      }
    }
    await recordActivity(ctx, project.id, [{ verb: "meeting.added", data: { meetingTitle: meeting.title } }]);
    return meeting;
  },
});

export const updateMeetingOp = defineOperation({
  name: "meetings.update",
  capability: "projects:edit",
  effect: "write",
  agents: "offered",
  input: z.object({
    id,
    title: title.optional(),
    metOn: isoDay.optional(),
    attendeeIds: attendeeIds.optional(),
    guests: guests.optional(),
    summary: z.string().trim().max(MEETING_SUMMARY_MAX_CHARS).optional(),
    decisions: decisions.optional(),
  }),
  entities: (_input, result: ProjectMeeting) => meetingEntities(result.projectId),
  run: async (ctx, { id: meetingId, ...patch }): Promise<ProjectMeeting> => {
    const { meeting, project, memberIds } = await requireWritableMeeting(ctx, meetingId);
    const next = await ctx.db.table("projectMeetings").update(meeting.id, {
      ...patch,
      ...(patch.attendeeIds
        ? { attendeeIds: await requireAttendees(ctx, project, memberIds, patch.attendeeIds, meeting.attendeeIds) }
        : {}),
      // Words a Member changed are theirs.
      ...(patch.summary !== undefined || patch.decisions !== undefined ? { notesModel: null } : {}),
    });
    describeAuditChange({ target: { label: next.title } });
    return next;
  },
});

export const deleteMeetingOp = defineOperation({
  name: "meetings.delete",
  capability: "projects:edit",
  effect: "consequential",
  agents: "offered",
  input: z.object({ id }),
  // Its Tasks stay and lose the link.
  entities: (_input, result: { projectId: string }) => [...meetingEntities(result.projectId), { kind: "taskList" as const }],
  run: async (ctx, input): Promise<{ projectId: string }> => {
    const { meeting, project } = await requireWritableMeeting(ctx, input.id);
    await ctx.db.table("projectMeetings").delete(meeting.id);
    describeAuditChange({ target: { label: meeting.title } });
    await recordActivity(ctx, project.id, [{ verb: "meeting.removed", data: { meetingTitle: meeting.title } }]);
    return { projectId: project.id };
  },
});

export const setMeetingTranscriptOp = defineOperation({
  name: "meetings.transcript.set",
  capability: "projects:edit",
  effect: "write",
  agents: "offered",
  input: z.object({ id, text: transcript }),
  entities: (_input, result: MeetingTranscript) => meetingEntities(result.projectId),
  run: async (ctx, input): Promise<MeetingTranscript> => {
    const { meeting } = await requireWritableMeeting(ctx, input.id);
    const body = cleanTranscript("", input.text);
    if (!body) throw new OperationError("invalid_input", "The transcript is empty.");
    describeAuditChange({ target: { label: meeting.title } });
    return saveTranscript(ctx, meeting, body);
  },
});

export const deleteMeetingTranscriptOp = defineOperation({
  name: "meetings.transcript.delete",
  capability: "projects:edit",
  effect: "consequential",
  agents: "offered",
  input: z.object({ id }),
  entities: (_input, result: { projectId: string }) => meetingEntities(result.projectId),
  run: async (ctx, input): Promise<{ projectId: string }> => {
    const { meeting, project } = await requireWritableMeeting(ctx, input.id);
    const current = await meetingTranscript(ctx, meeting.id);
    if (current) await ctx.db.table("meetingTranscripts").delete(current.id);
    describeAuditChange({ target: { label: meeting.title } });
    return { projectId: project.id };
  },
});

/** Reads the whole transcript once and replaces the summary and decisions with what the model wrote. */
export const writeMeetingNotesOp = defineOperation({
  name: "meetings.notes.write",
  capability: "projects:edit",
  effect: "write",
  agents: { withheld: "A Member checks the notes a model wrote on the Meeting's page." },
  input: z.object({ id }),
  entities: (_input, result: ProjectMeeting) => meetingEntities(result.projectId),
  run: async (ctx, input): Promise<ProjectMeeting> => {
    const { meeting } = await requireWritableMeeting(ctx, input.id);
    const text = await meetingTranscript(ctx, meeting.id);
    if (!text) throw new OperationError("invalid_input", "Add a transcript first.");
    if (!ctx.ports?.writeMeetingNotes) {
      throw new OperationError("invalid_input", "Writing the summary is not available on this surface");
    }
    const result = await ctx.ports.writeMeetingNotes({
      title: meeting.title,
      metOn: meeting.metOn,
      transcript: text.body,
      memberId: ctx.userId,
    });
    if (!result.ok) throw aiRefusal(result, "Could not write the summary. Try again.");
    // The call takes a while. Words a Member wrote meanwhile win, and notes
    // must not come from a transcript somebody just deleted or replaced.
    const [{ meeting: now }, still] = await Promise.all([
      requireWritableMeeting(ctx, meeting.id),
      meetingTranscript(ctx, meeting.id),
    ]);
    if (
      still?.createdAt !== text.createdAt ||
      now.summary !== meeting.summary ||
      JSON.stringify(now.decisions) !== JSON.stringify(meeting.decisions)
    ) {
      throw new OperationError("conflict", "The meeting changed while the summary was being written. Try again.");
    }
    describeAuditChange({ target: { label: meeting.title } });
    return ctx.db.table("projectMeetings").update(meeting.id, {
      summary: result.summary,
      decisions: result.decisions,
      notesModel: result.modelId,
    });
  },
});

/** Copies decisions of a Meeting into the Project's decisions document, which attached Teammates read. */
export const recordMeetingDecisionsOp = defineOperation({
  name: "meetings.decisions.record",
  capability: "projects:edit",
  effect: "write",
  agents: { withheld: "The decisions reach every attached Teammate, so a Member's click copies them." },
  input: z.object({ id, decisions: decisions.min(1) }),
  entities: (_input, result: { projectId: string; added: number }) => meetingEntities(result.projectId),
  run: async (ctx, input): Promise<{ projectId: string; added: number }> => {
    const { meeting, project } = await requireWritableMeeting(ctx, input.id);
    if (input.decisions.some((decision) => !meeting.decisions.includes(decision))) {
      throw new OperationError("conflict", "The decisions of this meeting changed. Open them again.");
    }
    describeAuditChange({ target: { label: meeting.title } });
    const owner = { scope: "project" as const, projectId: project.id };
    for (let attempt = 0; ; attempt += 1) {
      const document = await ctx.db.getMemoryDocument(ctx.organizationId, owner);
      const next = appendProjectDecisions(document?.body ?? "", meeting.metOn, input.decisions);
      if (!next) throw new OperationError("invalid_input", "The project's decisions document is full. Shorten it first.");
      if (!next.added) return { projectId: project.id, added: 0 };
      try {
        await ctx.db.writeMemoryDocument({
          organizationId: ctx.organizationId,
          owner,
          body: next.body,
          note: "Added from a meeting",
          teammateId: ctx.teammate?.id ?? null,
          authorId: ctx.userId || null,
          expectedUpdatedAt: document?.updatedAt ?? null,
        });
        return { projectId: project.id, added: next.added };
      } catch (error) {
        if (!(error instanceof MemoryDocumentConflictError)) throw error;
        // Somebody saved the document in between: read theirs and add to it, once.
        if (attempt > 0) throw new OperationError("conflict", error.message);
      }
    }
  },
});
