"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { RollInText, RollRow } from "@/components/motion/roll-in-text";
import { cn } from "@/lib/utils";
import type { ImprovementTaskRow } from "@/lib/work/improvement-tasks";
import { TaskStatusIcon } from "./work-icons";

/** One Task in the list of an Improvement or a Conversation. `children` go at its end. */
export function LinkedTaskRow({ row, index, children }: { row: ImprovementTaskRow; index: number; children?: ReactNode }) {
  return (
    <RollRow index={index}>
      <li>
        <Link
          href={`/tasks/${row.id}`}
          className={cn(
            "press hover:bg-alpha-light flex min-h-10 items-center gap-2.5 px-3 py-2 text-sm transition-colors",
            row.archived && "text-muted-foreground"
          )}
        >
          <TaskStatusIcon status={row.status} className="size-3.5" />
          <span className="text-muted-foreground shrink-0 font-mono text-xs">
            <RollInText text={row.key} />
          </span>
          <span className="min-w-0 flex-1 truncate">
            <RollInText text={row.title} />
          </span>
          {row.archived && <span className="text-muted-foreground shrink-0 text-xs">Archived</span>}
          {children}
        </Link>
      </li>
    </RollRow>
  );
}
