"use client";

import { useMemo, useState, useTransition } from "react";
import { Pencil, SmilePlus, Trash2 } from "lucide-react";
import { Button, Popover, PopoverClose, PopoverContent, PopoverTrigger } from "@agent-hub/ui";
import type { Project, TaskCommentReaction } from "@agent-hub/core";
import type { CommentView } from "@ciele/ops";
import { MentionComposer } from "@/components/mentions/mention-composer";
import { MentionText } from "@/components/mentions/mention-text";
import { QUICK_REACTIONS } from "@/lib/message-reactions";
import { toast } from "@/lib/toast";
import { attempt } from "@/lib/work/attempt";
import { cn } from "@/lib/utils";
import { agoText } from "@/lib/work/work-format";
import { mentionCandidates } from "@/lib/work/mentions";
import {
  createTaskCommentAction,
  deleteTaskCommentAction,
  reactToTaskCommentAction,
  restoreTaskCommentAction,
  updateTaskCommentAction,
} from "@/app/work-actions";
import { useWorkDirectory } from "./work-directory";
import { WorkAvatar } from "./work-ui";
import { useDates } from "@/components/date-format-provider";

/**
 * A Task's comments (#1066): the thread, oldest first, and the composer under
 * it. `@` offers the Members who can read the Project and stores each pick as
 * an id token, so a mention renders as a chip under the Member's current name
 * and survives a rename. Cmd/Ctrl+Enter sends. A comment's author can edit it
 * ("Edited") or delete it, with Undo for ten minutes; anyone who can read the
 * Task can react, several emoji each.
 */

export function TaskComments({
  taskId,
  project,
  memberIds,
  comments,
  onChanged,
}: {
  taskId: string;
  project: Pick<Project, "id" | "visibility" | "createdBy">;
  memberIds: string[];
  comments: CommentView[];
  onChanged: () => void;
}) {
  const ordered = useMemo(() => [...comments].sort((a, b) => a.createdAt.localeCompare(b.createdAt)), [comments]);
  return (
    <div className="flex flex-col gap-4">
      {ordered.length > 0 && (
        <ol className="flex flex-col gap-4" aria-label="Comments">
          {ordered.map((comment) => (
            <CommentItem key={comment.id} comment={comment} project={project} memberIds={memberIds} onChanged={onChanged} />
          ))}
        </ol>
      )}
      <CommentComposer
        project={project}
        memberIds={memberIds}
        submitLabel="Comment"
        onSubmit={async (body) => {
          const result = await attempt(() => createTaskCommentAction(taskId, body));
          if (!result.ok) {
            toast.error(result.error);
            return false;
          }
          onChanged();
          return true;
        }}
      />
    </div>
  );
}

function CommentItem({
  comment,
  project,
  memberIds,
  onChanged,
}: {
  comment: CommentView;
  project: Pick<Project, "id" | "visibility" | "createdBy">;
  memberIds: string[];
  onChanged: () => void;
}) {
  const dates = useDates();
  const dir = useWorkDirectory();
  const [editing, setEditing] = useState(false);
  const [, startTransition] = useTransition();
  const author = dir.person(comment.authorMemberId);
  const mine = Boolean(comment.authorMemberId) && comment.authorMemberId === dir.viewerId;

  const remove = () =>
    startTransition(async () => {
      const result = await attempt(() => deleteTaskCommentAction(comment.id));
      if (!result.ok) return toast.error(result.error);
      onChanged();
      toast.undo("Comment deleted", async () => {
        const restored = await restoreTaskCommentAction(comment.id);
        onChanged();
        return restored;
      });
    });

  return (
    <li className="group/comment flex gap-2.5">
      <WorkAvatar person={author} size="md" className="mt-0.5" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 text-sm">
          <span className="font-medium">{author?.name ?? (comment.authorTeammateId ? "A Teammate" : "Someone")}</span>
          <time dateTime={comment.createdAt} className="text-muted-foreground text-xs">
            {agoText(comment.createdAt, dates)}
          </time>
          {comment.editedAt && <span className="text-muted-foreground text-xs">Edited</span>}
          {mine && !editing && (
            <span className="ml-auto flex items-center opacity-0 transition-opacity group-hover/comment:opacity-100 [@media(hover:none)]:opacity-100 focus-within:opacity-100">
              <Button size="icon-sm" variant="ghost" aria-label="Edit comment" onClick={() => setEditing(true)}>
                <Pencil className="size-3.5" />
              </Button>
              <Button size="icon-sm" variant="ghost" aria-label="Delete comment" onClick={remove}>
                <Trash2 className="size-3.5" />
              </Button>
            </span>
          )}
        </div>
        {editing ? (
          <CommentComposer
            project={project}
            memberIds={memberIds}
            initial={comment.body}
            submitLabel="Save"
            onCancel={() => setEditing(false)}
            onSubmit={async (body) => {
              const result = await attempt(() => updateTaskCommentAction(comment.id, body));
              if (!result.ok) {
                toast.error(result.error);
                return false;
              }
              setEditing(false);
              onChanged();
              return true;
            }}
          />
        ) : (
          <CommentBody body={comment.body} />
        )}
        {/* Keyed by the server's list, so a reload replaces the optimistic one. */}
        <Reactions key={comment.reactions.map((r) => r.id).join()} commentId={comment.id} reactions={comment.reactions} />
      </div>
    </li>
  );
}

/** {@link MentionText} under the work directory's names. */
export function CommentBody({ body }: { body: string }) {
  const dir = useWorkDirectory();
  return <MentionText body={body} nameOf={(id) => dir.person(id)?.name ?? null} />;
}

function Reactions({ commentId, reactions: initial }: { commentId: string; reactions: TaskCommentReaction[] }) {
  const dir = useWorkDirectory();
  const [reactions, setReactions] = useState(initial);
  const [, startTransition] = useTransition();
  const groups = useMemo(() => {
    const map = new Map<string, TaskCommentReaction[]>();
    for (const reaction of reactions) map.set(reaction.emoji, [...(map.get(reaction.emoji) ?? []), reaction]);
    return [...map];
  }, [reactions]);
  const mine = (emoji: string) => reactions.some((r) => r.emoji === emoji && r.userId === dir.viewerId);

  const toggle = (emoji: string) => {
    const on = !mine(emoji);
    const before = reactions;
    // Optimistic: the pill moves at once, and settles from the server's list.
    setReactions(
      on
        ? [...reactions, { id: `local-${emoji}`, organizationId: "", projectId: "", commentId, userId: dir.viewerId, emoji, createdAt: new Date().toISOString() }]
        : reactions.filter((r) => !(r.emoji === emoji && r.userId === dir.viewerId))
    );
    startTransition(async () => {
      const result = await attempt(() => reactToTaskCommentAction(commentId, emoji, on));
      if (!result.ok) {
        setReactions(before);
        return toast.error(result.error);
      }
      setReactions(result.value);
    });
  };

  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1">
      {groups.map(([emoji, list]) => (
        <button
          key={emoji}
          type="button"
          aria-pressed={mine(emoji)}
          title={list.map((r) => dir.person(r.userId)?.name ?? "Someone").join(", ")}
          onClick={() => toggle(emoji)}
          className={cn(
            "press-control inline-flex h-6 items-center gap-1 rounded-full border px-2 text-xs tabular-nums",
            mine(emoji) ? "border-tone-blue-ink/40 bg-tone-blue text-tone-blue-ink" : "border-alpha-medium hover:bg-alpha-light"
          )}
        >
          <span aria-hidden>{emoji}</span>
          {list.length}
        </button>
      ))}
      <Popover>
        <PopoverTrigger
          render={
            <button
              type="button"
              aria-label="Add reaction"
              className={cn(
                "press-control text-muted-foreground hover:bg-alpha-light hover:text-foreground data-[popup-open]:opacity-100 grid size-6 place-items-center rounded-full",
                !groups.length && "opacity-0 group-hover/comment:opacity-100 [@media(hover:none)]:opacity-100 focus-visible:opacity-100"
              )}
            />
          }
        >
          <SmilePlus className="size-3.5" />
        </PopoverTrigger>
        <PopoverContent align="start" className="flex w-auto gap-0.5 p-1">
          {QUICK_REACTIONS.map((emoji) => (
            <PopoverClose
              key={emoji}
              render={<button type="button" />}
              aria-label={`React ${emoji}`}
              aria-pressed={mine(emoji)}
              onClick={() => toggle(emoji)}
              className={cn("hover:bg-alpha-light grid size-8 place-items-center rounded-md text-base", mine(emoji) && "bg-alpha-light")}
            >
              {emoji}
            </PopoverClose>
          ))}
        </PopoverContent>
      </Popover>
    </div>
  );
}

/** {@link MentionComposer} offering the Members who can read the Project. */
export function CommentComposer({
  project,
  memberIds,
  initial,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  project: Pick<Project, "visibility" | "createdBy">;
  memberIds: string[];
  initial?: string;
  submitLabel: string;
  onSubmit: (body: string) => Promise<boolean>;
  onCancel?: () => void;
}) {
  const dir = useWorkDirectory();
  return (
    <MentionComposer
      candidatesFor={(query) => mentionCandidates(dir.people, project, memberIds, query, dir.viewerId)}
      nameOf={(id) => dir.person(id)?.name ?? null}
      placeholder="Leave a comment. @ to mention someone."
      label={initial ? "Edit comment" : "Comment"}
      initial={initial}
      submitLabel={submitLabel}
      onSubmit={onSubmit}
      onCancel={onCancel}
    />
  );
}
