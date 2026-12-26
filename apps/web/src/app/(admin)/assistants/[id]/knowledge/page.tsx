import { notFound } from "next/navigation";
import { KnowledgeClient } from "@/components/assistant/knowledge-client";
import { SnippetVariables } from "@/components/developer-panel/snippet-variables";
import { SharedKnowledgePanel } from "@/components/assistant/shared-knowledge-panel";
import { SectionHeading } from "@/components/ui/section-heading";
import { requirePageMember, requireAssistantPageAccess } from "@/lib/authz";
import { can } from "@/lib/rbac";
import { applicationOAuthAvailability } from "@/lib/application-oauth";
import { redactApplicationConnection } from "@/lib/application-connections";
import {
  KNOWLEDGE_TAB_KINDS,
  KNOWLEDGE_TAB_SLUGS,
  assistantScopedKnowledge,
  sharedAssistantNames,
} from "@/lib/knowledge-hub";
import { parseKnowledgeMode } from "@/lib/knowledge-mode";
import { soleSourceIdsFor } from "@/lib/source-links";
import { websiteCrawlerCapabilities } from "@agent-hub/agent";
import { getAssistantCached } from "../get-assistant";

/**
 * Bounded so one heavily shared Organization cannot flood the page. The same
 * read feeds the read-only "Shared knowledge" list (capped for display) and
 * the per-Source linked-assistant map the delete buttons need, so the limit
 * has to cover this Assistant's whole link set rather than one screenful.
 */
const LINKED_SOURCE_LIMIT = 200;
const SHARED_KNOWLEDGE_LIMIT = 50;

export default async function KnowledgePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ c?: string; mode?: string }>;
}) {
  const { id } = await params;
  const { c, mode } = await searchParams;
  const { db, organizationId, session } = await requirePageMember();
  const { access, role, capabilities } = await requireAssistantPageAccess(id);
  // A Source other Assistants answer from needs the Capability in the
  // Organization (`soleSourceAssistant`), so the rows ask for both.
  const organization = { role, capabilities };
  const organizationEdit = can(organization, "knowledge:edit");
  const organizationDelete = can(organization, "knowledge:delete");
  const raisedHere =
    (can(access, "knowledge:edit") && !organizationEdit) ||
    (can(access, "knowledge:delete") && !organizationDelete);
  const assistant = await getAssistantCached(id);
  if (!assistant) notFound();

  // "This assistant's collections" is derived membership (PRD #726 contract):
  // the Collections holding Sources linked to it. A fresh assistant has none,
  // so the org Knowledge Library is the add-flow target, the first add links
  // this assistant, and the Library starts appearing in the derived list.
  // (Viewers without insert rights keep the empty state via the catch.)
  const [collections, applicationConnections, applicationImports, assistants] =
    await Promise.all([
      db.listCollections(id),
      db.listApplicationConnections(organizationId),
      db.listApplicationImports(organizationId),
      db.listAssistants(organizationId),
    ]);
  const fallback =
    collections.length === 0
      ? await db
          .getOrCreateOrgLibraryCollection(organizationId)
          .catch(() => null)
      : null;
  const selectable = fallback ? [fallback] : collections;

  const selected =
    selectable.find((collection) => collection.id === c) ??
    selectable[0] ??
    null;
  // Scope by the LINK set, not the Collection (#733/#741): Collections are
  // org-owned, so the selected one can hold Sources this assistant never
  // answers from, showing (or letting an editor delete) those here would put
  // another assistant's knowledge in this editor.
  const [linkedSourceIds, collectionSources, collectionConcepts] = selected
    ? await Promise.all([
        db.listAssistantSourceIds(id),
        db.listSources(selected.id),
        db.listConcepts(selected.id),
      ])
    : [[], [], []];
  const { sources, concepts } = assistantScopedKnowledge({
    linkedSourceIds,
    sources: collectionSources,
    concepts: collectionConcepts,
  });
  // Retrieval follows the assistant-source links (PRD #726), so the page
  // shows every linked Source. The tabs above manage the ones in the selected
  // Collection; everything else linked to this assistant is listed read-only
  // below, so nothing it answers from is invisible here.
  //
  // None of these reads depends on another or on the selected
  // Collection, so they share one round trip instead of four in a row.
  const [linkedPage, nullEmbeddingIds, orgApify, operationalStates, soleSourceIds] =
    await Promise.all([
      db
        .listOrgKnowledgeSources(organizationId, {
          kinds: KNOWLEDGE_TAB_SLUGS.flatMap(
            (slug) => KNOWLEDGE_TAB_KINDS[slug]
          ),
          assistantId: id,
          page: 1,
          pageSize: LINKED_SOURCE_LIMIT,
        })
        .catch(() => null),
      db.listNullEmbeddingConceptIds(id).catch(() => []),
      // The org's own Apify token (Settings → Crawling) makes Apify selectable
      // even when the platform has none. Fails closed to "no token" on a read
      // error, the same answer the environment gives.
      db.getCrawlerConnection(organizationId, "apify").catch(() => null),
      db.listApplicationOperationalState(organizationId),
      raisedHere ? soleSourceIdsFor(organizationId, id) : [],
    ]);
  const linkedItems = linkedPage?.items ?? [];
  const linkedElsewhere = linkedItems
    .filter((item) => item.collectionId !== selected?.id)
    .slice(0, SHARED_KNOWLEDGE_LIMIT);
  const nullEmbeddingCount = nullEmbeddingIds.length;
  const crawlerCapabilities = websiteCrawlerCapabilities();
  const applicationOperationalState = operationalStates.map(
    (state) => [state.importId, state] as const
  );

  return (
    <div className="mx-auto max-w-4xl px-5 py-6 @xl:px-8 @xl:py-10">
      <SectionHeading
        title="Knowledge"
        description="Sources are shared with the Library."
      />
      {/* The selected Collection lives in a query parameter, so the Developer
          Panel cannot read it from the route the way it reads the Assistant. */}
      <SnippetVariables values={{ collectionId: selected?.id }} />
      <KnowledgeClient
        assistantId={id}
        selected={selected}
        sources={sources}
        concepts={concepts}
        sharedWith={sharedAssistantNames(id, linkedItems)}
        crawl4aiAvailable={crawlerCapabilities.crawl4aiConfigured}
        apifyAvailable={crawlerCapabilities.apifyConfigured || Boolean(orgApify)}
        apifyOrgConnected={Boolean(orgApify)}
        nullEmbeddingCount={nullEmbeddingCount}
        applicationConnections={applicationConnections.map(redactApplicationConnection)}
        applicationImports={applicationImports}
        applicationOperationalState={Object.fromEntries(applicationOperationalState)}
        assistants={assistants.map((item) => ({
          id: item.id,
          title: item.title,
        }))}
        currentMemberId={session.userId}
        canEdit={can(access, "knowledge:edit")}
        canDelete={can(access, "knowledge:delete")}
        organizationEdit={organizationEdit}
        organizationDelete={organizationDelete}
        soleSourceIds={soleSourceIds}
        canEditApplications={can(access, "applications:edit")}
        canManageApplicationConnections={can(access, "applications:connect")}
        applicationOAuthAvailability={applicationOAuthAvailability()}
        initialMode={parseKnowledgeMode(mode)}
      />
      <SharedKnowledgePanel items={linkedElsewhere} />
    </div>
  );
}
