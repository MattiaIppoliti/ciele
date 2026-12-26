import { cache } from "react";
import { isOverdue, type Task } from "@agent-hub/core";
import { todayUtc, workDirectoryOp } from "@ciele/ops";
import { runOperation } from "@/lib/operations";
import { requirePageMember } from "@/lib/authz";
import { unreadNotificationCount } from "@/lib/sidebar-counts";

/** What the sidebar's Work group shows (#1053): the My Tasks badge and the starred Projects. */
export interface SidebarWork {
  /** My open Tasks due today or overdue. */
  myTasksDue: number;
  /** Unread Member Notifications (#1067), the Notifications badge. */
  unreadNotifications: number;
  starredProjects: { id: string; name: string; icon: string; color: string; private: boolean }[];
}

const EMPTY: SidebarWork = { myTasksDue: 0, unreadNotifications: 0, starredProjects: [] };

/** People, Labels and Projects the viewer can see, once per request. */
export const workDirectory = cache(() => runOperation(workDirectoryOp, {}));

/**
 * My open Tasks in the Projects I can see, once per request: the sidebar's
 * badge and the Dashboard's My Tasks card. It throws, so a failed read is
 * never shown as an empty list; the callers decide.
 */
export const myOpenTasks = cache(async (): Promise<Task[]> => {
  const { session, db } = await requirePageMember();
  const [directory, mine] = await Promise.all([
    workDirectory(),
    db.table("tasks").list({ assigneeMemberId: session.userId, archivedAt: null }),
  ]);
  const visible = new Set(directory.projects.map((project) => project.id));
  return mine.filter((task) => visible.has(task.projectId) && task.status !== "done");
});

/** Due today or overdue: what the badge counts. */
export const isDue = (task: Pick<Task, "dueDate" | "status">, today: string): boolean =>
  Boolean(task.dueDate) && (task.dueDate === today || isOverdue(task, today));

/**
 * Best effort by design: the sidebar renders on every console page, so a
 * failure here (the deploy window before the work migration lands, a Viewer
 * session that reads nothing) leaves the group without its extras rather than
 * taking the shell down.
 */
export async function sidebarWork(): Promise<SidebarWork> {
  try {
    const today = todayUtc();
    const [directory, mine, unreadNotifications] = await Promise.all([
      workDirectory(),
      myOpenTasks(),
      unreadNotificationCount().catch(() => 0),
    ]);
    const myTasksDue = mine.filter((task) => isDue(task, today)).length;
    const starred = new Set(directory.favorites.flatMap((f) => (f.projectId ? [f.projectId] : [])));
    return {
      myTasksDue,
      unreadNotifications,
      starredProjects: directory.projects
        .filter((p) => starred.has(p.id))
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((p) => ({ id: p.id, name: p.name, icon: p.icon, color: p.color, private: p.visibility === "private" })),
    };
  } catch {
    return EMPTY;
  }
}
