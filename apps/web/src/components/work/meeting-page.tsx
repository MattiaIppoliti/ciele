"use client";

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { ArrowLeft, Copy, Ellipsis, FileText, Pencil, Plus, Trash2, X } from "lucide-react";
import Link from "next/link";
import { Button, Card, CardContent, CardHeader, CardTitle, Input } from "@agent-hub/ui";
import { MEETING_DECISIONS_MAX, MEETING_DECISION_MAX_CHARS, MEETING_SUMMARY_MAX_CHARS } from "@agent-hub/core";
import type { MeetingDetail, ProjectWorkspace } from "@ciele/ops";
import { deleteMeetingAction, deleteMeetingTranscriptAction, updateMeetingAction } from "@/app/work-actions";
import { useDates } from "@/components/date-format-provider";
import { RollInText } from "@/components/motion/roll-in-text";
import { useConfirmDelete } from "@/components/ui/confirm-delete-modal";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";
import { copyToClipboard } from "@/lib/clipboard";
import { toast } from "@/lib/toast";
import { attempt } from "@/lib/work/attempt";
import { improvementTaskRows } from "@/lib/work/improvement-tasks";
import { meetingPeople, requestMeetingNotes } from "@/lib/work/meetings";
import { formatWorkDay } from "@/lib/work/work-format";
import { LinkedTaskRow } from "./linked-task-row";
import { ProjectFrame } from "./project-page";
import { useWorkDirectory } from "./work-directory";

const MeetingDialog = dynamic(() => import("./meeting-dialog").then((module) => module.MeetingDialog), { loading: () => null });
const TranscriptDialog = dynamic(() => import("./meeting-dialog").then((module) => module.TranscriptDialog), { loading: () => null });
const RecordDecisionsDialog = dynamic(() => import("./record-decisions-dialog").then((module) => module.RecordDecisionsDialog), { loading: () => null });
const SuggestTasksDialog = dynamic(() => import("./suggest-tasks-dialog").then((module) => module.SuggestTasksDialog), { loading: () => null });

type Notes = { summary: string; decisions: string[] };

/** One Meeting: what was decided and handed out, and the words it came from. */
export function MeetingPage({ detail, workspace }: { detail: MeetingDetail; workspace: ProjectWorkspace }) {
  const { meeting, project, transcript, recorded } = detail;
  const dates = useDates();
  const dir = useWorkDirectory();
  const router = useRouter();
  const { confirmDelete, confirmDeleteModal } = useConfirmDelete();
  const [dialog, setDialog] = useState<"edit" | "transcript" | "decisions" | "suggest" | null>(null);
  const [editing, setEditing] = useState<"summary" | "decisions" | null>(null);
  const [writing, setWriting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Fresh notes, shown until the refreshed page carries them.
  const [written, setWritten] = useState<{ notes: Notes; over: string } | null>(null);
  const fresh = written?.over === meeting.updatedAt ? written.notes : null;
  const { summary, decisions } = fresh ?? meeting;
  const byAi = Boolean(fresh || meeting.notesModel);
  const hasNotes = Boolean(summary || decisions.length);
  const editable = dir.canEdit && !project.archived;
  const people = meetingPeople(meeting, dir.person);
  const rows = improvementTaskRows(detail.tasks, detail.projects);

  async function write() {
    setWriting(true);
    setError(null);
    const result = await requestMeetingNotes(meeting.id);
    setWriting(false);
    if (!result.ok) return setError(result.error);
    setWritten({ notes: result.value, over: meeting.updatedAt });
    router.refresh();
  }

  async function save(patch: Partial<Notes>): Promise<boolean> {
    const result = await attempt(() => updateMeetingAction({ id: meeting.id, ...patch }));
    if (!result.ok) {
      toast.error(result.error);
      return false;
    }
    setWritten(null);
    setEditing(null);
    return true;
  }

  const askToRewrite = () =>
    confirmDelete({
      title: "Replace the summary and decisions?",
      description: "Your edits are lost.",
      confirmLabel: "Write again",
      // Not awaited: the page itself says the transcript is being read.
      onConfirm: () => void write(),
    });

  const askToDelete = () =>
    confirmDelete({
      title: "Delete this meeting?",
      description: "Its summary, decisions and transcript are deleted. Its tasks stay.",
      onConfirm: async () => {
        const result = await deleteMeetingAction(meeting.id);
        if (!result.ok) {
          toast.error(result.error);
          return;
        }
        toast.success("Meeting deleted");
        router.push(`/projects/${project.id}/meetings`);
      },
    });

  const askToDeleteTranscript = () =>
    confirmDelete({
      title: "Delete the transcript?",
      description: "The summary, the decisions and the tasks stay.",
      onConfirm: async () => {
        const result = await deleteMeetingTranscriptAction(meeting.id);
        if (!result.ok) {
          toast.error(result.error);
          return;
        }
        toast.success("Transcript deleted");
      },
    });

  const aiNote = byAi && <p className="text-muted-foreground text-xs">Written by AI. Check it before you share it.</p>;

  return (
    <ProjectFrame project={project} memberIds={workspace.memberIds} savedViews={workspace.savedViews}>
      <div className="h-full overflow-y-auto px-6 py-5">
        <div className="flex max-w-3xl flex-col gap-4">
          <Link href={`/projects/${project.id}/meetings`} className="press-text text-muted-foreground hover:text-foreground inline-flex w-fit items-center gap-1.5 text-sm">
            <ArrowLeft aria-hidden className="size-4" /> All meetings
          </Link>
          <header className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <h2 className="text-lg font-semibold break-words">
                <RollInText text={meeting.title} />
              </h2>
              <p className="text-muted-foreground text-sm break-words">
                {formatWorkDay(meeting.metOn, dir.today, dates)}
                {people && ` · ${people}`}
              </p>
            </div>
            {editable && (
              <>
                <Button size="sm" variant="secondary" onClick={() => setDialog("edit")}>
                  Edit
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost" aria-label="More meeting actions" />}>
                    <Ellipsis className="size-4" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-52">
                    <DropdownMenuItem onClick={() => setDialog("transcript")}>
                      <FileText className="size-4" /> {transcript ? "Replace transcript" : "Add transcript"}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    {transcript && (
                      <DropdownMenuItem variant="destructive" onClick={askToDeleteTranscript}>
                        <Trash2 className="size-4" /> Delete transcript
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem variant="destructive" onClick={askToDelete}>
                      <Trash2 className="size-4" /> Delete
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </>
            )}
          </header>

          {editable && transcript && (
            <div className="flex flex-wrap items-center gap-3">
              <Button size="sm" variant={hasNotes ? "secondary" : "default"} loading={writing} disabled={editing !== null} onClick={hasNotes ? askToRewrite : () => void write()}>
                {hasNotes ? "Write again" : "Write summary and decisions"}
              </Button>
              <p role="status" className={writing ? "text-muted-foreground animate-pulse text-sm" : "sr-only"}>
                {writing ? "Reading the transcript…" : ""}
              </p>
            </div>
          )}
          {error && (
            <p role="alert" className="text-destructive text-sm">
              {error}
            </p>
          )}

          <Card size="sm">
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle>Summary</CardTitle>
              {editable && editing !== "summary" && (
                <Button size="icon-sm" variant="ghost" aria-label="Edit summary" disabled={writing} onClick={() => setEditing("summary")}>
                  <Pencil className="size-4" />
                </Button>
              )}
            </CardHeader>
            <CardContent className="flex flex-col gap-2 text-sm">
              {editing === "summary" ? (
                <SummaryEditor initial={summary} onSave={(next) => save({ summary: next })} onCancel={() => setEditing(null)} />
              ) : summary ? (
                <>
                  <p className="break-words whitespace-pre-wrap">{summary}</p>
                  {aiNote}
                </>
              ) : (
                <p className="text-muted-foreground">No summary yet.</p>
              )}
            </CardContent>
          </Card>

          <Card size="sm">
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle>Decisions</CardTitle>
              {editable && editing !== "decisions" && (
                <div className="flex items-center gap-1">
                  {decisions.length > 0 && (
                    <Button size="sm" variant="ghost" disabled={writing} onClick={() => setDialog("decisions")}>
                      Add to project decisions
                    </Button>
                  )}
                  <Button size="icon-sm" variant="ghost" aria-label="Edit decisions" disabled={writing} onClick={() => setEditing("decisions")}>
                    <Pencil className="size-4" />
                  </Button>
                </div>
              )}
            </CardHeader>
            <CardContent className="flex flex-col gap-2 text-sm">
              {editing === "decisions" ? (
                <DecisionsEditor initial={decisions} onSave={(next) => save({ decisions: next })} onCancel={() => setEditing(null)} />
              ) : decisions.length ? (
                <>
                  <ul className="flex list-disc flex-col gap-1.5 pl-4">
                    {decisions.map((decision, index) => (
                      <li key={index} className="break-words">
                        {decision}
                      </li>
                    ))}
                  </ul>
                  {aiNote}
                </>
              ) : (
                <p className="text-muted-foreground">{byAi ? "No decisions found." : "No decisions yet."}</p>
              )}
            </CardContent>
          </Card>

          <Card size="sm">
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle>Tasks</CardTitle>
              {editable && (transcript || hasNotes) && (
                <Button size="sm" variant="ghost" disabled={writing} onClick={() => setDialog("suggest")}>
                  Suggest tasks
                </Button>
              )}
            </CardHeader>
            <CardContent className="text-sm">
              {rows.length ? (
                <ul className="divide-alpha-medium border-alpha-medium divide-y overflow-hidden rounded-xl border">
                  {rows.map((row, index) => (
                    <LinkedTaskRow key={row.id} row={row} index={index} />
                  ))}
                </ul>
              ) : (
                <p className="text-muted-foreground">No tasks from this meeting yet.</p>
              )}
            </CardContent>
          </Card>

          <Card size="sm">
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle>Transcript</CardTitle>
              {transcript ? (
                <Button size="sm" variant="ghost" onClick={() => void copyToClipboard(transcript.body, "Transcript copied")}>
                  <Copy aria-hidden className="size-4" /> Copy
                </Button>
              ) : (
                editable && (
                  <Button size="sm" variant="ghost" onClick={() => setDialog("transcript")}>
                    Add transcript
                  </Button>
                )
              )}
            </CardHeader>
            <CardContent className="text-sm">
              {transcript ? (
                <details>
                  <summary className="press-text text-muted-foreground hover:text-foreground cursor-pointer">Show the transcript</summary>
                  <p className="mt-2 max-h-[60vh] overflow-y-auto break-words whitespace-pre-wrap">{transcript.body}</p>
                </details>
              ) : (
                <p className="text-muted-foreground">No transcript</p>
              )}
            </CardContent>
          </Card>
        </div>
      </div>

      {dialog === "edit" && (
        <MeetingDialog
          projectId={project.id}
          projectMemberIds={project.visibility === "private" ? detail.memberIds : null}
          meeting={meeting}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "transcript" && <TranscriptDialog meetingId={meeting.id} replaces={Boolean(transcript)} onClose={() => setDialog(null)} />}
      {dialog === "decisions" && (
        <RecordDecisionsDialog meetingId={meeting.id} decisions={decisions} recorded={recorded} onClose={() => setDialog(null)} />
      )}
      {dialog === "suggest" && (
        <SuggestTasksDialog source={{ source: "meeting", id: meeting.id }} projectId={project.id} onClose={() => setDialog(null)} />
      )}
      {confirmDeleteModal}
    </ProjectFrame>
  );
}

function EditorButtons({ pending, onSave, onCancel }: { pending: boolean; onSave: () => void; onCancel: () => void }) {
  return (
    <div className="flex justify-end gap-2">
      <Button size="sm" variant="ghost" disabled={pending} onClick={onCancel}>
        Cancel
      </Button>
      <Button size="sm" loading={pending} onClick={onSave}>
        Save
      </Button>
    </div>
  );
}

function SummaryEditor({ initial, onSave, onCancel }: { initial: string; onSave: (summary: string) => Promise<boolean>; onCancel: () => void }) {
  const [text, setText] = useState(initial);
  const [pending, startTransition] = useTransition();
  return (
    <>
      <Textarea autoFocus rows={8} maxLength={MEETING_SUMMARY_MAX_CHARS} value={text} disabled={pending} onChange={(event) => setText(event.target.value)} aria-label="Summary" />
      <EditorButtons pending={pending} onCancel={onCancel} onSave={() => startTransition(async () => void (await onSave(text)))} />
    </>
  );
}

function DecisionsEditor({ initial, onSave, onCancel }: { initial: string[]; onSave: (decisions: string[]) => Promise<boolean>; onCancel: () => void }) {
  const [rows, setRows] = useState(() => (initial.length ? initial : [""]).map((text, key) => ({ key, text })));
  const [pending, startTransition] = useTransition();
  const add = () => setRows((current) => [...current, { key: Math.max(-1, ...current.map((row) => row.key)) + 1, text: "" }]);
  const save = () => startTransition(async () => void (await onSave(rows.map((row) => row.text.trim()).filter(Boolean))));
  return (
    <>
      <ul className="flex flex-col gap-2">
        {rows.map((row, index) => (
          <li key={row.key} className="flex items-center gap-1">
            <Input
              autoFocus={index === rows.length - 1}
              maxLength={MEETING_DECISION_MAX_CHARS}
              value={row.text}
              disabled={pending}
              onChange={(event) => setRows((current) => current.map((other) => (other.key === row.key ? { ...other, text: event.target.value } : other)))}
              aria-label={`Decision ${index + 1}`}
            />
            <Button
              size="icon-sm"
              variant="ghost"
              disabled={pending}
              aria-label={`Remove decision ${index + 1}`}
              onClick={() => setRows((current) => current.filter((other) => other.key !== row.key))}
            >
              <X className="size-4" />
            </Button>
          </li>
        ))}
      </ul>
      {rows.length < MEETING_DECISIONS_MAX && (
        <Button size="sm" variant="ghost" className="w-fit" disabled={pending} onClick={add}>
          <Plus aria-hidden className="size-4" /> Add decision
        </Button>
      )}
      <EditorButtons pending={pending} onCancel={onCancel} onSave={save} />
    </>
  );
}
