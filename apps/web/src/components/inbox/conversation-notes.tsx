"use client";

import { useEffect, useRef, useState } from "react";
import { Pencil, Trash2 } from "lucide-react";
import { Button, Card } from "@agent-hub/ui";
import type { ConversationNote } from "@agent-hub/core";
import type { ConversationNotePeople } from "@ciele/ops";
import {
  createConversationNoteAction,
  deleteConversationNoteAction,
  readConversationNotesAction,
  restoreConversationNoteAction,
  updateConversationNoteAction,
} from "@/app/(admin)/inbox/note-actions";
import { useDates } from "@/components/date-format-provider";
import { MentionComposer } from "@/components/mentions/mention-composer";
import { MentionText } from "@/components/mentions/mention-text";
import { WorkAvatar } from "@/components/work/work-ui";
import { startPolling } from "@/lib/poll-loop";
import { markWriting } from "@/lib/presence/presence";
import { toast } from "@/lib/toast";
import { attempt } from "@/lib/work/attempt";
import { matchMentionPeople } from "@/lib/work/mentions";
import { agoText } from "@/lib/work/work-format";

const NOTES_POLL_MS = 20_000;

/**
 * The Internal Notes of the open Conversation, first in the Details column and
 * away from the reply box, so a note is not sent to the Visitor by mistake.
 * It reads and polls for itself: a failure here never touches the transcript.
 * Mount it keyed by Conversation.
 */
export function ConversationNotes({
  conversationId,
  onCount,
}: {
  conversationId: string;
  /** A stable setter: the "Details" button shows the count. */
  onCount: (count: number) => void;
}) {
  const [notes, setNotes] = useState<ConversationNote[] | null>(null);
  const [people, setPeople] = useState<ConversationNotePeople | null>(null);
  const [failed, setFailed] = useState(false);
  // Bumped by every own write: the poll starts over, and an answer that began
  // before the write is dropped by its aborted signal.
  const [version, setVersion] = useState(0);
  const hasPeople = useRef(false);

  useEffect(
    () =>
      startPolling(async (signal) => {
        if (hasPeople.current && document.visibilityState === "hidden") return NOTES_POLL_MS;
        const result = await attempt(() => readConversationNotesAction(conversationId, !hasPeople.current)).catch(
          () => ({ ok: false as const })
        );
        if (signal.aborted) return null;
        setFailed(!result.ok);
        if (result.ok) {
          setNotes(result.value.notes);
          if (result.value.people) {
            hasPeople.current = true;
            setPeople(result.value.people);
          }
        }
        return NOTES_POLL_MS;
      }),
    [conversationId, version]
  );

  const count = notes?.length ?? 0;
  useEffect(() => onCount(count), [count, onCount]);

  const reload = () => setVersion((current) => current + 1);
  /** Runs one write; false after a refusal, which the toast explains. */
  const write = async (run: () => Promise<{ ok: true } | { ok: false; error: string }>) => {
    const result = await attempt(run);
    if (!result.ok) {
      toast.error(result.error);
      return false;
    }
    reload();
    return true;
  };

  const personOf = (id: string | null) => people?.people.find((person) => person.userId === id) ?? null;
  const composer = {
    nameOf: (id: string) => personOf(id)?.name ?? null,
    candidatesFor: (query: string) =>
      people
        ? matchMentionPeople(
            people.people.filter((person) => people.mentionableIds.includes(person.userId)),
            query,
            people.viewerId
          )
        : [],
    placeholder: "Write a note. @ to mention someone.",
    onWriting: () => markWriting({ kind: "conversation", id: conversationId }, "note"),
  };

  const remove = async (id: string) => {
    if (!(await write(() => deleteConversationNoteAction(id)))) return;
    toast.undo("Note deleted", async () => {
      const restored = await restoreConversationNoteAction(id);
      reload();
      return restored;
    });
  };

  return (
    // The mention list opens past the card's edge.
    <Card size="sm" className="gap-3 overflow-visible p-4">
      <div className="space-y-1">
        <h3 className="font-semibold">Internal notes</h3>
        <p className="text-muted-foreground text-xs">
          Only Members who can open this conversation see these notes. The Visitor and the assistant never do.
        </p>
      </div>
      {notes === null || people === null ? (
        failed ? (
          <div role="alert" className="flex flex-col items-start gap-2 text-sm">
            <p>Could not load the notes.</p>
            <Button variant="outline" size="sm" onClick={reload}>
              Retry
            </Button>
          </div>
        ) : (
          <p role="status" className="text-muted-foreground animate-pulse text-sm">
            Loading notes…
          </p>
        )
      ) : (
        <>
          {notes.length === 0 ? (
            <p className="text-muted-foreground text-sm">No notes yet.</p>
          ) : (
            <ol className="flex flex-col gap-4" aria-label="Internal notes">
              {notes.map((note) => (
                <NoteItem
                  key={note.id}
                  note={note}
                  author={personOf(note.authorMemberId)}
                  editable={people.canWrite && note.authorMemberId === people.viewerId}
                  composer={composer}
                  onSave={(body) => write(() => updateConversationNoteAction(note.id, body))}
                  onDelete={() => void remove(note.id)}
                />
              ))}
            </ol>
          )}
          {people.canWrite && (
            <MentionComposer
              {...composer}
              label="Internal note"
              submitLabel="Add note"
              onSubmit={(body) => write(() => createConversationNoteAction(conversationId, body))}
            />
          )}
        </>
      )}
    </Card>
  );
}

function NoteItem({
  note,
  author,
  editable,
  composer,
  onSave,
  onDelete,
}: {
  note: ConversationNote;
  author: { userId: string; name: string } | null;
  editable: boolean;
  composer: Pick<Parameters<typeof MentionComposer>[0], "nameOf" | "candidatesFor" | "placeholder" | "onWriting">;
  onSave: (body: string) => Promise<boolean>;
  onDelete: () => void;
}) {
  const dates = useDates();
  const [editing, setEditing] = useState(false);
  return (
    <li className="group/note flex gap-2.5">
      <WorkAvatar person={author} size="md" className="mt-0.5" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 text-sm">
          <span className="font-medium">{author?.name ?? "Former member"}</span>
          <time dateTime={note.createdAt} title={dates.dateTime(note.createdAt)} className="text-muted-foreground text-xs">
            {agoText(note.createdAt, dates)}
          </time>
          {note.editedAt && <span className="text-muted-foreground text-xs">Edited</span>}
          {editable && !editing && (
            <span className="ml-auto flex items-center opacity-0 transition-opacity group-hover/note:opacity-100 [@media(hover:none)]:opacity-100 focus-within:opacity-100">
              <Button size="icon-sm" variant="ghost" aria-label="Edit note" onClick={() => setEditing(true)}>
                <Pencil className="size-3.5" />
              </Button>
              <Button size="icon-sm" variant="ghost" aria-label="Delete note" onClick={onDelete}>
                <Trash2 className="size-3.5" />
              </Button>
            </span>
          )}
        </div>
        {editing ? (
          <MentionComposer
            {...composer}
            label="Edit note"
            initial={note.body}
            submitLabel="Save"
            onCancel={() => setEditing(false)}
            onSubmit={async (body) => {
              const saved = await onSave(body);
              if (saved) setEditing(false);
              return saved;
            }}
          />
        ) : (
          <MentionText body={note.body} nameOf={composer.nameOf} />
        )}
      </div>
    </li>
  );
}
