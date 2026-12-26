import { IMPROVEMENT_WORKFLOW, taskKey, type DashboardCardSize } from "@agent-hub/core";
import { todayUtc, workActivityOp } from "@ciele/ops";
import { CARD_ROWS } from "@/components/dashboard/dashboard-cards";
import { CardCount, CardEmpty, CardFigures, CardRows } from "@/components/dashboard/card-parts";
import { requirePageMember } from "@/lib/authz";
import { formatCount } from "@/lib/format";
import { runOperation } from "@/lib/operations";
import { serverDates } from "@/lib/server-dates";
import { activityActor, activityText, type ActivityNames } from "@/lib/work/activity-text";
import { isDue, myOpenTasks, workDirectory } from "@/lib/work/sidebar-work";
import { agoText, dueLabel } from "@/lib/work/work-format";

export async function myTasksCard(size: DashboardCardSize) {
  const [mine, directory, dates] = await Promise.all([myOpenTasks(), workDirectory(), serverDates()]);
  const today = todayUtc();
  const next = mine
    .flatMap((task) => (task.dueDate ? [{ ...task, dueDate: task.dueDate }] : []))
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  if (next.length === 0) return <CardEmpty>No tasks due</CardEmpty>;
  return (
    <>
      <CardCount count={mine.filter((task) => isDue(task, today)).length} label="due today or overdue" />
      <CardRows
        rows={next.slice(0, CARD_ROWS[size]).map((task) => {
          const due = dueLabel(task.dueDate, today, dates, task.status);
          const project = directory.projects.find((candidate) => candidate.id === task.projectId);
          return {
            id: task.id,
            title: task.title,
            detail: [taskKey(project?.key ?? "TASK", task.seq), project?.name].filter(Boolean).join(" · "),
            aside: due.tone === "overdue" ? <span className="text-destructive">{due.text}</span> : due.text,
            // My Tasks and not `/tasks/<id>`: a Support Agent cannot open that page.
            href: `/my-tasks?task=${encodeURIComponent(task.id)}`,
          };
        })}
      />
    </>
  );
}

export async function improvementsCard() {
  const { db, organizationId } = await requirePageMember();
  const counts = await db.countImprovementsByStatus(organizationId);
  return (
    <CardFigures
      figures={(["to_do", "in_progress", "in_review"] as const).map((status) => ({
        label: IMPROVEMENT_WORKFLOW[status].label,
        value: formatCount(counts[status]),
      }))}
    />
  );
}

/** Newest first; the read sizes itself to the card. */
export async function activityCard(size: DashboardCardSize) {
  const [entries, directory, dates] = await Promise.all([
    runOperation(workActivityOp, { limit: CARD_ROWS[size] }),
    workDirectory(),
    serverDates(),
  ]);
  if (entries.length === 0) return <CardEmpty>No activity yet</CardEmpty>;
  const names: ActivityNames = {
    person: (id) => directory.people.find((person) => person.userId === id)?.name ?? null,
    label: (id) => directory.labels.find((label) => label.id === id)?.name ?? null,
    teammate: (id) => directory.teammates.find((teammate) => teammate.id === id)?.name ?? null,
    today: todayUtc(),
    dates,
  };
  return (
    <CardRows
      rows={entries.map((entry) => ({
        id: entry.id,
        title: `${activityActor(entry, names)} ${activityText(entry, names)}`,
        detail: directory.projects.find((project) => project.id === entry.projectId)?.name,
        aside: agoText(entry.createdAt, dates),
        href: `/projects/${encodeURIComponent(entry.projectId)}/activity`,
      }))}
    />
  );
}
