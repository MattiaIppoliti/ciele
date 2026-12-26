import { listExportSchedulesOp } from "@ciele/ops";
import { runOperation } from "@/lib/operations";
import { can } from "@/lib/rbac";
import { ExportsClient, type ExportRow } from "@/components/insights/exports-client";
import { requireExportsPageAccess } from "@/lib/insights/export-access";
import { defaultInsightsFilter } from "@/lib/insights/report";

export const dynamic = "force-dynamic";

export default async function ExportsPage() {
  // Neither Capability: the console gate shows the permission page, and the
  // export list is not read, so it is not in the payload either.
  const access = await requireExportsPageAccess();
  if (!access) return null;
  const { organizationId, db, reads } = access.member;

  const [jobs, insights] = await Promise.all([
    db.listExportJobs(organizationId),
    access.insights
      ? Promise.all([reads.assistants(), runOperation(listExportSchedulesOp, {}), db.listMembers(organizationId)]).then(
          ([assistants, schedules, members]) => ({
            assistants: assistants.map((a) => ({ id: a.id, title: a.title })),
            schedules,
            members: members.map((member) => ({ userId: member.userId, email: member.email })),
            canManageSchedules: can(access.member, "exports:schedule"),
            defaultFilter: defaultInsightsFilter(),
          }),
        )
      : null,
  ]);

  // Only the jobs this Member may download: a row carries the export's name.
  const listed = jobs.filter((job) => (job.kind === "audit_log" ? access.audit : access.insights));
  const rows: ExportRow[] = listed.map((job) => ({
    id: job.id,
    name: typeof job.params.name === "string" && job.params.name ? job.params.name : null,
    kind: job.kind,
    status: job.status,
    format: job.format,
    error: job.error,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    // A link to our own route, not a signed URL minted for every finished job
    // on every page load whether or not anyone clicked (#801, CYB-05). The
    // route authorizes at click time and records the bytes it serves.
    downloadUrl:
      job.status === "done" && job.storagePath
        ? `/api/insights/exports/${encodeURIComponent(job.id)}`
        : null,
  }));

  return <ExportsClient rows={rows} insights={insights} refusal={access.refusal} />;
}
