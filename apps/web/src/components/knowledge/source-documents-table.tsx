"use client";
import { StatusBadge as StatusPill, statusFromTone } from "@/components/spaceui/status-badge";

import { useTransition } from "react";
import { IntentLink } from "@/components/ui/intent-link";
import { useRouter } from "next/navigation";
import { Copy, RotateCcw } from "lucide-react";
import { EyeOff, Maximize2 } from "lucide-react";
import type { SourceDocumentListItem } from "@agent-hub/core";
import { sourceDocumentStatus, sourceDocumentStatusLabel } from "@agent-hub/core";
import { Button, Hint } from "@agent-hub/ui";
import {
  Table,
  TableActions,
  TableBody,
  TableCard,
  TableCell,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { TableColumnHeader } from "@/components/ui/table-column-header";
import {
  useColumnWidths,
  type TableColumnLayout,
} from "@/components/ui/table-columns";
import { TableOpenCell } from "@/components/ui/table-open-cell";
import { TableRowMenu } from "@/components/ui/table-menu";
import {
  SelectAllHead,
  SelectRowCell,
  TableBulkBar,
  useRowSelection,
} from "@/components/ui/table-selection";
import { TableFilter } from "@/components/ui/table-filters";
import { TRUST_LABELS } from "@/lib/okf-provenance";
import { TablePagination } from "@/components/ui/table-pagination";
import { EmptyState } from "@/components/ui/empty-state";
import { setDocumentsExcludedAction } from "@/app/actions";
import { toast } from "@/lib/toast";
import { RollInText, RollRow } from "@/components/motion/roll-in-text";
import { RollingNumber } from "@/components/motion/rolling-number";
import { copyToClipboard } from "@/lib/clipboard";
import {
  relativeTimeLabel,
  sourceDocumentHref,
  sourceDocumentsPageHref,
  sourceDocumentsParamsHref,
  sourceDocumentTone,
  type SourceDocumentsSearchParams,
} from "@/lib/source-documents";

/**
 * Level 2 of the knowledge drill-down (#927): one Source's Documents, in the
 * console's table card, with the same header band, row rhythm and footer the
 * Library's own table has.
 *
 * Sorting and paging stay in the URL, so the reader can share the address and
 * the back button works. Selection is the one thing that is client state, and
 * it is what the checkbox column was drawn for and left disabled by: ticking
 * rows here excludes them from retrieval in one call, the bulk twin of the
 * switch on a single Document's page.
 */
export function SourceDocumentsTable({
  sourceId,
  documents,
  memoryCounts,
  total,
  pageSize,
  params,
  basePath,
  canEdit,
  qualityAvailable = false,
}: {
  sourceId: string;
  documents: SourceDocumentListItem[];
  /** Live memories per Document path (#932); absent reads as none. */
  memoryCounts: Record<string, number>;
  total: number;
  pageSize: number;
  params: SourceDocumentsSearchParams;
  /** This route's path, without search params: every link is built from it. */
  basePath: string;
  /** Editors get the checkbox column; a Viewer reads. */
  canEdit: boolean;
  qualityAvailable?: boolean;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const selection = useRowSelection(documents.map((d) => d.id));
  const now = new Date();
  /** The sort and the filter live in the URL, so a header click navigates. */
  const direction = params.ascending ? "asc" : "desc";
  const go = (patch: Partial<SourceDocumentsSearchParams>) =>
    router.push(sourceDocumentsParamsHref(basePath, params, patch));

  const layout: TableColumnLayout[] = [
    ...(canEdit
      ? [{ key: "select", width: 44, fixed: true } as TableColumnLayout]
      : []),
    { key: "document", width: 520 },
    { key: "site", width: 240 },
    { key: "memories", width: 120 },
    { key: "status", width: 140 },
    { key: "trust", width: 160 },
    { key: "updated", width: 180 },
    { key: "actions", width: 140, fixed: true },
  ];
  const columns = useColumnWidths("source-documents", layout);

  /** One row, from the context menu. The bulk bar's call with a single id. */
  function setRowExcluded(documentId: string, excluded: boolean) {
    startTransition(async () => {
      try {
        await setDocumentsExcludedAction(sourceId, [documentId], excluded);
        toast.success(
          excluded
            ? "Excluded from retrieval."
            : "Restored. It is being indexed again."
        );
      } catch (error) {
        toast.error(
          error instanceof Error ? error.message : "Could not save that"
        );
      }
    });
  }

  function setExcluded(excluded: boolean) {
    const ids = selection.ids;
    startTransition(async () => {
      try {
        const { changed } = await setDocumentsExcludedAction(
          sourceId,
          ids,
          excluded
        );
        selection.clear();
        toast.success(
          excluded
            ? `${changed} ${changed === 1 ? "Document" : "Documents"} excluded from retrieval.`
            : `${changed} ${changed === 1 ? "Document is" : "Documents are"} being indexed again.`
        );
      } catch (error) {
        toast.error(
          error instanceof Error ? error.message : "Could not save that"
        );
      }
    });
  }

  return (
    <TableCard title="Documents" results={{ total, noun: "document" }}
      filters={<><TableFilter label="Status" value={params.status} anyLabel="All statuses"
        options={[{ value: "ready", label: "Ready" }, { value: "pending", label: "Pending" }, { value: "excluded", label: "Excluded" }]}
        onChange={(value) => go({ status: value as SourceDocumentsSearchParams["status"], page: 1 })} />
        {qualityAvailable ? <TableFilter label="Trust" value={params.trustTier ?? ""} anyLabel="All tiers" options={[{ value: "unverified", label: "Unverified" }, { value: "machine-confirmed", label: "Machine-confirmed" }, { value: "human-reviewed", label: "Human-reviewed" }]} onChange={value => go({ trustTier: value === "unverified" || value === "machine-confirmed" || value === "human-reviewed" ? value : undefined, page: 1 })} /> : <span className="text-muted-foreground text-xs">Trust filtering is unavailable until the database is updated.</span>}</>}
      className={isPending ? "opacity-60" : undefined}
      footer={
        <TablePagination
          page={params.page}
          pageSize={pageSize}
          total={total}
          noun="Document"
          onPageChange={(page) =>
            router.push(sourceDocumentsPageHref(basePath, params, page))
          }
        />
      }
    >
      <TableBulkBar
        selection={selection}
        count={selection.count}
        noun="Document"
        onClear={selection.clear}
      >
        <Button
          variant="outline"
          size="sm"
          disabled={isPending}
          onClick={() => setExcluded(true)}
        >
          <EyeOff className="mr-1.5 size-4" /> Exclude from retrieval
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={isPending}
          onClick={() => setExcluded(false)}
        >
          <RotateCcw className="mr-1.5 size-4" /> Restore
        </Button>
      </TableBulkBar>

      <Table fixed empty={documents.length === 0}>
        {columns.colGroup}
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            {canEdit && (
              <SelectAllHead
                selection={selection}
                state={selection.allState}
                onToggle={selection.toggleAll}
                disabled={documents.length === 0}
              />
            )}
            <TableColumnHeader
              label="Document"
              resize={columns.handleFor("document")}
              sort={{
                direction: params.sort === "title" ? direction : null,
                restore: {
                  key: "title",
                  value: { key: params.sort, ascending: params.ascending },
                  onChange: (sort) => go({ sort: sort?.key === "title" ? "title" : "", ascending: sort?.ascending ?? false }),
                },
                ascLabel: "A to Z",
                descLabel: "Z to A",
                onSort: (next) =>
                  go({ sort: "title", ascending: next === "asc" }),
                onClear: () => go({ sort: "" }),
              }}
            />
            <TableColumnHeader label="Site" resize={columns.handleFor("site")} />
            <TableColumnHeader
              label="Memories"
              resize={columns.handleFor("memories")}
            />
            <TableColumnHeader
              label="Status"
              resize={columns.handleFor("status")}
              filter={{
                kind: "options",
                value: params.status,
                anyLabel: "Any status",
                options: [
                  { value: "ready", label: "Ready" },
                  { value: "pending", label: "Pending" },
                  { value: "excluded", label: "Excluded" },
                ],
                onChange: (value) =>
                  go({ status: value as SourceDocumentsSearchParams["status"] }),
              }}
            />
            <TableColumnHeader label="Trust" resize={columns.handleFor("trust")} />
            <TableColumnHeader
              label="Updated"
              resize={columns.handleFor("updated")}
              sort={{
                direction: params.sort === "" ? direction : null,
                restore: {
                  key: "",
                  value: { key: params.sort, ascending: params.ascending },
                  onChange: (sort) => go({ sort: sort?.key === "title" ? "title" : "", ascending: sort?.ascending ?? false }),
                },
                ascLabel: "Oldest first",
                descLabel: "Newest first",
                onSort: (next) =>
                  go({ sort: "", ascending: next === "asc" }),
              }}
            />
            <TableColumnHeader label="Actions" align="right" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {documents.length === 0 && (
            <TableRow>
              <TableCell
                colSpan={layout.length}
                className="hover:bg-transparent"
              >
                {/* The crawl activity card counts pages while this counts
                    Documents, and the two can be on screen together: one says
                    what is arriving, the other what is stored. */}
                <EmptyState
                  size="sm"
                  title="No Documents yet"

                />
              </TableCell>
            </TableRow>
          )}
          {documents.map((document, index) => {
            const status = sourceDocumentStatus(document);
            return (
              <RollRow key={document.id} index={index}>
              <TableRowMenu
                title={document.title}
                onOpen={
                  canEdit ? () => selection.selectForMenu(document.id) : undefined
                }
                actions={[
                  {
                    label: "Open",
                    icon: Maximize2,
                    href: sourceDocumentHref(basePath, document.id, params),
                  },
                  {
                    label: "Copy ID",
                    icon: Copy,
                    onSelect: () =>
                      copyToClipboard(
                        document.id,
                        "ID copied.",
                        "Could not copy the ID. Check the browser allows clipboard access."
                      ),
                  },
                  canEdit &&
                    (document.excluded
                      ? {
                          label: "Restore to retrieval",
                          icon: RotateCcw,
                          onSelect: () => setRowExcluded(document.id, false),
                        }
                      : {
                          label: "Exclude from retrieval",
                          icon: EyeOff,
                          onSelect: () => setRowExcluded(document.id, true),
                        }),
                ]}
              >
              <TableRow
                data-state={
                  selection.isSelected(document.id) ? "selected" : undefined
                }
              >
                {canEdit && (
                  <SelectRowCell
                    checked={selection.isSelected(document.id)}
                    onToggle={() => selection.toggle(document.id)}
                    label={document.title}
                  />
                )}
                <TableCell>
                  <TableOpenCell
                    href={sourceDocumentHref(basePath, document.id, params)}
                    label={document.title}
                  >
                    <IntentLink
                      href={sourceDocumentHref(basePath, document.id, params)}
                      className="press-text block truncate font-medium hover:underline"
                    >
                      <RollInText text={document.title} />
                    </IntentLink>
                  </TableOpenCell>
                </TableCell>
                <TableCell>
                    {document.resourceUrl ? (
                      <a
                        href={document.resourceUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-muted-foreground hover:text-foreground block truncate text-xs"
                      >
                        <RollInText text={document.resourceUrl} />
                      </a>
                    ) : (
                      <span className="text-muted-foreground block truncate text-xs">
                        <RollInText text={document.path} />
                      </span>
                    )}
                </TableCell>
                <TableCell className="text-muted-foreground tabular-nums">
                  <RollingNumber value={memoryCounts[document.path] ?? 0} />
                </TableCell>
                <TableCell>
                  <StatusPill
                    status={statusFromTone(sourceDocumentTone(status))}
                    animated={status === "pending"}
                    primaryText={<RollInText text={sourceDocumentStatusLabel(status)} />}
                  />
                </TableCell>
                <TableCell><RollInText text={document.trustTier ? TRUST_LABELS[document.trustTier] : "Unavailable"} /></TableCell>
                <TableCell
                  className="text-muted-foreground"
                  title={new Date(document.createdAt).toISOString()}
                  suppressHydrationWarning
                >
                  {/* Plain on purpose: server and client can word this
                      differently, and RollInText would copy it into an
                      aria-label the suppression above does not cover. */}
                  {relativeTimeLabel(document.createdAt, now)}
                </TableCell>
                <TableCell>
                  <TableActions>
                    <Hint label="Open document">
                      <Button variant="ghost" size="icon-sm" nativeButton={false}
                        render={<IntentLink href={sourceDocumentHref(basePath, document.id, params)} />}
                        aria-label={`Open ${document.title}`}>
                        <Maximize2 className="size-4" />
                      </Button>
                    </Hint>
                    <Hint label="Copy ID">
                      <Button variant="ghost" size="icon-sm" aria-label={`Copy ID for ${document.title}`}
                        onClick={() => void copyToClipboard(document.id, "ID copied.", "Could not copy the ID. Check the browser allows clipboard access.")}>
                        <Copy className="size-4" />
                      </Button>
                    </Hint>
                    {canEdit && <Hint label={document.excluded ? "Restore to retrieval" : "Exclude from retrieval"}>
                      <Button variant="ghost" size="icon-sm" disabled={isPending}
                        aria-label={`${document.excluded ? "Restore" : "Exclude"} ${document.title}`}
                        onClick={() => setRowExcluded(document.id, !document.excluded)}>
                        {document.excluded ? <RotateCcw className="size-4" /> : <EyeOff className="size-4" />}
                      </Button>
                    </Hint>}
                  </TableActions>
                </TableCell>
              </TableRow>
              </TableRowMenu>
              </RollRow>
            );
          })}
        </TableBody>
      </Table>
    </TableCard>
  );
}
