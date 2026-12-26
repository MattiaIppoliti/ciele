"use client";

import { useEffect, useRef } from "react";
import { Button as CieleButton } from "@agent-hub/ui";
import { EmptyState } from "@/components/ui/empty-state";

import { MessageSquareText, SquarePen, Trash2 } from "lucide-react";
import { ScanTextIcon } from "@/components/ui/icons/scan-text";
import { AISidebar, type SidebarResource } from "@/components/agents/ai-sidebar";
import { DAY_GROUP_PREFIX, groupByDay } from "@/lib/history-groups";
import { useDates } from "@/components/date-format-provider";

export interface WidgetConversationSummary {
  id: string;
  title: string;
  updatedAt: string;
}

/** One remembered fact shown in the Memory folder (#666). */
export interface WidgetMemory {
  id: string;
  text: string;
  createdAt: string;
}

/**
 * Full-panel conversation history, the beui AI Sidebar showing only the
 * visitor's conversations (date-grouped folders, most recent first), with the
 * same "My conversations" framing and New chat footer as before. Replaces the
 * chat body while open rather than stacking a list above it.
 *
 * For anonymous visitors this history is whatever the current browser holds
 * (keyed by the per-browser visitor id); there is no cross-device sync.
 */
export function WidgetHistory({
  conversations,
  activeId,
  onSelect,
  onNewChat,
  memoryFolder,
}: {
  conversations: WidgetConversationSummary[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onNewChat: () => void;
  /**
   * The Memory folder (#666): present only for SSO-signed users of an org
   * with long-term memory on, anonymous visitors never receive one.
   */
  memoryFolder?: {
    memories: WidgetMemory[];
    onDelete: (id: string) => void;
  } | null;
}) {
  // The view takes focus when it opens. Left on the header button that
  // opened it (or dropped to the page, when that button did not survive the
  // change), a keyboard user would have to find the list and a screen reader
  // would say nothing about it. The title is read out, and the next Tab is
  // the first Conversation. Closing the view sends focus back to the button.
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    titleRef.current?.focus();
  }, []);

  const dates = useDates();
  const groups: SidebarResource[] = groupByDay(conversations, dates).map((group) => ({
    id: group.id,
    label: group.label,
    kind: "folder",
    children: group.entries.map((c) => ({
      id: c.id,
      label: c.title || "Untitled conversation",
      kind: "file",
    })),
  }));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-b px-4">
        <h2
          ref={titleRef}
          tabIndex={-1}
          className="text-primary border-primary inline-block border-b-2 px-1 pt-3 pb-2 text-sm font-semibold outline-none"
        >
          My conversations
        </h2>
      </div>
      <div className="no-scrollbar flex-1 overflow-y-auto px-2 py-2">
        {groups.length === 0 ? (
          <EmptyState size="sm" title="No previous conversations"  />
        ) : (
          <AISidebar
            items={groups}
            activeId={activeId}
            defaultExpandedIds={groups.map((group) => group.id)}
            onActiveChange={(id) => {
              // Day-group folders toggle; only conversation rows navigate.
              if (!id.startsWith(DAY_GROUP_PREFIX)) onSelect(id);
            }}
            renderIcon={(item) =>
              item.kind === "file" ? (
                <MessageSquareText className="size-4" />
              ) : undefined
            }
            ariaLabel="My conversations"
            className="w-full"
          />
        )}
        {memoryFolder && (
          <div className="mt-4">
            <div className="bg-border mx-4 h-px" />
            <p className="text-muted-foreground flex items-center gap-2 px-4 pt-4 pb-1.5 text-sm">
              <ScanTextIcon className="size-4" /> Memory
            </p>
            {memoryFolder.memories.length === 0 ? (
              <p className="text-muted-foreground px-4 py-2 text-sm">
                Nothing remembered yet.
              </p>
            ) : (
              <ul>
                {memoryFolder.memories.map((memory) => (
                  <li
                    key={memory.id}
                    className="group flex items-start justify-between gap-3 px-4 py-2 text-[0.9375rem]"
                  >
                    <span className="min-w-0">{memory.text}</span>
                    <CieleButton variant="destructive" size="icon-sm"
                      type="button"
                      onClick={() => memoryFolder.onDelete(memory.id)}
                      aria-label="Forget this"
                      className="text-muted-foreground hover:text-destructive shrink-0 pt-0.5 opacity-60 transition-opacity group-hover:opacity-100"
                    >
                      <Trash2 className="size-4" />
                    </CieleButton>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
      <div className="flex justify-center border-t px-4 py-3">
        <CieleButton variant="secondary" size="sm"
          type="button"
          onClick={onNewChat}
          className="inline-flex items-center gap-2 rounded-lg border px-4 py-2 text-sm font-medium transition-colors hover:bg-muted"
        >
          <SquarePen className="size-4" /> New chat
        </CieleButton>
      </div>
    </div>
  );
}
