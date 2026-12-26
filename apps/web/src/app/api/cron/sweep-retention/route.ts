import { withCronAuth } from "@/lib/cron-auth";
import { removeKnowledgeOriginals } from "@/lib/storage/assets";
import { sweepOrphanedKnowledgeOriginals } from "@/lib/storage/knowledge-orphans";
import { removeWorkFiles } from "@/lib/storage/work-files";
import {
  createSupabaseServiceClient,
  isSupabaseServiceConfigured,
  objectStorageClient,
} from "@/lib/supabase/service";
import { getWidgetDb } from "@/lib/widget-db";
import {
  sweepDataRetention,
  sweepDeletedTaskComments,
  sweepExpiredFlowRuns,
  sweepExpiredMemberNotifications,
  sweepExpiredObjectAccess,
  sweepExpiredTraces,
  sweepExpiredTranscripts,
  sweepExpiredTrash,
} from "@agent-hub/agent";

/**
 * Retention sweeps (#573 traces, #801/CYB-12 transcripts), the HTTP adapter.
 *
 * Cron auth in, the tick's report out. What a tick actually does lives in
 * `@agent-hub/agent`, where it is tested without a request: `sweepExpiredTraces`
 * strips expired Turn Traces and keeps the messages, `sweepExpiredTranscripts`
 * deletes whole expired Conversations. The route was `sweep-traces` until the
 * second sweep joined it; a name that says "traces" over a tick that deletes
 * transcripts is the kind of surprise a rename is for.
 *
 * Scheduled daily in vercel.json; both sweeps are idempotent, so a finer
 * schedule only changes how promptly expired data disappears. Protected by
 * CRON_SECRET (Vercel sends it as a Bearer token); without the secret
 * configured we refuse to run.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const noOrphans = { knowledgeOrphansScannedOrgs: 0, knowledgeOrphansRemoved: 0 };

export const GET = withCronAuth(async () => {
  const db = getWidgetDb();
  // Six policies, one tick: the two tenant-set windows (either, both, or
  // neither, #801/CYB-12; Work Activity rides the transcript one, #1051), the
  // fixed operational window on the object-access ledger (#801/CYB-19), the
  // 90 days a Member Notification is kept (#1067) and the day a deleted Task
  // comment waits before it is gone (#1055). One schedule, one report to read.
  // Plus the storage backstop: knowledge originals no Source names any more
  // (an Organization deleted whole, or files orphaned before Source deletes
  // removed them). Isolated, a storage outage must not fail the row sweeps.
  // Flow Runs go after 30 days, in as many batches as that takes.
  // The Data retention tab adds two more tenant-set windows, messages and
  // Improvements, swept on the same tick.
  // Last, what has been in the Trash for 30 days, with its uploads.
  const [traces, transcripts, dataRetention, objectAccess, memberNotifications, flowRuns, deletedComments, trash, knowledgeOrphans] = await Promise.all([
    sweepExpiredTraces({ db }),
    sweepExpiredTranscripts({ db }),
    sweepDataRetention({ db }),
    sweepExpiredObjectAccess({ db }),
    sweepExpiredMemberNotifications({ db }),
    sweepExpiredFlowRuns({ db }),
    sweepDeletedTaskComments({ db }),
    sweepExpiredTrash({ db }, async (paths) => {
      const isWorkFile = (path: string) => /^org\/[^/]+\/projects\//.test(path);
      await removeWorkFiles(objectStorageClient(), paths.filter(isWorkFile));
      if (!isSupabaseServiceConfigured()) return;
      await removeKnowledgeOriginals(createSupabaseServiceClient(), paths.filter((path) => !isWorkFile(path)));
    }),
    isSupabaseServiceConfigured()
      ? sweepOrphanedKnowledgeOriginals(createSupabaseServiceClient()).catch((error) => {
          console.error("[retention] knowledge orphan sweep failed:", error);
          return noOrphans;
        })
      : noOrphans,
  ]);
  return Response.json({
    ...traces,
    ...transcripts,
    ...dataRetention,
    ...objectAccess,
    ...memberNotifications,
    ...flowRuns,
    ...deletedComments,
    ...trash,
    ...knowledgeOrphans,
  });
});
