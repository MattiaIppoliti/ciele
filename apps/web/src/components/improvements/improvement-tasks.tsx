"use client";

import { useId, useState } from "react";
import dynamic from "next/dynamic";
import { Plus } from "lucide-react";
import { Button } from "@agent-hub/ui";
import { RollInText } from "@/components/motion/roll-in-text";
import { UserAvatar } from "@/components/ui/user-avatar";
import { NewTaskDialog } from "@/components/work/new-task-dialog";
import { WorkDirectoryProvider } from "@/components/work/work-directory";
import { LinkedTaskRow } from "@/components/work/linked-task-row";
import { useWorkContext } from "@/components/work/use-work-context";
import type { Task } from "@agent-hub/core";
import { memberDisplayName } from "@/lib/members";
import {
  improvementTaskProgress,
  improvementTaskRow,
  mergeImprovementTaskRows,
  type ImprovementTaskRow,
} from "@/lib/work/improvement-tasks";

const SuggestTasksDialog = dynamic(
  () => import("@/components/work/suggest-tasks-dialog").then((module) => module.SuggestTasksDialog),
  { ssr: false }
);

/**
 * The Tasks that resolve an Improvement (ADR-0027 rule 2), and the Create task
 * button that files one with the link already set, or Suggest tasks, which files several. Creating is a Task write,
 * so `canCreate` is the caller's rank on Tasks, not on Improvements.
 *
 * The New task dialog names Projects and people from the work directory. The
 * board's drawer renders this too, and it has none, so the directory is read
 * the first time the button is pressed rather than with every Improvement.
 */
export function ImprovementTasks({
  improvementId,
  improvementSeq,
  title,
  projectId,
  tasks,
  members,
  canCreate,
}: {
  improvementId: string;
  improvementSeq: number;
  /** The Improvement's current title and Project, which a new Task starts from. */
  title: string;
  projectId: string | null;
  tasks: ImprovementTaskRow[];
  members: { userId: string; email: string }[];
  canCreate: boolean;
}) {
  /**
   * Tasks created here. The page's own read refreshes with the action that
   * created them, the drawer's does not, so they are held until a read
   * carries them.
   */
  const [created, setCreated] = useState<ImprovementTaskRow[]>([]);
  const { work, loading: opening, load } = useWorkContext();
  const [dialog, setDialog] = useState<"create" | "suggest" | null>(null);
  const headingId = useId();

  const rows = mergeImprovementTaskRows(tasks, created);
  const progress = improvementTaskProgress(rows);

  async function open(which: "create" | "suggest") {
    if (await load()) setDialog(which);
  }
  function add(task: Task) {
    const key = work?.directory.projects.find((project) => project.id === task.projectId)?.key;
    setCreated((current) => [...current, improvementTaskRow(task, key)]);
  }

  return (
    <section aria-labelledby={headingId}>
      <div className="mb-2 flex min-h-8 items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 id={headingId} className="text-base font-semibold">
            Tasks
          </h2>
          {progress.total > 0 && (
            <span className="text-muted-foreground text-xs tabular-nums">
              <RollInText text={`${progress.done}/${progress.total} done`} />
            </span>
          )}
        </div>
        {canCreate && (
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" disabled={opening} onClick={() => void open("suggest")}>
              Suggest tasks
            </Button>
            <Button size="sm" variant="secondary" loading={opening} onClick={() => void open("create")}>
              <Plus className="size-4" />
              Create task
            </Button>
          </div>
        )}
      </div>

      {rows.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          No tasks resolve this improvement yet. When every task linked here is done, it moves to In
          Review for someone to close.
        </p>
      ) : (
        <ul className="divide-alpha-medium border-alpha-medium divide-y overflow-hidden rounded-xl border">
          {rows.map((row, index) => {
            const assignee = row.assigneeMemberId
              ? (members.find((member) => member.userId === row.assigneeMemberId) ?? null)
              : null;
            return (
              <LinkedTaskRow key={row.id} row={row} index={index}>
                {assignee && (
                  <span className="text-muted-foreground flex max-w-40 shrink-0 items-center gap-1.5 text-xs">
                    <UserAvatar userId={assignee.userId} email={assignee.email} size="size-5" />
                    <span className="truncate">
                      <RollInText text={memberDisplayName(assignee.email)} />
                    </span>
                  </span>
                )}
              </LinkedTaskRow>
            );
          })}
        </ul>
      )}

      {dialog && work && (
        <WorkDirectoryProvider
          directory={work.directory}
          today={work.today}
          viewerId={work.viewerId}
          canEdit={work.canEdit}
        >
          {dialog === "suggest" ? (
            <SuggestTasksDialog
              source={{ source: "improvement", id: improvementId }}
              preferredProjectId={projectId}
              onClose={() => setDialog(null)}
              onCreated={add}
            />
          ) : (
            <NewTaskDialog
              open
              onClose={() => setDialog(null)}
              defaults={{ title, projectId }}
              resolves={{ id: improvementId, seq: improvementSeq }}
              onCreated={add}
            />
          )}
        </WorkDirectoryProvider>
      )}
    </section>
  );
}
