import { assistantKnowledgeHref } from "@/lib/knowledge-mode";
import {
  getSourceDocumentOp,
  listDocumentChunksOp,
  listDocumentMemoriesOp,
} from "@ciele/ops";
import { DocumentView } from "@/components/knowledge/document-view";
import { requirePageMember, requireAssistantPageAccess } from "@/lib/authz";
import { runPageOperation } from "@/lib/operations";
import { can } from "@/lib/rbac";
import { parseDocumentTab } from "@/lib/document-view";
import {
  assistantDocumentsHref,
  parseSourceDocumentsParams,
  sourceDocumentsPageHref,
  sourceDocumentsQuery,
} from "@/lib/source-documents";

export const dynamic = "force-dynamic";

/**
 * The same Document inside the Assistant editor (#928), scoped by the
 * Assistant↔Source link exactly as level 2 is.
 */
export default async function AssistantDocumentPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; sourceId: string; documentId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id, sourceId, documentId } = await params;
  const search = await searchParams;
  const which = parseDocumentTab(search.tab);
  const openChunkId = typeof search.chunk === "string" ? search.chunk : undefined;
  // Where in the Documents table this row was opened from: the breadcrumb and
  // every tab link keep it, so "back" is the same page and sort (#928).
  const list = parseSourceDocumentsParams(search);
  const { session } = await requirePageMember();
  const { access, role, capabilities } = await requireAssistantPageAccess(id);

  // The two tabs' data, read here so each paints with the route rather than
  // after a client round trip. Memories include the forgotten ones: the
  // toolbar's filter is the client's to apply, and a Member toggling it
  // should not wait for a request.
  //
  // Chunks are keyed by the ids in the URL, so that read does not wait for
  // the Document; only the memories do, because they are keyed by its
  // path. Awaiting all three in a row made opening a Document three
  // sequential round trips where two of them had nothing to say to each
  // other.
  const [view, chunks] = await Promise.all([
    runPageOperation(getSourceDocumentOp, { sourceId, documentId, assistantId: id }),
    runPageOperation(listDocumentChunksOp, {
      sourceId,
      documentId,
      assistantId: id,
      page: 1,
    }),
  ]);
  const memories = await runPageOperation(listDocumentMemoriesOp, {
    sourceId,
    documentPath: view.document.path,
    assistantId: id,
    includeForgotten: true,
  });

  const sourcePath = assistantDocumentsHref(id, view.source.id);
  return (
    <DocumentView
      currentMemberId={session.userId}
      source={view.source}
      collection={view.collection}
      document={view.document}
      chunkCount={view.chunkCount}
      memoryCount={view.memoryCount}
      chunks={chunks.items}
      chunkPageSize={chunks.pageSize}
      memories={memories}
      extraction={view.extraction}
      queuedExtractions={view.queuedExtractions}
      openChunkId={openChunkId}
      assistantId={id}
      tab={which}
      basePath={`${sourcePath}/${view.document.id}`}
      backHref={sourceDocumentsPageHref(sourcePath, list, list.page)}
      rootHref={assistantKnowledgeHref(id, view.source.kind)}
      rootLabel="Knowledge"
      listQuery={sourceDocumentsQuery(list)}
      // Memories, review and exclusion change the Organization's knowledge, so
      // they need the Capability there too, not only on this Assistant.
      canEdit={can(access, "knowledge:edit") && can({ role, capabilities }, "knowledge:edit")}
    />
  );
}
