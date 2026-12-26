import { SourceUsageCard } from "./source-usage-card";

import { RollInText } from "@/components/motion/roll-in-text";
import { ExternalLink } from "lucide-react";
import type { Source, SourceDocumentListItem } from "@agent-hub/core";
import { CopyIdButton } from "@/components/assistant/copy-id-button";
import { KnowledgeBreadcrumb } from "@/components/knowledge/knowledge-breadcrumb";
import { ExtractMemoriesButton } from "@/components/knowledge/extract-memories-button";
import { SourceDocumentsTable } from "@/components/knowledge/source-documents-table";
import { SourceHeaderMenu } from "@/components/knowledge/source-header-menu";
import type { SourceDocumentsSearchParams } from "@/lib/source-documents";
import { serverDates } from "@/lib/server-dates";

/**
 * Level 2 of the knowledge drill-down (#927): one Source's Documents.
 *
 * One component behind two routes, the Library's and the Assistant editor's,
 * because the drill-down used to be written twice as two dialogs that had
 * already drifted apart. The header is server-rendered; the table below it is
 * a client component, because selection is state and sorting and paging stay
 * in the URL either way.
 */
export async function SourceDocumentsView({
  source,
  usage = null,
  documents,
  memoryCounts,
  total,
  pageSize,
  params,
  basePath,
  backHref,
  backLabel,
  assistantId,
  canEdit,
  qualityAvailable = false,
}: {
  source: Source;
  usage?: import("@agent-hub/core").SourceUsageStats | null;
  documents: SourceDocumentListItem[];
  /** Live memories per Document path (#932); absent reads as none. */
  memoryCounts: Record<string, number>;
  total: number;
  pageSize: number;
  params: SourceDocumentsSearchParams;
  /** This route's path, without search params: every link is built from it. */
  basePath: string;
  backHref: string;
  backLabel: string;
  /** Set inside the Assistant editor: the menu offers unlink beside delete. */
  assistantId?: string;
  /** Editors get the backfill lever (#933) and the header menu; a Viewer reads. */
  canEdit: boolean;
  qualityAvailable?: boolean;
}) {
  const dates = await serverDates();
  return (
    <div className="touch-scroll-clearance @container flex h-full flex-col overflow-y-auto">
      <header className="shrink-0 px-6 pt-5 pb-4">
        <KnowledgeBreadcrumb
          crumbs={[
            { label: backLabel, href: backHref },
            { label: source.name },
          ]}
        />

        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="flex flex-wrap items-center gap-2">
              <span className="text-2xl font-semibold [overflow-wrap:anywhere]">
                <RollInText text={source.name} />
              </span>
              <CopyIdButton id={source.id} noun="source" />
            </h1>
            {/* No kind badge. "Entire website" beside a row whose URL is
                right there, on a page reached from the Websites tab, is the
                third time the same fact is stated. */}
            <p className="text-muted-foreground mt-1 flex flex-wrap items-center gap-2 text-sm">
              {/* No hydration guard: `formatDay` is fixed to UTC and en-GB. */}
              <span>Added <RollInText text={dates.day(source.createdAt)} /></span>
              {source.config.url && (
                <a
                  href={source.config.url}
                  target="_blank"
                  rel="noreferrer"
                  className="text-primary press-text inline-flex max-w-96 min-w-0 items-center gap-1 hover:underline"
                >
                  {/* The ellipsis goes on a text child: on the inline-flex link
                      itself it clips without drawing one. */}
                  <span className="min-w-0 truncate">{source.config.url}</span>
                  <ExternalLink aria-hidden="true" className="size-3 shrink-0" />
                </a>
              )}
            </p>
          </div>
          {canEdit && (
            <div className="flex shrink-0 items-center gap-2">
              <ExtractMemoriesButton sourceId={source.id} />
              <SourceHeaderMenu
                source={source}
                assistantId={assistantId}
                afterRemoveHref={backHref}
              />
            </div>
          )}
        </div>
      </header>
      <div className="px-6 pb-4"><SourceUsageCard usage={usage} /></div>

      <div className="min-h-0 flex-1 px-6 pb-6">
        <SourceDocumentsTable
          sourceId={source.id}
          documents={documents}
          memoryCounts={memoryCounts}
          total={total}
          pageSize={pageSize}
          params={params}
          basePath={basePath}
          canEdit={canEdit}
          qualityAvailable={qualityAvailable}
        />
      </div>
    </div>
  );
}
