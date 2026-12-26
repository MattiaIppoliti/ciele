"use client";

import { TASK_PRIORITIES, TASK_PRIORITY_LABELS } from "@agent-hub/core";
import type { TriageOptions } from "@ciele/ops";
import { FilterSelect } from "@/components/ui/filter-select";
import type { InboxFilters } from "@/lib/inbox/conversation-filter";
import { cn } from "@/lib/utils";

type TriageFilters = Pick<InboxFilters, "status" | "priority" | "assignee" | "label">;

function Toggle({ on, onClick, children }: { on: boolean; onClick: () => void; children: string }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cn(
        "press-control rounded-md px-2 py-1 text-xs",
        on ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/50"
      )}
    >
      {children}
    </button>
  );
}

/** "Open" and "Assigned to me" above the list, and the way into a selection. */
export function TriageToggles({
  filters,
  onChange,
  selecting,
  onSelecting,
}: {
  filters: TriageFilters;
  onChange: (patch: Partial<TriageFilters>) => void;
  selecting: boolean;
  /** Left out for a Role that may not change anything. */
  onSelecting?: (selecting: boolean) => void;
}) {
  const open = filters.status === "open" && filters.assignee === "";
  const mine = filters.status === "open" && filters.assignee === "me";
  return (
    <div role="group" aria-label="Triage" className="flex gap-1 px-1 pb-1">
      <Toggle on={open} onClick={() => onChange({ status: open ? "" : "open", assignee: "" })}>
        Open
      </Toggle>
      <Toggle on={mine} onClick={() => onChange(mine ? { status: "", assignee: "" } : { status: "open", assignee: "me" })}>
        Assigned to me
      </Toggle>
      {onSelecting && (
        <button
          type="button"
          onClick={() => onSelecting(!selecting)}
          className="press-control text-muted-foreground hover:bg-muted/50 ml-auto rounded-md px-2 py-1 text-xs"
        >
          {selecting ? "Done" : "Select"}
        </button>
      )}
    </div>
  );
}

/** The "Triage" group of the Filters panel. */
export function TriageFilterFields({
  filters,
  onChange,
  options,
  available,
  viewerId,
}: {
  filters: TriageFilters;
  onChange: (patch: Partial<TriageFilters>) => void;
  options: TriageOptions;
  available: boolean;
  viewerId: string;
}) {
  return (
    <>
      <p className="text-muted-foreground pt-2 text-xs font-semibold tracking-wider uppercase">Triage</p>
      <FilterSelect
        label="Status"
        value={filters.status}
        placeholder="Any"
        options={[
          { value: "none", label: "No status" },
          { value: "open", label: "Open" },
          { value: "closed", label: "Closed" },
        ]}
        onChange={(status) => onChange({ status: status as InboxFilters["status"] })}
      />
      <FilterSelect
        label="Priority"
        value={filters.priority}
        placeholder="Any priority"
        options={TASK_PRIORITIES.map((value) => ({ value, label: TASK_PRIORITY_LABELS[value] }))}
        onChange={(priority) => onChange({ priority: priority as InboxFilters["priority"] })}
      />
      <FilterSelect
        label="Assignee"
        value={filters.assignee}
        placeholder="Anyone"
        options={[
          { value: "me", label: "Me" },
          { value: "none", label: "Unassigned" },
          ...options.people
            .filter((person) => person.userId !== viewerId)
            .map((person) => ({ value: person.userId, label: person.name })),
        ]}
        onChange={(assignee) => onChange({ assignee })}
      />
      <FilterSelect
        label="Label"
        value={filters.label}
        placeholder="Any label"
        options={options.labels.map((label) => ({ value: label.id, label: label.name }))}
        onChange={(label) => onChange({ label })}
      />
      {!available && (
        <p className="text-muted-foreground text-xs">These filters are not available yet. Try again in a few minutes.</p>
      )}
    </>
  );
}
