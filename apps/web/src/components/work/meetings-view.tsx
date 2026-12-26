"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useState } from "react";
import { Plus } from "lucide-react";
import { Button } from "@agent-hub/ui";
import type { Project } from "@agent-hub/core";
import type { MeetingListItem } from "@ciele/ops";
import { useDates } from "@/components/date-format-provider";
import { RollInText, RollRow } from "@/components/motion/roll-in-text";
import { EmptyState } from "@/components/ui/empty-state";
import { decisionsLabel, meetingPeople, meetingTasksLabel } from "@/lib/work/meetings";
import { formatWorkDay } from "@/lib/work/work-format";
import { useWorkDirectory } from "./work-directory";
import { WorkBar } from "./work-ui";

const MeetingDialog = dynamic(() => import("./meeting-dialog").then((module) => module.MeetingDialog), { loading: () => null });

/** A Project's Meetings, the newest first. */
export function MeetingsView({
  project,
  memberIds,
  meetings,
}: {
  project: Project;
  memberIds: readonly string[];
  meetings: MeetingListItem[];
}) {
  const dates = useDates();
  const dir = useWorkDirectory();
  const [creating, setCreating] = useState(false);
  const add = dir.canEdit && !project.archived && (
    <Button size="sm" onClick={() => setCreating(true)}>
      <Plus aria-hidden className="size-3.5" /> New meeting
    </Button>
  );
  return (
    <div className="flex h-full min-h-0 flex-col">
      {meetings.length === 0 ? (
        <EmptyState
          className="flex-1"
          title="No meetings yet"
          description="Add one to keep its summary, decisions and tasks with the project."
          action={add || undefined}
        />
      ) : (
        <>
          {add && (
            <WorkBar>
              <span className="flex-1" />
              {add}
            </WorkBar>
          )}
          <ul className="min-h-0 flex-1 overflow-y-auto">
            {meetings.map((meeting, index) => {
              const people = meetingPeople(meeting, dir.person);
              const facts = [decisionsLabel(meeting.decisions.length), meetingTasksLabel(meeting.tasks)].filter(Boolean).join(" · ");
              return (
                <RollRow key={meeting.id} index={index}>
                  <li className="border-alpha-medium border-b">
                    <Link
                      href={`/projects/${project.id}/meetings/${meeting.id}`}
                      className="press hover:bg-alpha-light flex flex-wrap items-baseline gap-x-4 gap-y-0.5 px-6 py-2.5 text-sm transition-colors"
                    >
                      <span className="min-w-0 flex-1 basis-60 truncate font-medium">
                        <RollInText text={meeting.title} />
                      </span>
                      <span className="text-muted-foreground max-w-72 min-w-0 truncate">{people}</span>
                      <span className="text-muted-foreground">{facts}</span>
                      <span className="text-muted-foreground w-24 text-right whitespace-nowrap">{formatWorkDay(meeting.metOn, dir.today, dates)}</span>
                    </Link>
                  </li>
                </RollRow>
              );
            })}
          </ul>
        </>
      )}
      {creating && (
        <MeetingDialog
          projectId={project.id}
          projectMemberIds={project.visibility === "private" ? memberIds : null}
          onClose={() => setCreating(false)}
        />
      )}
    </div>
  );
}
