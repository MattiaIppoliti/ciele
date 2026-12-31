import type { SupabaseClient } from "@supabase/supabase-js";
import type { ExportJobFormat } from "@agent-hub/core";

/**
 * Private bucket for generated report artifacts (ADR-0010). Only the service
 * role reads or writes it: the export runner writes, and the console download
 * route delivers after its own check. No Member session reaches it, and it has
 * no public URL.
 * Reuses the per-org path layout established by the public-assets bucket
 * (#33): org/{organizationId}/exports/{jobId}.{ext}.
 */
export const ANALYTICS_EXPORTS_BUCKET = "analytics-exports";

const FORMAT_EXTENSIONS: Record<ExportJobFormat, string> = {
  csv: "csv",
  json: "json",
  xlsx: "xlsx",
};

/** Must stay within the bucket's `allowed_mime_types` (20260927140000_export_kinds_formats.sql). */
export const FORMAT_CONTENT_TYPES: Record<ExportJobFormat, string> = {
  csv: "text/csv",
  json: "application/json",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

export function exportObjectPath(input: {
  organizationId: string;
  jobId: string;
  format: ExportJobFormat;
}): string {
  const ext = FORMAT_EXTENSIONS[input.format];
  return `org/${input.organizationId}/exports/${input.jobId}.${ext}`;
}

/** Writes an export artifact for the given job and returns its storage path. */
export async function uploadExportArtifact(
  client: SupabaseClient,
  input: {
    organizationId: string;
    jobId: string;
    format: ExportJobFormat;
    body: string | Uint8Array;
  }
): Promise<{ path: string }> {
  const path = exportObjectPath(input);
  const { error } = await client.storage
    .from(ANALYTICS_EXPORTS_BUCKET)
    .upload(path, input.body, {
      contentType: FORMAT_CONTENT_TYPES[input.format],
      // Re-runs (retry, stale reclaim) overwrite the same object, the job id
      // is stable, so a repeated run is idempotent at the storage seam too.
      upsert: true,
    });
  if (error) throw error;
  return { path };
}
