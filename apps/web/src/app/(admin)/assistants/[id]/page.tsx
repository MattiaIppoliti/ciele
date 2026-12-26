import { redactFlowsSecrets } from "@agent-hub/core";
import { notFound, redirect } from "next/navigation";
import { AssistantOverview } from "@/components/assistant/assistant-overview";
import { legacyAssistantSectionHref } from "@/components/shell/nav";
import { requirePageMember } from "@/lib/authz";
import { recentSources } from "@/lib/assistant-overview";
import { getUsageDashboardCached } from "@/lib/insights/dashboard";
import { INSIGHTS_CAPABILITY } from "@/lib/insights/access";
import { lastDaysRange } from "@/lib/insights/range";
import { can } from "@/lib/rbac";
import { getAssistantCached } from "./get-assistant";

export const dynamic = "force-dynamic";

/** Assistant overview and compatibility adapter for the former ?page= URLs. */
export default async function AssistantPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ page?: string; flowId?: string; c?: string }>;
}) {
  const { id } = await params;
  const legacyHref = legacyAssistantSectionHref(id, await searchParams);
  if (legacyHref) redirect(legacyHref);

  const { db, organizationId, reads, session, role, capabilities } = await requirePageMember();
  const assistant = await getAssistantCached(id);
  if (!assistant) notFound();

  // The last seven UTC days, today included: the Activity and Quality cards'
  // window, read through the same cached reader as the Insights dashboards.
  const now = new Date();
  const week = {
    ...lastDaysRange(7, now),
    surface: "assistants" as const,
    assistantId: id,
  };

  const [flows, collections, publications, inbox, activity] = await Promise.all([
    db.listFlows(id).then(redactFlowsSecrets),
    db.listCollections(id),
    db.listPublications(id),
    db.getInboxPage(organizationId, { assistantId: id, limit: 5 }),
    // Insights numbers, so the Insights Capability decides whether they are read
    // at all: a prop reaches the browser even when no card renders it.
    // The shell already reads these summaries, so the key costs no extra read.
    can({ role, capabilities }, INSIGHTS_CAPABILITY)
      ? getUsageDashboardCached(
          { organizationId, userId: session.userId, role },
          week,
          reads.assistantShellSummaries(),
        )
      : null,
  ]);
  // One read per Collection, both the list and the count derive from it.
  const perCollection = await Promise.all(collections.map((collection) => db.listSources(collection.id)));
  const sources = recentSources(perCollection, 5);
  const sourceCount = new Set(perCollection.flat().map((s) => s.id)).size;

  return (
    <AssistantOverview
      assistant={assistant}
      flows={flows}
      collections={collections}
      publications={publications}
      recentSources={sources}
      sourceCount={sourceCount}
      conversations={inbox.conversations}
      activity={activity?.dashboard ?? null}
      previousActivity={activity?.previous ?? null}
      activityWindow={week}
      now={now.toISOString()}
    />
  );
}
