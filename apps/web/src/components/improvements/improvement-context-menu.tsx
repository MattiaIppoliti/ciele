"use client";

import { type ReactElement, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type {
  Improvement,
  ImprovementListItem,
  ImprovementPatch,
  ImprovementStatus,
} from "@agent-hub/core";
import { isoDay } from "@agent-hub/core";
import { PanelRight } from "lucide-react";
import { AnimatedGlyph } from "@/components/ui/animated-icon";
import { Maximize2Icon } from "@/components/ui/icons/maximize-2";
import { toast } from "@/lib/toast";
import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuItem,
  ContextMenuContent,
  ContextMenuLabel,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/motion/context-menu";
import { updateImprovementAction } from "@/app/actions";
import {
  IMPROVEMENT_PRIORITIES,
  IMPROVEMENT_STATUSES,
  improvementKey,
} from "@/lib/improvements";
import { memberDisplayName } from "@/lib/members";
import { UserAvatar } from "@/components/ui/user-avatar";

/** `YYYY-MM-DD` (the `dueDate` storage format) `days` from today, local time. */
function dueDateIn(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return isoDay(d);
}

const DUE_DATE_PRESETS: Array<{ label: string; days: number }> = [
  { label: "Today", days: 0 },
  { label: "Tomorrow", days: 1 },
  { label: "In a week", days: 7 },
];

/**
 * Right-click (or long-press / Shift+F10) menu on an Improvement, shared by the
 * list rows and the Kanban cards, the same menu component the Assistants grid
 * uses, with this entity's fields instead of its actions.
 *
 * Tags offer the ones already in use across the Organization: coining a new tag
 * needs a text field, which lives in the detail panel.
 */
export function ImprovementContextMenu({
  item,
  members,
  tagOptions,
  canEdit,
  onOpenDrawer,
  onTagRemembered,
  onUpdated,
  status,
  onMove,
  children,
}: {
  item: ImprovementListItem;
  members: Array<{ userId: string; email: string }>;
  tagOptions: string[];
  canEdit: boolean;
  /** "Open in side panel", the board's drawer. */
  onOpenDrawer: () => void;
  /**
   * Called with a tag as it is removed: the options come from the tags in use,
   * so without this the last card carrying a tag would take it off the menu.
   */
  onTagRemembered: (tag: string) => void;
  /** Keep progressively loaded rows fresh after their Server Action succeeds. */
  onUpdated: (improvement: Improvement) => void;
  /** The lane the card sits in, the board's optimistic status. */
  status: ImprovementStatus;
  /**
   * The same move a drop makes, so the lane change has a keyboard route and
   * the list and the Kanban share one optimistic status.
   */
  onMove: (status: ImprovementStatus) => void;
  children: ReactElement<React.HTMLAttributes<HTMLElement>>;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  // The body mounts the first time the menu opens: one menu sits closed on
  // every row, and each would otherwise hold a row per member.
  const [armed, setArmed] = useState(false);
  const key = improvementKey(item.seq);

  // The assignee first, so the checked row is on screen without scrolling.
  const sortedMembers = [...members].sort(
    (a, b) => Number(b.userId === item.assigneeId) - Number(a.userId === item.assigneeId),
  );

  function persist(patch: ImprovementPatch, done: string) {
    startTransition(async () => {
      try {
        const updated = await updateImprovementAction(item.id, patch);
        onUpdated(updated);
        toast.success(`${key}, ${done}`);
      } catch {
        toast.error(`Could not update ${key}. Try again.`);
      }
    });
  }

  function toggleTag(tag: string, checked: boolean) {
    const next = checked
      ? [...item.tags, tag].slice(0, 5)
      : item.tags.filter((t) => t !== tag);
    if (checked && item.tags.length >= 5) {
      toast.error("An improvement can carry at most 5 tags");
      return;
    }
    if (!checked) onTagRemembered(tag);
    persist({ tags: next }, checked ? `tagged "${tag}"` : `untagged "${tag}"`);
  }

  return (
    <ContextMenu onOpenChange={(open) => open && setArmed(true)}>
      <ContextMenuTrigger disabled={isPending}>{children}</ContextMenuTrigger>
      <ContextMenuContent
        ariaLabel={`Actions for ${key}`}
        className="no-scrollbar max-h-[calc(100dvh-1.5rem)] w-60 overflow-y-auto"
      >
        <ContextMenuItem textValue="Open in side panel" onSelect={onOpenDrawer}>
          <PanelRight className="size-4" /> Open in side panel
        </ContextMenuItem>
        <ContextMenuItem
          textValue="Open full screen"
          onSelect={() => router.push(`/improvements/${item.id}`)}
        >
          <AnimatedGlyph icon={Maximize2Icon} size={16} /> Open full screen
        </ContextMenuItem>
        {canEdit && armed && (
          <>
            <ContextMenuSeparator />
            <ContextMenuLabel>Move to</ContextMenuLabel>
            <ContextMenuRadioGroup
              value={status}
              onValueChange={(value) => onMove(value as ImprovementStatus)}
            >
              {IMPROVEMENT_STATUSES.map((s) => (
                <ContextMenuRadioItem
                  key={s.value}
                  value={s.value}
                  textValue={s.label}
                >
                  {s.label}
                </ContextMenuRadioItem>
              ))}
            </ContextMenuRadioGroup>

            <ContextMenuSeparator />
            <ContextMenuLabel>Priority</ContextMenuLabel>
            <ContextMenuRadioGroup
              value={item.priority}
              onValueChange={(value) =>
                persist(
                  { priority: value as ImprovementListItem["priority"] },
                  `priority set to ${value}`,
                )
              }
            >
              {IMPROVEMENT_PRIORITIES.map((p) => (
                <ContextMenuRadioItem
                  key={p.value}
                  value={p.value}
                  textValue={p.label}
                >
                  <p.icon className={`size-3.5 ${p.iconColor}`} />
                  {p.label}
                </ContextMenuRadioItem>
              ))}
            </ContextMenuRadioGroup>

            {tagOptions.length > 0 && (
              <>
                <ContextMenuSeparator />
                <ContextMenuLabel>Tags</ContextMenuLabel>
                <div className="no-scrollbar max-h-52 overflow-y-auto">
                  {tagOptions.map((tag) => (
                    <ContextMenuCheckboxItem
                      key={tag}
                      checked={item.tags.includes(tag)}
                      onCheckedChange={(checked) => toggleTag(tag, checked)}
                      textValue={tag}
                      closeOnSelect={false}
                    >
                      <span className="truncate">{tag}</span>
                    </ContextMenuCheckboxItem>
                  ))}
                </div>
              </>
            )}

            <ContextMenuSeparator />
            <ContextMenuLabel>Due date</ContextMenuLabel>
            {DUE_DATE_PRESETS.map((preset) => (
              <ContextMenuItem
                key={preset.label}
                textValue={preset.label}
                inset
                onSelect={() =>
                  persist(
                    { dueDate: dueDateIn(preset.days) },
                    `due ${preset.label.toLowerCase()}`,
                  )
                }
              >
                {preset.label}
              </ContextMenuItem>
            ))}
            <ContextMenuItem
              textValue="No due date"
              inset
              disabled={!item.dueDate}
              onSelect={() => persist({ dueDate: null }, "due date cleared")}
            >
              No due date
            </ContextMenuItem>

            <ContextMenuSeparator />
            <ContextMenuLabel>Assigned to</ContextMenuLabel>
            {/* Last, because it lists every member and the menu scrolls. No
                search field: a menu may hold only menu items, and typing a
                name moves to it, as in any menu. */}
            <ContextMenuRadioGroup
              value={item.assigneeId ?? ""}
              onValueChange={(value) =>
                persist(
                  { assigneeId: value || null },
                  value
                    ? `assigned to ${memberDisplayName(
                        members.find((m) => m.userId === value)?.email,
                      )}`
                    : "unassigned",
                )
              }
            >
              <ContextMenuRadioItem value="" textValue="Unassigned">
                <span className="text-muted-foreground">Unassigned</span>
              </ContextMenuRadioItem>
              {sortedMembers.map((m) => (
                <ContextMenuRadioItem
                  key={m.userId}
                  value={m.userId}
                  textValue={memberDisplayName(m.email)}
                >
                  <UserAvatar userId={m.userId} email={m.email} size="size-5" />
                  <span className="truncate">{memberDisplayName(m.email)}</span>
                </ContextMenuRadioItem>
              ))}
            </ContextMenuRadioGroup>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}
