import { after } from "next/server";
import { runDueJobs } from "@agent-hub/agent";
import { reportError } from "@agent-hub/diagnostics";
import { getWidgetDb } from "@/lib/widget-db";

/**
 * Runs the Flows an event started, once the response is out. The database
 * queued them with the change itself, and `finalize-crawls` drains what this
 * misses, so a failure here only means a later run.
 */
export function wakeEventFlows(): void {
  after(async () => {
    try {
      await runDueJobs({ db: getWidgetDb() }, { kinds: ["run_event_flow"], limit: 5 });
    } catch (error) {
      reportError("flows.internal_event", error);
    }
  });
}
