"use client";

import { useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Upload } from "lucide-react";
import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogSection,
  DialogTitle,
  Input,
} from "@agent-hub/ui";
import type { ProjectMeeting } from "@agent-hub/core";
import { MEETING_TRANSCRIPT_MAX_CHARS } from "@agent-hub/core";
import { createMeetingAction, setMeetingTranscriptAction, updateMeetingAction } from "@/app/work-actions";
import { useDates } from "@/components/date-format-provider";
import { useDiscardGuard } from "@/components/knowledge/use-discard-guard";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/lib/toast";
import { attempt } from "@/lib/work/attempt";
import { TRANSCRIPT_FILE_TYPES, meetingPeople, readTranscriptFile } from "@/lib/work/meetings";
import { formatWorkDay } from "@/lib/work/work-format";
import { DatePickerPopover, PeoplePicker } from "./task-pickers";
import { useWorkDirectory } from "./work-directory";
import { PillButton } from "./work-ui";

/** The box a transcript is pasted in, or filled from a file. The text can be checked before it is saved. */
function TranscriptField({
  value,
  onChange,
  onReading,
  disabled,
}: {
  value: string;
  onChange: (text: string) => void;
  /** A file is being read, so saving has to wait for its words. */
  onReading: (reading: boolean) => void;
  disabled: boolean;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tooLong = value.length > MEETING_TRANSCRIPT_MAX_CHARS;

  async function read(file: File) {
    setReading(true);
    onReading(true);
    setError(null);
    const result = await readTranscriptFile(file);
    setReading(false);
    onReading(false);
    if (!result.ok) return setError(result.error);
    onChange(result.value.text);
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="text-sm font-medium">
          Transcript or notes
        </label>
        <input
          ref={input}
          type="file"
          hidden
          accept={TRANSCRIPT_FILE_TYPES.join(",")}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void read(file);
          }}
        />
        <Button type="button" size="sm" variant="ghost" loading={reading} disabled={disabled} onClick={() => input.current?.click()}>
          <Upload aria-hidden className="size-4" /> Upload file
        </Button>
      </div>
      <Textarea
        id={id}
        rows={8}
        value={value}
        disabled={disabled || reading}
        aria-invalid={tooLong}
        onChange={(event) => onChange(event.target.value)}
        placeholder="Paste the transcript or your notes"
        className="max-h-80"
      />
      {(error || tooLong) && (
        <p role="alert" className="text-destructive text-sm">
          {error ?? "This transcript is too long. The limit is 200,000 characters."}
        </p>
      )}
      <p className="text-muted-foreground text-xs">
        Everyone who can see this project can read the transcript. To write the summary, Ciele sends it to your AI provider.
      </p>
    </div>
  );
}

/** A new Meeting, or the title, day and people of one. Mount it to open it. */
export function MeetingDialog({
  projectId,
  projectMemberIds,
  meeting,
  onClose,
}: {
  projectId: string;
  /** Who can see a private Project; null when the whole Organization can. */
  projectMemberIds: readonly string[] | null;
  /** The Meeting to change; absent for a new one. */
  meeting?: ProjectMeeting;
  onClose: () => void;
}) {
  const dates = useDates();
  const dir = useWorkDirectory();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [title, setTitle] = useState(meeting?.title ?? "");
  const [metOn, setMetOn] = useState(meeting?.metOn ?? dir.today);
  const [people, setPeople] = useState<string[]>(meeting?.attendeeIds ?? []);
  const [guests, setGuests] = useState(meeting?.guests ?? "");
  const [transcript, setTranscript] = useState("");
  const [reading, setReading] = useState(false);
  const titleId = useId();
  const guestsId = useId();

  const { requestClose, confirmDeleteModal } = useDiscardGuard({
    open: true,
    dirty: title !== (meeting?.title ?? "") || guests !== (meeting?.guests ?? "") || Boolean(transcript.trim()),
    pending,
    onClose,
    description: meeting ? "Your changes are not saved yet." : "This meeting has not been added yet.",
  });

  const ready = Boolean(title.trim()) && !reading && transcript.length <= MEETING_TRANSCRIPT_MAX_CHARS;
  const names = meetingPeople({ attendeeIds: people, guests: "" }, dir.person);

  const submit = () => {
    if (!ready || pending) return;
    const fields = { title: title.trim(), metOn, attendeeIds: people, guests: guests.trim() };
    startTransition(async () => {
      const result = await attempt(() =>
        meeting
          ? updateMeetingAction({ id: meeting.id, ...fields })
          : createMeetingAction({ projectId, ...fields, ...(transcript.trim() ? { transcript } : {}) })
      );
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(meeting ? "Meeting saved" : "Meeting added");
      onClose();
      if (!meeting) router.push(`/projects/${projectId}/meetings/${result.value.id}`);
    });
  };

  return (
    <>
      <Dialog open onOpenChange={(open) => !open && !pending && requestClose()}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{meeting ? "Edit meeting" : "New meeting"}</DialogTitle>
          </DialogHeader>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <DialogBody>
              <DialogSection>
                <div className="space-y-2">
                  <label htmlFor={titleId} className="text-sm font-medium">
                    Title
                  </label>
                  <Input id={titleId} autoFocus required maxLength={200} value={title} disabled={pending} onChange={(event) => setTitle(event.target.value)} />
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                  <span className="flex items-center gap-1">
                    <span className="font-medium">Date</span>
                    <DatePickerPopover
                      label="Date"
                      value={metOn}
                      disabled={pending}
                      onChange={(day) => setMetOn(day ?? dir.today)}
                      trigger={<PillButton aria-label="Date">{formatWorkDay(metOn, dir.today, dates)}</PillButton>}
                    />
                  </span>
                  <span className="flex min-w-0 items-center gap-1">
                    <span className="font-medium">People</span>
                    <PeoplePicker
                      value={people}
                      onChange={setPeople}
                      disabled={pending}
                      projectMemberIds={projectMemberIds}
                      trigger={
                        <PillButton muted={!people.length} aria-label="People">
                          <span className="truncate">{names || "Add people"}</span>
                        </PillButton>
                      }
                    />
                  </span>
                </div>
                <div className="space-y-2">
                  <label htmlFor={guestsId} className="text-sm font-medium">
                    Other people
                  </label>
                  <Input id={guestsId} maxLength={500} value={guests} disabled={pending} onChange={(event) => setGuests(event.target.value)} placeholder="Names of people outside your organization" />
                </div>
                {!meeting && <TranscriptField value={transcript} onChange={setTranscript} onReading={setReading} disabled={pending} />}
              </DialogSection>
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="ghost" disabled={pending} onClick={requestClose}>
                Cancel
              </Button>
              <Button type="submit" loading={pending} disabled={!ready}>
                {meeting ? "Save" : "Add meeting"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {confirmDeleteModal}
    </>
  );
}

/** Adds a transcript to a Meeting, or replaces the one it has. Mount it to open it. */
export function TranscriptDialog({ meetingId, replaces, onClose }: { meetingId: string; replaces: boolean; onClose: () => void }) {
  const [pending, startTransition] = useTransition();
  const [text, setText] = useState("");
  const [reading, setReading] = useState(false);
  const { requestClose, confirmDeleteModal } = useDiscardGuard({
    open: true,
    dirty: Boolean(text.trim()),
    pending,
    onClose,
    description: "This transcript is not saved yet.",
  });
  const save = () =>
    startTransition(async () => {
      const result = await attempt(() => setMeetingTranscriptAction(meetingId, text));
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success("Transcript saved");
      onClose();
    });
  return (
    <>
      <Dialog open onOpenChange={(open) => !open && !pending && requestClose()}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{replaces ? "Replace transcript" : "Add transcript"}</DialogTitle>
          </DialogHeader>
          <DialogBody>
            <DialogSection>
              <TranscriptField value={text} onChange={setText} onReading={setReading} disabled={pending} />
            </DialogSection>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={pending} onClick={requestClose}>
              Cancel
            </Button>
            <Button type="button" loading={pending} disabled={reading || !text.trim() || text.length > MEETING_TRANSCRIPT_MAX_CHARS} onClick={save}>
              Save transcript
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {confirmDeleteModal}
    </>
  );
}
