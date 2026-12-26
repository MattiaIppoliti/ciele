"use client";

import { useState, useTransition } from "react";
import { Pencil, Trash2 } from "lucide-react";
import { Button, Card } from "@agent-hub/ui";
import type { ContactNoteView } from "@ciele/ops";
import {
  createContactNoteAction,
  deleteContactNoteAction,
  updateContactNoteAction,
  type ContactResult,
} from "@/app/(admin)/contacts/actions";
import { useDates } from "@/components/date-format-provider";
import { useConfirmDelete } from "@/components/ui/confirm-delete-modal";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/lib/toast";
import { attempt } from "@/lib/work/attempt";

const NOTE_MAX = 10_000;

/** What the team wrote about a person. Only a note's author changes it. */
export function ContactNotes({ contactId, notes, canEdit }: { contactId: string; notes: ContactNoteView[]; canEdit: boolean }) {
  const dates = useDates();
  const [editing, setEditing] = useState<string | null>(null);
  const { confirmDelete, confirmDeleteModal } = useConfirmDelete();

  function remove(id: string) {
    confirmDelete({
      title: "Delete this note?",
      description: "This cannot be undone.",
      confirmLabel: "Delete note",
      onConfirm: async () => {
        const result = await attempt(() => deleteContactNoteAction(id));
        if (result.ok) toast.success("Note deleted");
        else toast.error(result.error);
      },
    });
  }

  return (
    <Card size="sm" className="gap-3 p-4">
      {confirmDeleteModal}
      <div className="space-y-1">
        <h2 className="font-semibold">Notes</h2>
        <p className="text-muted-foreground text-xs">
          Everyone who can open this contact sees these notes. The visitor and the assistant never do.
        </p>
      </div>
      {canEdit && <NoteForm label="New note" submitLabel="Add note" onSubmit={(body) => createContactNoteAction(contactId, body)} />}
      {notes.length === 0 ? (
        <p className="text-muted-foreground text-sm">No notes yet.</p>
      ) : (
        <ol className="divide-y" aria-label="Notes">
          {notes.map((note) => (
            <li key={note.id} className="space-y-1 py-3 first:pt-0 last:pb-0">
              <div className="flex flex-wrap items-center gap-x-2 text-sm">
                <span className="font-medium">{note.authorName ?? "Former member"}</span>
                <time dateTime={note.createdAt} className="text-muted-foreground text-xs">
                  {dates.dateTime(note.createdAt)}
                </time>
                {note.editedAt && <span className="text-muted-foreground text-xs">Edited</span>}
                {canEdit && note.mine && editing !== note.id && (
                  <span className="ml-auto flex items-center">
                    <Button size="icon-sm" variant="ghost" aria-label="Edit note" onClick={() => setEditing(note.id)}>
                      <Pencil className="size-3.5" />
                    </Button>
                    <Button size="icon-sm" variant="ghost" aria-label="Delete note" onClick={() => remove(note.id)}>
                      <Trash2 className="size-3.5" />
                    </Button>
                  </span>
                )}
              </div>
              {editing === note.id ? (
                <NoteForm
                  label="Edit note"
                  submitLabel="Save"
                  initial={note.body}
                  onSubmit={(body) => updateContactNoteAction(note.id, body)}
                  onDone={() => setEditing(null)}
                />
              ) : (
                <p className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{note.body}</p>
              )}
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

function NoteForm({
  label,
  submitLabel,
  initial = "",
  onSubmit,
  onDone,
}: {
  label: string;
  submitLabel: string;
  initial?: string;
  onSubmit: (body: string) => Promise<ContactResult>;
  /** Closes the form; absent on the one that stays open. */
  onDone?: () => void;
}) {
  const [body, setBody] = useState(initial);
  const [pending, startTransition] = useTransition();
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!body.trim() || pending) return;
        startTransition(async () => {
          const result = await attempt(() => onSubmit(body));
          if (!result.ok) {
            toast.error(result.error);
            return;
          }
          if (onDone) onDone();
          else setBody("");
        });
      }}
    >
      <Textarea
        value={body}
        onChange={(event) => setBody(event.target.value)}
        placeholder="Write a note about this person"
        aria-label={label}
        maxLength={NOTE_MAX}
        autoFocus={onDone !== undefined}
      />
      <div className="flex justify-end gap-2">
        {onDone && (
          <Button type="button" variant="ghost" size="sm" onClick={onDone} disabled={pending}>
            Cancel
          </Button>
        )}
        <Button type="submit" size="sm" variant="outline" loading={pending} disabled={pending || !body.trim()}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
