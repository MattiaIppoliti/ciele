import { soleSourceAssistant } from "@ciele/ops";
import { createOrgPinnedDb, type Db } from "@agent-hub/db";
import { KNOWLEDGE_TAB_KINDS, KNOWLEDGE_TAB_SLUGS, soleSourceIds } from "@/lib/knowledge-hub";
import { getServiceRoleDb } from "@/lib/service-db";

/**
 * Every Assistant a Source answers for, read on the service role because the
 * Member's own session hides the links to Assistants they cannot see. Ids only,
 * and only for a Source the caller has already read on their own Db: the
 * callers ask that first (`soleSourceAssistant`). Where the service role is not
 * configured this reads nothing, which counts as "the Organization's".
 */
export async function sourceAssistantIds(sourceId: string): Promise<string[]> {
  const links = await getServiceRoleDb().listSourceAssistantLinks(sourceId);
  return links.map((link) => link.assistantId);
}

/**
 * The `assistantId` option of a check on one Source: the Assistant it answers
 * for alone, or null for a shared or Library Source, where the Organization
 * Role decides. Never the Assistant id a browser sent, which would let a Member
 * name the Assistant they edit for a Source that belongs to others too.
 */
export function onSource(sourceId: string): (db: Db) => Promise<string | null> {
  return (db) => soleSourceAssistant({ db, ports: { sourceAssistantIds } }, [sourceId]);
}

/** One Assistant's Sources in a single page; one past it counts as shared. */
const SOLE_SOURCE_LIMIT = 200;

/**
 * The Sources that answer for this Assistant alone, for the Knowledge page of a
 * Member whose Role covers this Assistant and not the Organization: the rest
 * are the ones `onSource` leaves to the Organization Role, so the page draws no
 * control for them. Only ids leave this read. A failure answers none, which
 * hides controls rather than showing ones the server refuses.
 */
export async function soleSourceIdsFor(organizationId: string, assistantId: string): Promise<string[]> {
  const page = await createOrgPinnedDb(getServiceRoleDb(), organizationId)
    .listOrgKnowledgeSources(organizationId, {
      kinds: KNOWLEDGE_TAB_SLUGS.flatMap((slug) => KNOWLEDGE_TAB_KINDS[slug]),
      assistantId,
      page: 1,
      pageSize: SOLE_SOURCE_LIMIT,
    })
    .catch(() => null);
  return soleSourceIds(assistantId, page?.items ?? []);
}
