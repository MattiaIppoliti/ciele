
import { RollInText } from "@/components/motion/roll-in-text";
import type { ApplicationImport } from "@agent-hub/core";
import type { ApplicationImportDocumentRow } from "@ciele/ops";
import { CopyIdButton } from "@/components/assistant/copy-id-button";
import { ApplicationImportDocumentsTable } from "@/components/knowledge/application-import-documents-table";
import { KnowledgeBreadcrumb } from "@/components/knowledge/knowledge-breadcrumb";
import { serverDates } from "@/lib/server-dates";

/**
 * Level 2 for an Application Import, the twin of `SourceDocumentsView`: one
 * component behind the Library's route and the Assistant editor's.
 */
export async function ApplicationImportDocumentsView({
  applicationImport,
  rows,
  total,
  page,
  pageSize,
  fileTypes,
  mimeType,
  basePath,
  sourcePrefix,
  backHref,
  backLabel,
}: {
  applicationImport: ApplicationImport;
  rows: ApplicationImportDocumentRow[];
  total: number;
  page: number;
  pageSize: number;
  fileTypes: string[];
  mimeType: string;
  basePath: string;
  sourcePrefix: string;
  backHref: string;
  backLabel: string;
}) {
  const dates = await serverDates();
  return (
    <div className="touch-scroll-clearance @container flex h-full flex-col overflow-y-auto">
      <header className="shrink-0 px-6 pt-5 pb-4">
        <KnowledgeBreadcrumb
          crumbs={[
            { label: backLabel, href: backHref },
            { label: applicationImport.name },
          ]}
        />
        <h1 className="flex flex-wrap items-center gap-2">
          <span className="text-2xl font-semibold break-all">
            <RollInText text={applicationImport.name} />
          </span>
          <CopyIdButton id={applicationImport.id} noun="import" />
        </h1>
        <p
          className="text-muted-foreground mt-1 text-sm"
          suppressHydrationWarning
        >
          Added <RollInText text={dates.day(applicationImport.createdAt)} />
          {applicationImport.lastSyncedAt
            ? ` · Last synchronized ${dates.day(applicationImport.lastSyncedAt)}`
            : " · Not synchronized yet"}
        </p>
      </header>

      <div className="min-h-0 flex-1 px-6 pb-6">
        <ApplicationImportDocumentsTable
          rows={rows}
          total={total}
          page={page}
          pageSize={pageSize}
          fileTypes={fileTypes}
          mimeType={mimeType}
          basePath={basePath}
          sourcePrefix={sourcePrefix}
        />
      </div>
    </div>
  );
}
