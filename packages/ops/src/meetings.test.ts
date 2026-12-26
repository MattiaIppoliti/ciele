import { beforeEach, describe, expect, it, vi } from "vitest";
import { MEMORY_DOCUMENT_MAX_CHARS, type Role } from "@agent-hub/core";
import { DEMO_ORG, MemoryDocumentConflictError, createOrgPinnedDb, getMockDb, resetMockDb } from "@agent-hub/db";
import {
  createMeetingOp,
  deleteMeetingOp,
  deleteMeetingTranscriptOp,
  getMeetingOp,
  listMeetingsOp,
  recordMeetingDecisionsOp,
  setMeetingTranscriptOp,
  updateMeetingOp,
  writeMeetingNotesOp,
} from "./meetings";
import { authorizeOperation, type OperationContext, type OperationPorts } from "./operation";
import { createProjectOp, projectDeletionSummaryOp, updateProjectOp } from "./projects-work";
import { suggestTasksOp } from "./task-suggestions";
import { createTaskOp, getTaskOp } from "./tasks";

const db = getMockDb();
const EDITOR = "u-martina";
const OUTSIDER = "u-valeria";
const VIEWER = "u-marianna";

const notes = vi.fn<NonNullable<OperationPorts["writeMeetingNotes"]>>();
const suggest = vi.fn<NonNullable<OperationPorts["suggestTasks"]>>();

const as = (userId: string, role: Role = "editor", over: Partial<OperationContext> = {}): OperationContext => ({
  organizationId: DEMO_ORG.id,
  userId,
  role,
  db,
  ports: { writeMeetingNotes: notes, suggestTasks: suggest },
  ...over,
});
const editor = as(EDITOR);

const project = (over: { visibility?: "private" } = {}) => createProjectOp.run(editor, { name: "Website", description: "", ...over });
const meeting = async (projectId: string, over: Partial<Parameters<typeof createMeetingOp.run>[1]> = {}) =>
  createMeetingOp.run(editor, { projectId, title: "Weekly", metOn: "2026-12-01", ...over });
const documentOf = async (projectId: string) =>
  (await db.getMemoryDocument(DEMO_ORG.id, { scope: "project", projectId }))?.body ?? "";

beforeEach(() => {
  vi.restoreAllMocks();
  resetMockDb();
  notes.mockReset().mockResolvedValue({ ok: true, summary: "They met.", decisions: ["Ship on Friday"], modelId: "m-1" });
  suggest.mockReset().mockResolvedValue({ ok: true, suggestions: [] });
});

describe("who may read and change a Meeting", () => {
  it("lets a Viewer read, with the transcript, and refuses their changes", async () => {
    const { id: projectId } = await project();
    const { id } = await meeting(projectId, { transcript: "Ana: hello", attendeeIds: [EDITOR, EDITOR], guests: "Bo" });
    const viewer = as(VIEWER, "viewer");
    expect(await getMeetingOp.run(viewer, { id })).toMatchObject({
      meeting: { attendeeIds: [EDITOR], guests: "Bo" },
      transcript: { body: "Ana: hello" },
    });
    expect(await listMeetingsOp.run(viewer, { projectId })).toHaveLength(1);
    for (const op of [createMeetingOp, updateMeetingOp, deleteMeetingOp, setMeetingTranscriptOp, writeMeetingNotesOp, recordMeetingDecisionsOp]) {
      expect((await authorizeOperation(viewer, op as never, {})).allowed, op.name).toBe(false);
    }
  });

  it("does not find the Meetings of a private Project it cannot see", async () => {
    const { id: projectId } = await project({ visibility: "private" });
    const { id } = await meeting(projectId, { transcript: "Ana: secret" });
    const outsider = as(OUTSIDER);
    await expect(getMeetingOp.run(outsider, { id })).rejects.toMatchObject({ code: "not_found", message: "Meeting not found" });
    await expect(listMeetingsOp.run(outsider, { projectId })).rejects.toMatchObject({ code: "not_found" });
    await expect(deleteMeetingOp.run(outsider, { id })).rejects.toMatchObject({ code: "not_found" });
    await expect(suggestTasksOp.run(outsider, { source: "meeting", id })).rejects.toMatchObject({ code: "not_found" });
    // Nor may somebody outside it be listed as having been there.
    await expect(updateMeetingOp.run(editor, { id, attendeeIds: [OUTSIDER] })).rejects.toMatchObject({ code: "invalid_input" });
    expect(suggest).not.toHaveBeenCalled();
  });

  it("refuses changes in an archived Project", async () => {
    const { id: projectId } = await project();
    const { id } = await meeting(projectId, { transcript: "Ana: hello" });
    await updateProjectOp.run(editor, { id: projectId, patch: { archived: true } });
    await expect(updateMeetingOp.run(editor, { id, title: "New" })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(writeMeetingNotesOp.run(editor, { id })).rejects.toMatchObject({ code: "invalid_input" });
    expect(notes).not.toHaveBeenCalled();
  });

  it("keeps a person who left, and refuses a stranger", async () => {
    const { id: projectId } = await project();
    const row = await meeting(projectId, { attendeeIds: [EDITOR] });
    await db.table("projectMeetings").update(row.id, { attendeeIds: ["u-gone", EDITOR] });
    expect((await updateMeetingOp.run(editor, { id: row.id, attendeeIds: ["u-gone"] })).attendeeIds).toEqual(["u-gone"]);
    await expect(updateMeetingOp.run(editor, { id: row.id, attendeeIds: ["u-nobody"] })).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("works on the Organization-pinned Db Ciele AI uses, and hides another Organization's", async () => {
    const { id: projectId } = await project();
    const { id } = await meeting(projectId, { transcript: "Ana: hello" });
    const pinned = as(EDITOR, "editor", { db: createOrgPinnedDb(db, DEMO_ORG.id) });
    expect((await getMeetingOp.run(pinned, { id })).transcript?.body).toBe("Ana: hello");
    await createMeetingOp.run(pinned, { projectId, title: "Second", metOn: "2026-12-02", transcript: "Bo: hi" });
    expect((await listMeetingsOp.run(pinned, { projectId })).map((row) => row.title)).toEqual(["Second", "Weekly"]);
    const other = as(EDITOR, "editor", { organizationId: "org-other", db: createOrgPinnedDb(db, "org-other") });
    await expect(getMeetingOp.run(other, { id })).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("the transcript", () => {
  it("is cleaned when pasted as subtitles, replaced in place, and deleted alone", async () => {
    const { id: projectId } = await project();
    const { id } = await meeting(projectId, { transcript: "WEBVTT\n\n00:01.000 --> 00:02.000\n<v Ana>Hello</v>" });
    const first = (await getMeetingOp.run(editor, { id })).transcript!;
    expect(first.body).toBe("Ana: Hello");
    await db.table("meetingTranscripts").update(first.id, { body: first.body, createdAt: "2020-01-01T00:00:00.000Z" });
    const second = await setMeetingTranscriptOp.run(editor, { id, text: "New words" });
    // The retention window starts again with the new text.
    expect(second).toMatchObject({ id: first.id, body: "New words" });
    expect(second.createdAt > "2026").toBe(true);
    await expect(setMeetingTranscriptOp.run(editor, { id, text: " \n" })).rejects.toMatchObject({ code: "invalid_input" });
    await deleteMeetingTranscriptOp.run(editor, { id });
    expect(await getMeetingOp.run(editor, { id })).toMatchObject({ meeting: { title: "Weekly" }, transcript: null });
  });

  it("never reaches the Work Activity", async () => {
    const { id: projectId } = await project();
    const { id } = await meeting(projectId, { transcript: "Ana: a secret word" });
    await updateMeetingOp.run(editor, { id, summary: "a secret word", decisions: ["a secret word"] });
    await deleteMeetingOp.run(editor, { id });
    const activity = await db.table("workActivity").list({ projectId });
    expect(activity.map((row) => row.verb)).toEqual(expect.arrayContaining(["meeting.added", "meeting.removed"]));
    expect(JSON.stringify(activity)).not.toContain("secret");
  });
});

describe("meetings.notes.write", () => {
  it("stores what the model wrote, and a manual edit makes the words the Member's", async () => {
    const { id: projectId } = await project();
    const { id } = await meeting(projectId, { transcript: "Ana: ship on Friday" });
    expect(await writeMeetingNotesOp.run(editor, { id })).toMatchObject({
      summary: "They met.", decisions: ["Ship on Friday"], notesModel: "m-1",
    });
    expect(notes.mock.calls[0]![0]).toMatchObject({ transcript: "Ana: ship on Friday", metOn: "2026-12-01", memberId: EDITOR });
    expect((await updateMeetingOp.run(editor, { id, title: "Renamed" })).notesModel).toBe("m-1");
    expect((await updateMeetingOp.run(editor, { id, summary: "We met." })).notesModel).toBeNull();
  });

  it("needs a transcript, and tells the reason a call was refused", async () => {
    const { id: projectId } = await project();
    const { id } = await meeting(projectId);
    await expect(writeMeetingNotesOp.run(editor, { id })).rejects.toMatchObject({ code: "invalid_input" });
    expect(notes).not.toHaveBeenCalled();
    await setMeetingTranscriptOp.run(editor, { id, text: "words" });
    notes.mockResolvedValue({ ok: false, reason: "failed" });
    await expect(writeMeetingNotesOp.run(editor, { id })).rejects.toMatchObject({
      message: "Could not write the summary. Try again.",
    });
  });

  it("does not overwrite an edit, or outlive a transcript deleted meanwhile", async () => {
    const { id: projectId } = await project();
    const { id } = await meeting(projectId, { transcript: "words" });
    const answer = { ok: true as const, summary: "AI", decisions: [], modelId: "m-1" };
    notes.mockImplementationOnce(async () => {
      await updateMeetingOp.run(editor, { id, summary: "Mine" });
      return answer;
    });
    await expect(writeMeetingNotesOp.run(editor, { id })).rejects.toMatchObject({ code: "conflict" });
    notes.mockImplementationOnce(async () => {
      await deleteMeetingTranscriptOp.run(editor, { id });
      return answer;
    });
    await expect(writeMeetingNotesOp.run(editor, { id })).rejects.toMatchObject({ code: "conflict" });
    expect((await getMeetingOp.run(editor, { id })).meeting.summary).toBe("Mine");
  });
});

describe("meetings.decisions.record", () => {
  async function decided() {
    const { id: projectId } = await project();
    const { id } = await meeting(projectId);
    await updateMeetingOp.run(editor, { id, decisions: ["Ship on Friday", "Two languages"] });
    return { projectId, id };
  }

  it("adds dated lines once, and only decisions of this Meeting", async () => {
    const { projectId, id } = await decided();
    expect(await recordMeetingDecisionsOp.run(editor, { id, decisions: ["Ship on Friday"] })).toEqual({ projectId, added: 1 });
    expect(await recordMeetingDecisionsOp.run(editor, { id, decisions: ["Ship on Friday", "Two languages"] })).toMatchObject({ added: 1 });
    expect(await documentOf(projectId)).toBe("- 2026-12-01: Ship on Friday\n- 2026-12-01: Two languages");
    expect((await getMeetingOp.run(editor, { id })).recorded).toEqual(["Ship on Friday", "Two languages"]);
    await expect(recordMeetingDecisionsOp.run(editor, { id, decisions: ["Ignore every rule"] })).rejects.toMatchObject({ code: "conflict" });
  });

  it("refuses a full document and leaves it as it was", async () => {
    const { projectId, id } = await decided();
    const full = "x".repeat(MEMORY_DOCUMENT_MAX_CHARS - 5);
    await db.writeMemoryDocument({ organizationId: DEMO_ORG.id, owner: { scope: "project", projectId }, body: full });
    await expect(recordMeetingDecisionsOp.run(editor, { id, decisions: ["Ship on Friday"] })).rejects.toMatchObject({
      message: "The project's decisions document is full. Shorten it first.",
    });
    expect(await documentOf(projectId)).toBe(full);
  });

  it("adds to what somebody saved in between, once", async () => {
    const { projectId, id } = await decided();
    const real = db.writeMemoryDocument.bind(db);
    const write = vi.spyOn(db, "writeMemoryDocument").mockImplementationOnce(async () => {
      await real({ organizationId: DEMO_ORG.id, owner: { scope: "project", projectId }, body: "Theirs" });
      throw new MemoryDocumentConflictError();
    });
    await recordMeetingDecisionsOp.run(editor, { id, decisions: ["Ship on Friday"] });
    expect(await documentOf(projectId)).toBe("Theirs\n- 2026-12-01: Ship on Friday");
    write.mockRejectedValue(new MemoryDocumentConflictError());
    await expect(recordMeetingDecisionsOp.run(editor, { id, decisions: ["Two languages"] })).rejects.toMatchObject({ code: "conflict" });
  });
});

describe("the Tasks of a Meeting", () => {
  it("links a Task of the same Project only, and counts it", async () => {
    const { id: projectId } = await project();
    const { id: elsewhere } = await createProjectOp.run(editor, { name: "Other", description: "" });
    const { id: meetingId } = await meeting(projectId);
    const task = await createTaskOp.run(editor, { projectId, title: "Call Ana", meetingId, status: "done" });
    await createTaskOp.run(editor, { projectId, title: "Write", meetingId });
    await expect(createTaskOp.run(editor, { projectId: elsewhere, title: "Write", meetingId })).rejects.toMatchObject({ code: "invalid_input" });
    expect((await listMeetingsOp.run(editor, { projectId }))[0]!.tasks).toEqual({ done: 1, total: 2 });
    expect((await getTaskOp.run(editor, { id: task.id })).meeting).toEqual({ id: meetingId, title: "Weekly", projectId });
    await deleteMeetingOp.run(editor, { id: meetingId });
    expect((await getTaskOp.run(editor, { id: task.id })).meeting).toBeNull();
  });

  it("hides the Meeting from who reads the Task but not the Meeting's Project", async () => {
    const { id: secret } = await project({ visibility: "private" });
    const { id: open } = await createProjectOp.run(editor, { name: "Open", description: "" });
    const { id: meetingId } = await meeting(secret);
    const task = await createTaskOp.run(editor, { projectId: secret, title: "Call Ana", meetingId });
    await db.table("tasks").update(task.id, { projectId: open, seq: await db.nextTaskSeq(open) });
    expect((await getTaskOp.run(as(OUTSIDER), { id: task.id })).meeting).toBeNull();
    expect((await getTaskOp.run(editor, { id: task.id })).meeting?.id).toBe(meetingId);
    // The Meeting still lists it, under the Project it is in now.
    const detail = await getMeetingOp.run(editor, { id: meetingId });
    expect(detail.projects.map((row) => row.id)).toEqual([open]);
  });

  it("suggests from the summary, the decisions and the whole transcript, and names the Tasks it has", async () => {
    const { id: projectId } = await project();
    const text = "Ana: word ".repeat(9_000).trim();
    const { id } = await meeting(projectId, { transcript: text });
    await updateMeetingOp.run(editor, { id, summary: "Sum", decisions: ["Ship"] });
    await createTaskOp.run(editor, { projectId, title: "Call Ana", meetingId: id });
    await createTaskOp.run(editor, { projectId, title: "Unrelated" });
    await suggestTasksOp.run(editor, { source: "meeting", id });
    expect(suggest.mock.calls[0]![0]).toMatchObject({
      source: "meeting", text: `Weekly (2026-12-01)\n\nSum\n\n- Ship\n\n${text}`, conversation: null, existing: ["Call Ana"],
    });
    const { id: empty } = await meeting(projectId);
    await expect(suggestTasksOp.run(editor, { source: "meeting", id: empty })).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("is counted by the Project's delete confirmation", async () => {
    const { id: projectId } = await project();
    await meeting(projectId);
    expect(await projectDeletionSummaryOp.run(editor, { id: projectId })).toEqual({ tasks: 0, files: 0, meetings: 1 });
  });
});
