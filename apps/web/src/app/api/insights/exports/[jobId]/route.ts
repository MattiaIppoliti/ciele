import { NextRequest } from "next/server";
import { INSIGHTS_CAPABILITY } from "@/lib/insights/access";
import { exportKindCapability, insightsExportRefusal } from "@/lib/insights/export-access";
import { ANALYTICS_EXPORTS_BUCKET, FORMAT_CONTENT_TYPES } from "@/lib/storage/exports";
import { serveAdminDownload } from "@/lib/storage/admin-download";
import { requireMember } from "@/lib/authz";
import { isPublicDemo } from "@/lib/demo/mode";
import { renderExportArtifact } from "@/lib/exports/artifacts";

/**
 * Download of a finished analytics export (#801, CYB-05).
 *
 * The Exports page used to mint a ten-minute signed URL for every finished job
 * on every page load, whether or not anyone clicked. That made "a link exists"
 * and "an export left the building" indistinguishable, and put a working URL
 * for the org's whole conversation history into a rendered page. Now the page
 * links here, and the row is written when bytes move.
 *
 * The download needs the Capability that requests the export: `insights:view`,
 * which a Viewer and a Data Viewer hold, or `audit:view` for the audit log. An
 * Insights file covers the whole Organization, so a Member limited to some
 * Assistants is refused it.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ jobId: string }> }
) {
  const { jobId } = await params;
  if (isPublicDemo()) return demoDownload(jobId);
  return serveAdminDownload(request, {
    objectKind: "analytics_export",
    capability: INSIGHTS_CAPABILITY,
    fallbackPath: `export:${jobId}`,
    resolve: async (db, organizationId, session) => {
      // The listing is org-scoped, so a foreign job id is simply absent here.
      const jobs = await db.listExportJobs(organizationId);
      const job = jobs.find((item) => item.id === jobId) ?? null;
      if (!job || job.status !== "done" || !job.storagePath) return null;
      return {
        bucket: ANALYTICS_EXPORTS_BUCKET,
        path: job.storagePath,
        filename: job.storagePath.split("/").pop() ?? `export-${jobId}`,
        capability: exportKindCapability(job.kind),
        refusal: job.kind === "audit_log"
          ? null
          : await insightsExportRefusal({ organizationId, userId: session.userId, role: session.role }),
      };
    },
  });
}

/** The public demo has no file storage, so it makes the file from the sample data. */
async function demoDownload(jobId: string): Promise<Response> {
  const { db, session } = await requireMember();
  const job = (await db.listExportJobs(session.organization.id)).find((item) => item.id === jobId);
  if (!job || job.status !== "done") return new Response("Not found", { status: 404 });
  const { body, format } = await renderExportArtifact(undefined, job);
  return new Response(body as BodyInit, {
    headers: {
      "Content-Type": FORMAT_CONTENT_TYPES[format],
      "Content-Disposition": `attachment; filename="${job.id}.${format}"`,
      "Cache-Control": "no-store",
    },
  });
}
