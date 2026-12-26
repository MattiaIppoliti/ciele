import { createHash } from "node:crypto";
import { revalidateTag } from "next/cache";

import { getDb } from "@/lib/data";

/**
 * The one tag the cached Insights reads carry (ADR-0005 as amended). Keyed by
 * Organization and nothing narrower, so one expiry serves the whole roster,
 * whatever each Member's key is.
 */
export const insightsOrganizationTag = (organizationId: string) =>
  `insights:${organizationId}`;

export function expireOrganizationInsights(organizationId: string) {
  revalidateTag(insightsOrganizationTag(organizationId), { expire: 0 });
}

/**
 * The part of a cached Insights key that says whose view it is: the set of
 * Assistants the reader can see, in any order.
 *
 * The aggregates run as the Member and join `assistants`, which a Member
 * limited to some Assistants (or denied one) reads only in part. A key of
 * (Organization, filters) alone handed that Member's partial numbers to
 * everyone else for five minutes, and handed them the whole Organization's
 * when an unrestricted Member had read first. Members who see the same
 * Assistants compute the same numbers, so they still share one entry: an
 * Organization that limits nobody keeps its single cold scan.
 */
export function insightsViewerKey(visibleAssistantIds: readonly string[]): string {
  const ids = [...new Set(visibleAssistantIds)].sort();
  return createHash("sha256").update(JSON.stringify(ids)).digest("hex").slice(0, 32);
}

/**
 * {@link insightsViewerKey} for the signed-in Member. A page that has already
 * read its Assistants passes them; otherwise this is one light read on the
 * Member's own RLS session, which is what makes the answer theirs.
 */
export async function readInsightsViewerKey(
  organizationId: string,
  visibleAssistants?: PromiseLike<readonly { id: string }[]>,
): Promise<string> {
  const visible = await (visibleAssistants ??
    getDb().then((db) => db.listAssistantShellSummaries(organizationId)));
  return insightsViewerKey(visible.map((assistant) => assistant.id));
}
