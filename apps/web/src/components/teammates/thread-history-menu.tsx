"use client";

import { Button as CieleButton } from "@agent-hub/ui";
import { ThreadRow } from "@/components/thread-row";
import { ThreadListControls, useThreadListView, useThreadPreferences } from "@/components/thread-preferences";
import { RollInText } from "@/components/motion/roll-in-text";

import { EmptyState } from "@/components/ui/empty-state";

import { useMemo, useState } from "react";
import { usePathname } from "next/navigation";
import { Link2, MessageCircle, Search } from "lucide-react";
import { groupByDay, relativeShort } from "@/lib/history-groups";
import { useDates } from "@/components/date-format-provider";

export interface HistoryMenuEntry {
  id: string;
  label: string;
  updatedAt: string;
  /** Colleagues with the link can read it. */
  shared?: boolean;
}

/**
 * A chat's past conversations as a menu under its header (Notion's), rather
 * than a panel that replaces the transcript: the thread stays on screen while
 * you look for another, and picking one swaps it in place.
 *
 * Grouped by day like every history in the console, newest first, with a
 * filter for a long one. It is the content of the `ChatHeader`'s history
 * popover, which owns closing on Escape and on a press outside; the host
 * closes it on a pick.
 */
export function ThreadHistoryMenu({
  entries,
  activeId,
  disabled,
  onPick,
}: {
  entries: readonly HistoryMenuEntry[];
  activeId: string | null;
  /** While a turn streams, switching would let it write into the wrong thread. */
  disabled: boolean;
  onPick: (id: string) => void;
}) {
  const dates = useDates();
  // The chat this menu hangs from is the page itself, whichever Teammate it is.
  const pathname = usePathname();
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);

  const preferences = useThreadPreferences();
  const [view, setView] = useThreadListView();
  const visibleEntries = entries.filter(entry => preferences.visible({ kind: "conversation", id: entry.id }, view));
  const needle = query.trim().toLowerCase();
  const groups = useMemo(
    () =>
      groupByDay(
        needle ? visibleEntries.filter((entry) => entry.label.toLowerCase().includes(needle)) : visibleEntries, dates
      ),
    [visibleEntries, needle, dates]
  );

  return (
    <>
      <ThreadListControls value={view} onChange={setView} />
      {searching && (
        <div className="relative border-b p-2">
          <Search className="text-muted-foreground absolute top-1/2 left-4 size-3.5 -translate-y-1/2" />
          <input
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search conversations…"
            aria-label="Search conversations"
            className="bg-transparent w-full rounded-md py-1.5 pr-2 pl-7 text-sm outline-none"
          />
        </div>
      )}
      <div className="no-scrollbar min-h-0 flex-1 overflow-y-auto p-1.5">
        {entries.length === 0 ? (
          <EmptyState size="sm" title="No conversations yet"  />
        ) : groups.length === 0 ? (
          <EmptyState size="sm" title="No matching conversations"  />
        ) : (
          groups.map((group, index) => (
            <div key={group.id}>
              <div className="text-muted-foreground flex h-8 items-center px-2.5 text-xs font-medium">
                <span className="flex-1">{group.label}</span>
                {index === 0 && !searching && (
                  <CieleButton variant="ghost" size="icon-sm"
                    type="button"
                    aria-label="Search conversations"
                    onClick={() => setSearching(true)}
                    className="press-control hover:bg-foreground/[0.07] hover:text-foreground -mr-1 flex size-6 items-center justify-center rounded-md"
                  >
                    <Search className="size-3.5" />
                  </CieleButton>
                )}
              </div>
              {group.entries.map((entry) => (
                <ThreadRow key={entry.id} target={{ kind: "conversation", id: entry.id }} label={entry.label} href={`${pathname}?c=${entry.id}`} height={40} disabled={disabled}>
                <button
                  type="button"
                  disabled={disabled}
                  aria-current={entry.id === activeId ? "true" : undefined}
                  onClick={() => onPick(entry.id)}
                  className={`press flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-sm transition-colors disabled:opacity-50 ${
                    entry.id === activeId ? "bg-foreground/[0.1]" : "hover:bg-foreground/[0.07]"
                  }`}
                >
                  <MessageCircle className="text-muted-foreground size-4 shrink-0" />
                  <span className="min-w-0 flex-1 truncate"><RollInText text={entry.label} /></span>
                  {entry.shared && <Link2 role="img" aria-label="Shared" className="text-muted-foreground size-3.5 shrink-0" />}
                  <span className="text-muted-foreground shrink-0 text-xs">
                    {relativeShort(entry.updatedAt, dates)}
                  </span>
                </button>
                </ThreadRow>
              ))}
            </div>
          ))
        )}
      </div>
    </>
  );
}
