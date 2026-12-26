"use client";
import { StatusBadge as StatusPill } from "@/components/spaceui/status-badge";

import { SlotPortal, TOP_BAR_SLOT } from "@/components/shell/slot-portal";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { ExportSchedule, ExportJobKind, ExportJobStatus, InsightsFilter } from "@agent-hub/core";
import { IconFile } from "@pixilui/icons/react/file";
import { Download, RotateCw } from "lucide-react";
import { Loader2, TriangleAlert } from "lucide-react";
import { retryExportJobAction } from "@/app/(admin)/insights/exports/actions";
import { ScheduledExportsPanel } from "./scheduled-exports-panel";
import { CreateExportDialog } from "@/components/insights/create-export-dialog";

import { Button } from "@agent-hub/ui";
import { formatCount } from "@/lib/format";
import { actionErrorMessage } from "@/lib/action-error";
import { toast } from "@/lib/toast";
import { StateIcon, type IconState } from "@/components/ui/state-icon";
import { EmptyState } from "@/components/ui/empty-state";
import { RollInText, RollRow } from "@/components/motion/roll-in-text";
import { useDates } from "@/components/date-format-provider";

export interface ExportRow {
  id: string;
  /** The name given in Create export; null on an export from before names existed. */
  name: string | null;
  kind: ExportJobKind;
  status: ExportJobStatus;
  format: string;
  error: string;
  createdAt: string;
  updatedAt: string;
  downloadUrl: string | null;
}

const KIND_LABELS: Record<ExportJobKind, string> = {
  audit_log: "Audit log",
  insights_overview: "Aggregated insights",
  insights_datapoints: "Datapoints",
  insights_languages: "Languages",
};

/** How often the list re-reads itself while a job is still building. */
const POLL_MS = 4000;

const STATUS: Record<
  ExportJobStatus,
  { label: string; variant: "secondary" | "destructive" | "outline" }
> = {
  queued: { label: "Queued", variant: "outline" },
  running: { label: "Generating", variant: "outline" },
  done: { label: "Ready", variant: "secondary" },
  error: { label: "Failed", variant: "destructive" },
};

const ICON_STATE: Record<ExportJobStatus, IconState> = {
  queued: "waiting",
  running: "working",
  done: "done",
  error: "failed",
};

function StatusBadge({ status }: { status: ExportJobStatus }) {
  const { label } = STATUS[status];
  return (
    <StatusPill
      status={status === "done" ? "online" : status === "error" ? "error" : status === "running" ? "info" : "away"}
      animated={status === "running"}
      primaryText={<RollInText text={label} />}
    />
  );
}

const inProgress = (row: ExportRow) => row.status === "queued" || row.status === "running";

export function ExportsClient({
  rows,
  insights,
  refusal,
}: {
  rows: ExportRow[];
  /** What the Create export dialog and the schedules need; null when the Member may not have Insights exports. */
  insights: {
    schedules: { available: boolean; items: ExportSchedule[] };
    members: Array<{ userId: string; email: string }>;
    canManageSchedules: boolean;
    assistants: Array<{ id: string; title: string }>;
    defaultFilter: InsightsFilter;
  } | null;
  /** Why the Insights exports are missing, for a Member limited to some Assistants. */
  refusal: string | null;
}) {
  const dates = useDates();
  const router = useRouter();
  const [retrying, startRetry] = useTransition();
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const active = rows.filter(inProgress).length;

  // The job runs off the request path, so nothing pushes its progress here:
  // re-read the page until every job has settled.
  useEffect(() => {
    if (active === 0) return;
    const id = window.setInterval(() => router.refresh(), POLL_MS);
    return () => window.clearInterval(id);
  }, [active, router]);

  function retry(id: string) {
    setRetryingId(id);
    startRetry(async () => {
      try {
        await retryExportJobAction(id);
        toast.success("Export queued again.");
      } catch (error) {
        toast.error(actionErrorMessage(error, "Couldn't retry the export. Reload the page and try again."));
      }
    });
  }

  return (
    <div className="flex h-full flex-col">
      {insights && (
        <SlotPortal id={TOP_BAR_SLOT}>
          <CreateExportDialog assistants={insights.assistants} defaultFilter={insights.defaultFilter} />
        </SlotPortal>
      )}

      <p role="status" aria-live="polite" className="sr-only">
        {active > 0
          ? `${formatCount(active)} export${active === 1 ? "" : "s"} in progress…`
          : rows.length > 0
            ? "No exports in progress."
            : ""}
      </p>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-6">
        {insights && <ScheduledExportsPanel items={insights.schedules.items} available={insights.schedules.available} members={insights.members} assistants={insights.assistants} defaultFilter={insights.defaultFilter} canManage={insights.canManageSchedules} />}
        {refusal && (
          <EmptyState
            className="mb-6 rounded-xl border border-dashed"
            title="Insights exports are not available to you"
            description={refusal}
          />
        )}
        {rows.length === 0 ? !refusal && (
          <EmptyState
            className="rounded-xl border border-dashed"
            title="No exports yet"

          />
        ) : (
          <ul className="divide-border overflow-hidden rounded-xl border divide-y">
            {rows.map((row, index) => (
              <RollRow key={row.id} index={index}>
              <li className="flex flex-wrap items-center gap-3 px-4 py-3">
                <StateIcon icon={IconFile} state={ICON_STATE[row.status]} size={20} className="text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">
                    <RollInText text={row.name ?? KIND_LABELS[row.kind]} />
                  </p>
                  <p className="text-muted-foreground truncate text-xs">
                    <RollInText text={`${KIND_LABELS[row.kind]} · ${row.format.toUpperCase()}`} />
                  </p>
                  <p className="text-muted-foreground truncate text-xs">
                    <RollInText text={`Requested ${dates.dateTime(row.createdAt)} UTC`} />
                  </p>
                  {row.status === "error" && row.error && (
                    <p className="text-destructive mt-0.5 text-xs break-words">
                      {row.error.replace(/\.?$/, ".")} Retry, or request a new export if it
                      fails again.
                    </p>
                  )}
                </div>
                <StatusBadge status={row.status} />
                {row.status === "done" && row.downloadUrl && (
                  <Button
                    variant="outline"
                    size="sm"
                    render={<a href={row.downloadUrl} download />}
                  >
                    <Download className="size-4" aria-hidden /> Download
                  </Button>
                )}
                {row.status === "error" && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => retry(row.id)}
                    disabled={retrying && retryingId === row.id}
                  >
                    {retrying && retryingId === row.id ? (
                      <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden />
                    ) : (
                      <RotateCw className="size-4" aria-hidden />
                    )}{" "}
                    Retry
                  </Button>
                )}
                {row.status === "done" && !row.downloadUrl && (
                  <span className="text-muted-foreground flex items-center gap-1 text-xs">
                    <TriangleAlert className="size-3" aria-hidden /> Link unavailable
                  </span>
                )}
              </li>
              </RollRow>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
