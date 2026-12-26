import { after } from "next/server";
import { runDueJobs } from "@agent-hub/agent";
import { reportError } from "@agent-hub/diagnostics";
import { getWidgetDb } from "@/lib/widget-db";

/**
 * Sends the notification emails that are due, once the response is out. The
 * database queued them with the rows, and `finalize-crawls` drains what this
 * misses, so a failure here only means a later email.
 */
export function wakeMemberMail(): void {
  after(async () => {
    try {
      await runDueJobs({ db: getWidgetDb() }, { kinds: ["deliver_member_mail"], limit: 10 });
    } catch (error) {
      reportError("notifications.member_mail", error);
    }
  });
}
