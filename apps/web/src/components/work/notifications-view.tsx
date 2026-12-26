"use client";

import Link from "next/link";
import { RollInText } from "@/components/motion/roll-in-text";
import { useEffect, useMemo, useState, useTransition } from "react";
import { AlarmClock, Archive, ArrowLeft, AtSign, CheckCheck, Circle, CircleDot, ExternalLink, MessageSquare, SlidersHorizontal, Trash2, UserPlus, type LucideIcon } from "lucide-react";
import { Button, Hint, Skeleton } from "@agent-hub/ui";
import type { MemberNotificationKind, Task } from "@agent-hub/core";
import { TASK_PRIORITY_LABELS, TASK_STATUS_LABELS } from "@agent-hub/core";
import type { NotificationItem, WorkNotificationItem } from "@ciele/ops";
import { EmptyState } from "@/components/ui/empty-state";
import { SlotPortal, TOP_BAR_SLOT } from "@/components/shell/slot-portal";
import { toast } from "@/lib/toast";
import { replaceFilterParams } from "@/lib/url-state";
import { cn } from "@/lib/utils";
import { agoText, dueLabel, formatWorkDay } from "@/lib/work/work-format";
import {
  NOTIFICATION_TABS,
  groupByAge,
  inTab,
  notificationKey,
  notificationText,
  type NotificationTab,
} from "@/lib/work/notification-groups";
import {
  archiveNotificationsAction,
  createTaskCommentAction,
  deleteNotificationsAction,
  getTaskAction,
  markNotificationsAction,
  snoozeNotificationsAction,
  updateTaskAction,
} from "@/app/work-actions";
import { SwipeActions, SwipeActionsRow, type SwipeAction } from "@/components/motion/swipe-actions";
import { Tabs, TabsList, TabsTrigger } from "@/components/motion/tabs";
import { TableRowMenu } from "@/components/ui/table-menu";
import { RollingNumber } from "@/components/motion/rolling-number";
import { isRedirectError, useConfirmDelete } from "@/components/ui/confirm-delete-modal";
import type { WorkResult } from "@/app/work-actions";
import type { LoadedTask } from "./task-detail";
import { CommentBody, CommentComposer } from "./task-comments";
import { AssigneePicker, DatePickerPopover, PriorityPicker, StatusPicker } from "./task-pickers";
import { PriorityIcon, ProjectGlyph, TaskStatusIcon } from "./work-icons";
import { useWorkDirectory } from "./work-directory";
import { PillButton, Segmented, WorkAvatar } from "./work-ui";
import { useDates } from "@/components/date-format-provider";

/**
 * Notifications (#1048, #1067): a Member's own rows, read and acted on in one
 * place. All or Unread, Mark all as read and the settings link sit in the top
 * bar; the list on the left (tabs, rows grouped by age); the selected row's Task on the right, with its pickers, its
 * latest comments and a reply box, so most notifications are answered without
 * leaving the page. Opening a row marks it read. Below the container's medium
 * width the preview opens over the list. The list is 420px wide, and an unread
 * row carries a dot in its left gutter.
 */

const KIND_ICON: Record<MemberNotificationKind, LucideIcon> = {
  conversation_assigned: MessageSquare,
  assigned: UserPlus,
  mentioned: AtSign,
  commented: MessageSquare,
  status_changed: CircleDot,
};

/**
 * What a rejected request reads as: the same shape as a refusal, so one branch
 * handles both. A redirect (the session ended) is not a failure and goes on to
 * the router.
 */
const unreachable = (error: unknown, message = "Could not update the notification") => {
  if (isRedirectError(error)) throw error;
  return { ok: false as const, error: message };
};

export function NotificationsView({ items: initial, initialId }: { items: NotificationItem[]; initialId: string | null }) {
  const dir = useWorkDirectory();
  const [items, setItems] = useState(initial);
  const [tab, setTab] = useState<NotificationTab>("all");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(initialId);
  const [, startTransition] = useTransition();
  const { confirmDelete, confirmDeleteModal } = useConfirmDelete();

  // The server's list wins whenever it changes (a reply, a mark from elsewhere).
  const [lastInitial, setLastInitial] = useState(initial);
  if (initial !== lastInitial) {
    setLastInitial(initial);
    setItems(initial);
  }

  // A server action's refresh lands on the router's own URL, which never saw the
  // replaceState, so the open row is written back after every fresh list.
  useEffect(() => {
    if (selectedId) replaceFilterParams({ n: selectedId }, { n: "" });
  }, [initial, selectedId]);

  const visible = items.filter((item) => inTab(item, tab) && (!unreadOnly || !item.readAt));
  const groups = groupByAge(visible, dir.today);
  const selected = items.find((item) => item.id === selectedId) ?? null;
  const unread = (key: NotificationTab) => items.filter((item) => !item.readAt && inTab(item, key)).length;

  const setRead = (ids: string[], read: boolean) => {
    // A refusal undoes only these rows' read state: a whole-list snapshot would
    // also bring back anything archived, snoozed or deleted meanwhile.
    const previous = new Map(items.filter((item) => ids.includes(item.id)).map((item) => [item.id, item.readAt]));
    const at = new Date().toISOString();
    setItems((current) => current.map((item) => (ids.includes(item.id) ? { ...item, readAt: read ? (item.readAt ?? at) : null } : item)));
    startTransition(async () => {
      // A request that never reached the server rejects instead of returning a
      // refusal; left uncaught it takes the whole page to the error boundary.
      const result = await markNotificationsAction({ ids, read }).catch(unreachable);
      if (!result.ok) {
        setItems((current) =>
          current.map((item) => (previous.has(item.id) ? { ...item, readAt: previous.get(item.id) ?? null } : item))
        );
        toast.error(result.error);
      }
    });
  };

  const open = (item: NotificationItem) => {
    setSelectedId(item.id);
    replaceFilterParams({ n: item.id }, { n: "" });
    if (!item.readAt) setRead([item.id], true);
  };

  const close = () => {
    setSelectedId(null);
    replaceFilterParams({ n: "" }, { n: "" });
  };

  // Archive, snooze and delete take the row out at once; the server confirms
  // behind it, and a refusal puts the row back.
  const takeOut = (item: NotificationItem) => {
    setItems((current) => current.filter((i) => i.id !== item.id));
    if (selectedId === item.id) close();
  };
  const putBack = (item: NotificationItem) =>
    setItems((current) =>
      current.some((i) => i.id === item.id)
        ? current
        : [...current, item].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    );
  const settle = (item: NotificationItem, run: () => Promise<WorkResult<number>>, done: () => void) =>
    startTransition(async () => {
      const result = await run().catch(unreachable);
      if (!result.ok) {
        putBack(item);
        toast.error(result.error ?? "Could not update the notification");
      } else if (result.value === 0) {
        // Nothing matched: it was already gone (deleted from another tab).
        toast.info("That notification is no longer there.");
      } else done();
    });

  const archive = (item: NotificationItem) => {
    takeOut(item);
    settle(item, () => archiveNotificationsAction([item.id], true), () =>
      toast.undo("Notification archived", async () => {
        putBack(item);
        return archiveNotificationsAction([item.id], false);
      })
    );
  };
  const snooze = (item: NotificationItem) => {
    const until = snoozeUntil(new Date());
    takeOut(item);
    settle(item, () => snoozeNotificationsAction([item.id], until.toISOString()), () =>
      toast.undo(`Snoozed until ${formatSnooze(until)}`, async () => {
        putBack(item);
        return snoozeNotificationsAction([item.id], null);
      })
    );
  };
  // Delete is permanent, so it asks first (DESIGN.md §4); Archive is the
  // reversible way out and the one a full swipe takes.
  const remove = (item: NotificationItem) =>
    confirmDelete({
      title: "Delete this notification?",
      description: "It is removed for good. Archive it instead to keep it.",
      onConfirm: async () => {
        takeOut(item);
        const result = await deleteNotificationsAction([item.id]);
        if (!result.ok) {
          putBack(item);
          throw new Error(result.error);
        }
        toast.success("Notification deleted");
      },
    });

  const markAll = () => {
    const ids = visible.filter((item) => !item.readAt).map((item) => item.id);
    if (!ids.length) return;
    setRead(ids, true);
    toast.success(`Marked ${ids.length} as read`);
  };

  // One set of controls, drawn in the top bar or, on a phone, over the list.
  const controls = (
    <>
      <Segmented
        label="Show"
        className="h-8"
        value={unreadOnly ? "unread" : "all"}
        options={[
          { value: "all", label: "All" },
          { value: "unread", label: "Unread" },
        ]}
        onChange={(value) => setUnreadOnly(value === "unread")}
      />
      <Button size="sm" variant="outline" onClick={markAll} disabled={!unread(tab)}>
        <CheckCheck className="size-4" />
        Mark all as read
      </Button>
      <Hint label="Notification settings">
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Notification settings"
          render={<Link href="/settings/notifications" />}
          nativeButton={false}
        >
          <SlidersHorizontal className="size-4" />
        </Button>
      </Hint>
    </>
  );

  return (
    <div className="@container flex h-full min-h-0 flex-col">
      {/* As in the Inbox: the breadcrumb is the visible title, and the controls
          sit beside it in the top bar. */}
      <h1 className="sr-only">Notifications</h1>
      <SlotPortal id={TOP_BAR_SLOT}>
        <div className="hidden items-center gap-2 sm:flex">{controls}</div>
      </SlotPortal>
      <div className="grid min-h-0 flex-1 grid-cols-1 @3xl:grid-cols-[minmax(0,420px)_minmax(0,1fr)]">
        {/* The list */}
        <section aria-label="Notifications" className={cn("border-alpha-medium flex min-h-0 flex-col @3xl:border-r", selected && "hidden @3xl:flex")}>
          <div className="flex flex-wrap items-center gap-2 px-6 pt-3 sm:hidden">{controls}</div>
          <nav aria-label="Notification types" className="border-alpha-medium shrink-0 border-b px-6 py-2">
            <Tabs value={tab} onValueChange={(value) => setTab(value as NotificationTab)}>
              <TabsList aria-label="Notification types">
                {NOTIFICATION_TABS.map((t) => (
                  <TabsTrigger key={t.key} value={t.key}>
                    {t.label}
                    {unread(t.key) > 0 && (
                      <RollingNumber value={unread(t.key)} className="bg-alpha-medium rounded-full px-1.5 text-2xs tabular-nums" />
                    )}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          </nav>
          <div className="min-h-0 flex-1 overflow-y-auto pb-6">
            {groups.length === 0 ? (
              <EmptyState
                className="mt-10"
                title={unreadOnly ? "You're all caught up" : "No notifications yet"}
                description="Assignments, mentions, comments on your tasks and status changes show up here."
              />
            ) : (
              groups.map((group) => (
                <section key={group.title} aria-label={group.title}>
                  <h2 className="text-xs font-medium text-muted-foreground px-6 pt-4 pb-1.5">{group.title}</h2>
                  <SwipeActions label={`${group.title} notifications`}>
                    {group.items.map((item) => (
                      <SwipeActionsRow
                        key={item.id}
                        label={notificationText(item)}
                        className="border-alpha-medium border-t first:border-t-0"
                        contentClassName={rowTint(!item.readAt, item.id === selectedId)}
                        leading={[
                          {
                            label: item.readAt ? "Unread" : "Read",
                            icon: item.readAt ? <Circle /> : <CheckCheck />,
                            tone: "accent",
                            keepRow: true,
                            onSelect: () => setRead([item.id], !item.readAt),
                          } satisfies SwipeAction,
                        ]}
                        // The outermost, and so the full swipe, is Archive: the one that undoes.
                        trailing={[
                          { label: "Snooze", icon: <AlarmClock />, tone: "neutral", onSelect: () => snooze(item) },
                          { label: "Delete", icon: <Trash2 />, tone: "danger", keepRow: true, onSelect: () => remove(item) },
                          { label: "Archive", icon: <Archive />, tone: "accent", onSelect: () => archive(item) },
                        ]}
                      >
                        <TableRowMenu
                          title={notificationText(item)}
                          actions={[
                            { label: "Open", icon: ExternalLink, onSelect: () => open(item) },
                            { label: item.readAt ? "Mark as unread" : "Mark as read", icon: item.readAt ? Circle : CheckCheck, onSelect: () => setRead([item.id], !item.readAt) },
                            { label: "Snooze", icon: AlarmClock, onSelect: () => snooze(item) },
                            { label: "Archive", icon: Archive, onSelect: () => archive(item) },
                            { label: "Delete", icon: Trash2, destructive: true, onSelect: () => remove(item) },
                          ]}
                        >
                          <div className="contents">
                            <NotificationRow item={item} selected={item.id === selectedId} onOpen={() => open(item)} />
                          </div>
                        </TableRowMenu>
                      </SwipeActionsRow>
                    ))}
                  </SwipeActions>
                </section>
              ))
            )}
          </div>
        </section>
        {/* The preview */}
        <section aria-label="Preview" className={cn("min-h-0 overflow-y-auto", !selected && "hidden @3xl:block")}>
          {selected ? (
            <NotificationPreview key={selected.id} item={selected} onBack={close} />
          ) : (
            <div className="grid h-full place-items-center">
              <p className="text-muted-foreground text-sm">Select a notification to see its task.</p>
            </div>
          )}
        </section>
      </div>
      {confirmDeleteModal}
    </div>
  );
}

/**
 * A row's tint across its whole swipe surface, menu button included: unread,
 * open, or hovered, as a background image over the opaque ground.
 */
function rowTint(unread: boolean, selected: boolean): string {
  if (selected) return "bg-[image:linear-gradient(var(--alpha-light),var(--alpha-light))]";
  return cn(
    unread && "bg-[image:linear-gradient(color-mix(in_oklab,var(--tone-blue)_30%,transparent),color-mix(in_oklab,var(--tone-blue)_30%,transparent))]",
    !unread && "hover:bg-[image:linear-gradient(var(--alpha-lighter),var(--alpha-lighter))]"
  );
}

/** Tomorrow at 9:00 local time: the one snooze a swipe can offer without asking. */
function snoozeUntil(now: Date): Date {
  const next = new Date(now);
  next.setDate(next.getDate() + 1);
  next.setHours(9, 0, 0, 0);
  return next;
}

function formatSnooze(until: Date): string {
  return `tomorrow, ${until.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
}

/** A row's face; the swipe row around it owns the actions, so it carries the tints on its own surface. */
function NotificationRow({ item, selected, onOpen }: { item: NotificationItem; selected: boolean; onOpen: () => void }) {
  const dates = useDates();
  const dir = useWorkDirectory();
  const Icon = KIND_ICON[item.kind];
  const unread = !item.readAt;
  return (
    <div data-selected={selected || undefined} data-unread={unread || undefined} className="relative">
      {unread && (
        <>
          <span aria-hidden className="bg-primary absolute top-5.5 left-2.5 size-1.5 rounded-full" />
          <span className="sr-only">Unread.</span>
        </>
      )}
      <button type="button" onClick={onOpen} className="press flex w-full items-start gap-3 py-2.75 pr-2 pl-6 text-left">
        <WorkAvatar person={dir.person(item.actorMemberId)} size="md" className="mt-0.5" />
        <span className="min-w-0 flex-1">
          <span className={cn("block text-sm", unread ? "font-semibold" : "font-medium")}>{notificationText(item)}</span>
          <span className="text-muted-foreground block truncate text-sm">{item.kind === "conversation_assigned" ? item.conversation.title : item.task.title}</span>
          {item.excerpt && <span className="text-muted-foreground mt-0.5 line-clamp-2 text-xs">“{item.excerpt}”</span>}
          <span className="text-muted-foreground mt-1.25 flex items-center gap-1.5 text-xs">
            <Icon aria-hidden className="size-3" />
            {item.project && <ProjectGlyph icon={item.project.icon} color={item.project.color} className="size-3" />}
            <span className="truncate">{item.project?.name ?? "Inbox"}</span>
            <span aria-hidden>·</span>
            <time dateTime={item.createdAt}>{agoText(item.createdAt, dates)}</time>
          </span>
        </span>
      </button>
    </div>
  );
}

/** The selected notification's Task: pickers, the latest comments and a reply. */
function NotificationPreview({ item, onBack }: { item: NotificationItem; onBack: () => void }) {
  if (item.kind !== "conversation_assigned") return <TaskNotificationPreview item={item} onBack={onBack} />;
  return <div className="space-y-4 p-4"><Button variant="ghost" onClick={onBack}>Back</Button><h2 className="text-base font-semibold">A Visitor is waiting for you</h2><p><RollInText text={item.conversation.title} /></p><Button nativeButton={false} render={<Link href={`/inbox?conversation=${encodeURIComponent(item.conversationId)}`} />}>Open Conversation</Button></div>;
}
function TaskNotificationPreview({ item, onBack }: { item: WorkNotificationItem; onBack: () => void }) {
  const dates = useDates();
  const dir = useWorkDirectory();
  const [detail, setDetail] = useState<LoadedTask | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [, startTransition] = useTransition();

  useEffect(() => {
    let cancelled = false;
    void getTaskAction(item.taskId)
      .catch((error: unknown) => unreachable(error, "Could not load the task"))
      .then((result) => {
        if (cancelled) return;
        if (result.ok) {
          setDetail(result.value);
          setError(null);
        } else setError(result.error);
      });
    return () => {
      cancelled = true;
    };
  }, [item.taskId, version]);

  const task: Pick<Task, "status" | "priority" | "assigneeMemberId" | "dueDate" | "title"> = detail?.task ?? item.task;
  const editable = dir.canEdit && !(detail?.project.archived ?? false);
  const save = (patch: Partial<Pick<Task, "status" | "priority" | "assigneeMemberId" | "dueDate">>) =>
    startTransition(async () => {
      const result = await updateTaskAction({ id: item.taskId, patch });
      if (!result.ok) return toast.error(result.error);
      setVersion((v) => v + 1);
    });
  const recent = useMemo(() => [...(detail?.comments ?? [])].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(-3), [detail]);
  const assignee = dir.person(task.assigneeMemberId);
  const due = task.dueDate ? dueLabel(task.dueDate, dir.today, dates, task.status) : null;

  return (
    <article className="mx-auto flex w-full max-w-180 flex-col gap-5 px-7 py-6">
      <div className="flex items-center gap-2">
        <Button size="sm" variant="ghost" className="-ml-2 @3xl:hidden" onClick={onBack}>
          <ArrowLeft className="size-4" /> Back
        </Button>
        <span className="text-muted-foreground flex items-center gap-1.5 text-xs">
          <ProjectGlyph icon={item.project.icon} color={item.project.color} className="size-3.5" />
          {item.project.name}
          <span aria-hidden>·</span>
          <span className="font-mono">{notificationKey(item)}</span>
        </span>
        <span className="flex-1" />
        <Button size="sm" variant="secondary" nativeButton={false} render={<Link href={`/tasks/${item.taskId}`} />}>
          <ExternalLink className="size-3.5" /> Open task
        </Button>
      </div>
      <div>
        <p className="text-muted-foreground text-sm">{notificationText(item)}</p>
        <h2 className="text-2xl font-semibold mt-1">{task.title}</h2>
      </div>
      {error ? (
        <p className="text-muted-foreground text-sm">{error}</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-1">
            <StatusPicker
              value={task.status}
              disabled={!editable}
              onChange={(status) => save({ status })}
              trigger={
                <PillButton className="border-alpha-medium border text-xs">
                  <TaskStatusIcon status={task.status} className="size-3.5" /> {TASK_STATUS_LABELS[task.status]}
                </PillButton>
              }
            />
            <AssigneePicker
              value={task.assigneeMemberId}
              disabled={!editable}
              projectMemberIds={detail?.project.visibility === "private" ? detail.memberIds : null}
              onChange={(assigneeMemberId) => save({ assigneeMemberId })}
              trigger={
                <PillButton className="border-alpha-medium border text-xs" muted={!assignee}>
                  <WorkAvatar person={assignee} size="xs" /> {assignee ? assignee.name : "Unassigned"}
                </PillButton>
              }
            />
            <PriorityPicker
              value={task.priority}
              disabled={!editable}
              onChange={(priority) => save({ priority })}
              trigger={
                <PillButton className="border-alpha-medium border text-xs" muted={task.priority === "none"}>
                  <PriorityIcon priority={task.priority} className="size-3.5" /> {TASK_PRIORITY_LABELS[task.priority]}
                </PillButton>
              }
            />
            <DatePickerPopover
              label="Due date"
              value={task.dueDate}
              disabled={!editable}
              onChange={(dueDate) => save({ dueDate })}
              trigger={
                <PillButton className={cn("border-alpha-medium border text-xs tabular-nums", due?.tone === "overdue" && "text-destructive")} muted={!due}>
                  {task.dueDate ? formatWorkDay(task.dueDate, dir.today, dates) : "No due date"}
                </PillButton>
              }
            />
          </div>
          <section aria-label="Latest comments" className="flex flex-col gap-3">
            <h3 className="text-xs font-medium text-muted-foreground">
              {detail ? (detail.comments.length ? `Comments (${detail.comments.length})` : "No comments yet") : "Comments"}
            </h3>
            {!detail ? (
              <div className="flex flex-col gap-2" role="status" aria-busy="true">
                <span className="sr-only">Loading comments…</span>
                <Skeleton className="h-4 w-2/3" />
                <Skeleton className="h-4 w-1/2" />
              </div>
            ) : (
              <ol className="flex flex-col gap-3">
                {recent.map((comment) => {
                  const author = dir.person(comment.authorMemberId);
                  return (
                    <li key={comment.id} className="flex gap-2.5">
                      <WorkAvatar person={author} size="md" className="mt-0.5" />
                      <div className="min-w-0 flex-1">
                        <p className="text-sm">
                          <span className="font-medium">{author?.name ?? "Someone"}</span>{" "}
                          <time dateTime={comment.createdAt} className="text-muted-foreground text-xs">
                            {agoText(comment.createdAt, dates)}
                          </time>
                        </p>
                        <CommentBody body={comment.body} />
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}
            {detail && (
              <CommentComposer
                project={detail.project}
                memberIds={detail.memberIds}
                submitLabel="Reply"
                onSubmit={async (body) => {
                  const result = await createTaskCommentAction(item.taskId, body);
                  if (!result.ok) {
                    toast.error(result.error);
                    return false;
                  }
                  setVersion((v) => v + 1);
                  return true;
                }}
              />
            )}
          </section>
        </>
      )}
    </article>
  );
}
