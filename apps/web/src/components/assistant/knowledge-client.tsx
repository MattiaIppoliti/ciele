"use client";

import { FaqDuplicateCheck } from "@/components/knowledge/faq-duplicate-check";
import { FaqImportSkipped, FaqImportWarnings } from "@/components/knowledge/faq-import-warnings";
import { FaqHistory } from "@/components/knowledge/faq-history";
import { TableEditableCell } from "@/components/ui/table-editable-cell";
import { SourceIcon } from "@/components/knowledge/source-icon";
import { SourceStatusBadge } from "@/components/knowledge/source-status-badge";

import { StatusBadge as StatusPill } from "@/components/spaceui/status-badge";

import { createContext, useContext, useEffect, useId, useRef, useState, useTransition, type Dispatch, type SetStateAction } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type {
  ApplicationImport,
  ApplicationSyncRun,
  Concept,
  KnowledgeCollection,
  RecrawlSchedule,
  Source,
  WebsiteCrawlerProvider,
} from "@agent-hub/core";
import { actionErrorMessage } from "@/lib/action-error";
import type { KnowledgeMode } from "@/lib/knowledge-mode";
import {
  ApplicationKnowledgePanel,
} from "@/components/knowledge/application-knowledge-panel";
import type { PublicApplicationConnection } from "@/lib/application-connections";
import type { ApplicationOAuthAvailability } from "@/lib/application-oauth";
import {
  DEFAULT_PAGE_BUDGET,
  isUnlimitedPages,
  NO_PAGE_LIMIT,
  nextCrawlDue,
} from "@agent-hub/core";

import { conceptProvenanceView } from "@/lib/okf-provenance";
import { assistantDocumentsHref } from "@/lib/source-documents";
import { CloudUpload, Copy, ExternalLink, Plus, RefreshCw, Trash2, Unlink } from "lucide-react";
import { ChevronDown, FileUp, Info, Maximize2, Pencil } from "lucide-react";
import { AnimatedIcon } from "@/components/ui/animated-icon";
import {
  useConfirmDelete,
  type ConfirmDeleteRequest,
} from "@/components/ui/confirm-delete-modal";
import {
  RESTORABLE,
  bulkRemovalChoice,
  mayWriteSource,
  SOURCE_STATUS_OPTIONS,
  sourceRemovalChoice,
  tabSources,
} from "@/lib/knowledge-hub";
import { ingestionStarted } from "@/lib/ingestion-bus";
import { countLabel } from "@/lib/pagination";
import { toast } from "@/lib/toast";
import { toastTrashed } from "@/lib/trash";
import { copyToClipboard } from "@/lib/clipboard";
import {
  addWebsiteSourceAction,
  createFaqAction,
  reembedKnowledgeAction,
  deleteConceptAction,
  deleteOrgSourceAction,
  unlinkSourceAction,
  unlinkSourcesAction,
  deleteConceptsAction,
  deleteOrgSourcesAction,
  importFaqsAction,
  pollWebsiteCrawlAction,
  recrawlSourceAction,
  reprocessSourceAction,
  retrySourceIngestAction,
  setRecrawlScheduleAction,
  updateOrgFaqAction,
  updateWebsiteSourceAction,
  renameSourceAction,
  uploadFileSourceAction,
  type WebsiteFormInput,
} from "@/app/actions";
import { FAQ_CSV_MAX_BYTES, faqImportOutcome, serializeFaqCsv } from "@/lib/faq-csv";
import { websiteNotStartedMessage, websiteUrlProblem } from "@/lib/website-url";
import { validateKnowledgeFile } from "@/lib/storage/assets";
import { FileUpload, type FileUploadItem } from "@/components/ui/file-upload";
import { Switch } from "@/components/ui/motion-switch";
import { DialogBody, DialogSection, Badge } from "@agent-hub/ui";
import { Button } from "@agent-hub/ui";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@agent-hub/ui";
import { Input } from "@agent-hub/ui";
import { Label } from "@agent-hub/ui";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  Table,
  TableActions,
  TableBody,
  TableCard,
  TableCell,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { TableFilter, TableSearch } from "@/components/ui/table-filters";
import { TablePagination } from "@/components/ui/table-pagination";
import {
  TableColumnHeader,
  useClientPage,
  useClientSort,
} from "@/components/ui/table-column-header";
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
  type RowSelection,
} from "@/components/ui/table-selection";
import { EmptyState } from "@/components/ui/empty-state";
import { formatCount } from "@/lib/format";
import { RollInText } from "@/components/motion/roll-in-text";
import { RollingNumber } from "@/components/motion/rolling-number";
import { SlidingPanel, useSlidingDirection } from "@/components/motion/sliding-panel";
import { Tabs, TabsList, TabsTrigger } from "@/components/motion/tabs";
import { canAutoFocus } from "@/lib/auto-focus";
import { downloadFile } from "@/lib/download";
import { MARKDOWN_TOOLBAR_FULL, MarkdownEditor } from "@/components/ui/markdown-editor";
import { useUnsavedChanges } from "@/components/ui/use-unsaved-changes";
import type { Dates } from "@/lib/date-format";
import { useDates } from "@/components/date-format-provider";
import { Checkbox } from "@/components/ui/checkbox";

const MODES: Array<{ id: KnowledgeMode; label: string }> = [
  { id: "websites", label: "Websites" },
  { id: "documents", label: "Documents" },
  { id: "applications", label: "Applications" },
  { id: "faqs", label: "FAQs" },
  { id: "concepts", label: "Concepts" },
];

/** "12/100": the count rolls as it changes, the limit stays put. */
/**
 * What the Member may do to this Assistant's knowledge (ADR-0028), from their
 * Capabilities on this Assistant: `canEdit` is `knowledge:edit` (add, rename,
 * re-crawl, re-process, edit a FAQ), `canDelete` is `knowledge:delete` (delete
 * or remove from this Assistant). One Source can allow less: a Source other
 * Assistants answer from needs the Capability in the Organization, which is
 * what `mayEdit` and `mayDelete` ask per row. A control whose operation the
 * server would refuse is not drawn. The default is nothing, so a tab rendered
 * outside the provider reads as read-only.
 */
interface KnowledgeAccess {
  canEdit: boolean;
  canDelete: boolean;
  mayEdit: (sourceId: string | null | undefined) => boolean;
  mayDelete: (sourceId: string | null | undefined) => boolean;
}
const KnowledgeAccessContext = createContext<KnowledgeAccess>({
  canEdit: false,
  canDelete: false,
  mayEdit: () => false,
  mayDelete: () => false,
});
const useKnowledgeAccess = () => useContext(KnowledgeAccessContext);

function CharCount({ count, max }: { count: number; max: number }) {
  return (
    <span className="tabular-nums">
      <RollingNumber value={count} />/{formatCount(max)}
    </span>
  );
}

/** `n Documents`, pluralised, the count rolling. */
function DocumentCount({ count }: { count: number }) {
  return (
    <>
      <RollingNumber value={count} /> {count === 1 ? "Document" : "Documents"}
    </>
  );
}

/** The next scheduled crawl; the last crawl has its own table column. */
function nextCrawlHint(source: Source, dates: Dates): string | null {
  const due = nextCrawlDue(source.recrawlSchedule, source.lastCrawledAt);
  return due ? `Next: ${dates.day(due)}` : null;
}

function Collapsible({ title, children }: { title: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  return (
    <div className="bg-muted/50 rounded-xl">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen(!open)}
        className="text-primary flex w-full items-center gap-2 px-4 py-3 text-sm font-semibold"
      >
        <ChevronDown className={`size-4 transition-transform ${open ? "" : "-rotate-90"}`} />
        {title}
      </button>
      {open && (
        <div id={panelId} className="space-y-3 px-4 pb-4">
          {children}
        </div>
      )}
    </div>
  );
}

/* ------------------------------ Websites tab ------------------------------ */

/**
 * A new Source asks for no page limit when the Organization has its own Apify
 * account, because that crawl bills the Organization and runs to the end of
 * the site; everywhere else it keeps the historic 20.
 */
function websiteFormDefaults(
  source?: Source,
  apifyOrgConnected = false
): WebsiteFormInput {
  return {
    name: source?.name ?? "",
    url: source?.config.url ?? "",
    crawlerProvider: source?.config.crawlerProvider ?? "auto",
    maxPages:
      source?.config.maxPages ??
      (source || !apifyOrgConnected ? DEFAULT_PAGE_BUDGET : NO_PAGE_LIMIT),
    includeGlobs: (source?.config.includeGlobs ?? []).join("\n"),
    excludeGlobs: (source?.config.excludeGlobs ?? []).join("\n"),
    fetchFiles: source?.config.fetchFiles ?? false,
    throttle: source?.config.throttle ?? false,
    pageTimeoutSecs: source?.config.pageTimeoutSecs,
    waitSecs: source?.config.waitSecs,
    loginProtected: source?.config.loginProtected ?? false,
  };
}

/** The "Add website" form as it stands, open or not. */
interface WebsiteAddDraft {
  open: boolean;
  form: WebsiteFormInput;
  confirmed: boolean;
}

function WebsiteConfigFields({
  readOnlyUrl = false,
  form,
  setForm,
  crawl4aiAvailable,
  apifyAvailable,
}: {
  readOnlyUrl?: boolean;
  form: WebsiteFormInput;
  setForm: (f: WebsiteFormInput) => void;
  crawl4aiAvailable: boolean;
  apifyAvailable: boolean;
}) {
  const id = useId();
  return (
    <>
      <div className="space-y-2">
        <Label htmlFor={`${id}-name`}>
          Name of Knowledge source <span className="text-destructive">*</span>
        </Label>

        <Input
          id={`${id}-name`}
          name="name"
          autoComplete="off"
          value={form.name}
          onChange={(e) => setForm({ ...form, name: e.target.value.slice(0, 100) })}
          placeholder="Enter name of website"
          required
        />
        <p className="text-muted-foreground text-right text-xs">
          <CharCount count={form.name.length} max={100} />
        </p>
      </div>

      <div className="space-y-2">
        <Label htmlFor={`${id}-url`}>
          Knowledge Base URL <span className="text-destructive">*</span>
        </Label>

        <Input
          id={`${id}-url`}
          name="url"
          readOnly={readOnlyUrl}
          type="url"
          autoComplete="url"
          spellCheck={false}
          value={form.url}
          onChange={(e) => setForm({ ...form, url: e.target.value.slice(0, 300) })}
          placeholder="https://example.com"
          required
        />
        <p className="text-muted-foreground text-right text-xs">
          <CharCount count={form.url.length} max={300} />
        </p>
      </div>

      <div className="space-y-2">
        <Label>Web crawler</Label>
        <p className="text-muted-foreground text-xs">
          Automatic picks the right crawler for each site. Choose one to force it for the next crawl.
        </p>
        <Select
          value={form.crawlerProvider ?? "auto"}
          onValueChange={(value) =>
            setForm({
              ...form,
              crawlerProvider: value as WebsiteCrawlerProvider,
            })
          }
        >
          <SelectTrigger className="w-full" aria-label="Web crawler">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="auto">Automatic</SelectItem>
            <SelectItem value="local">Local</SelectItem>
            <SelectItem value="crawl4ai" disabled={!crawl4aiAvailable}>
              Crawl4AI{crawl4aiAvailable ? "" : " (not configured)"}
            </SelectItem>
            <SelectItem value="apify" disabled={!apifyAvailable}>
              Apify{apifyAvailable ? "" : " (not configured)"}
            </SelectItem>
          </SelectContent>
        </Select>
        <p className="text-muted-foreground text-xs">
          Configured crawlers: Local
          {crawl4aiAvailable ? ", Crawl4AI" : ""}
          {apifyAvailable ? ", Apify" : ""}.
        </p>
      </div>

      <div className="flex items-center justify-between rounded-lg border bg-muted/30 px-4 py-3">
        <span className="text-sm font-semibold">Fetch files during updates</span>
        <Switch
          checked={form.fetchFiles ?? false}
          onCheckedChange={(checked) => setForm({ ...form, fetchFiles: checked })}
          aria-label="Fetch files during updates"
        />
      </div>

      <Collapsible title="Advanced settings">
        <div className="space-y-2">
          <Label htmlFor={`${id}-include`}>Pages to include</Label>
          <p className="text-muted-foreground text-xs">Only crawl addresses that match these patterns, one per line.</p>
          <Textarea
            id={`${id}-include`}
            spellCheck={false}
            value={form.includeGlobs}
            onChange={(e) => setForm({ ...form, includeGlobs: e.target.value.slice(0, 2000) })}
            placeholder={"https://example.com/docs/**"}
            rows={3}
          />
          <p className="text-muted-foreground text-right text-xs">
            <CharCount count={(form.includeGlobs ?? "").length} max={2000} />
          </p>
        </div>
        <div className="space-y-2">
          <Label htmlFor={`${id}-exclude`}>Pages to skip</Label>
          <p className="text-muted-foreground text-xs">Skip addresses that match these patterns, one per line.</p>
          <Textarea
            id={`${id}-exclude`}
            spellCheck={false}
            value={form.excludeGlobs}
            onChange={(e) => setForm({ ...form, excludeGlobs: e.target.value.slice(0, 2000) })}
            placeholder={"https://example.com/blog/**"}
            rows={3}
          />
          <p className="text-muted-foreground text-right text-xs">
            <CharCount count={(form.excludeGlobs ?? "").length} max={2000} />
          </p>
        </div>
      </Collapsible>

      <Collapsible title="Additional settings">
        <label className="flex cursor-pointer items-start gap-3 text-sm">
          <Checkbox
            checked={form.throttle ?? false}
            onCheckedChange={(checked) => setForm({ ...form, throttle: checked })}
            className="mt-0.5"
          />
          <span>
            <span className="font-semibold">Slow down crawling</span>
            <span className="text-muted-foreground block text-xs">
              Wait between requests. Use it only if the site blocks fast crawlers.
            </span>
          </span>
        </label>
        <div className="space-y-2">
          <Label htmlFor={`${id}-timeout`}>Custom page timeout</Label>
          <p className="text-muted-foreground text-xs">
            Per-page navigation timeout (in seconds). Leave empty to use the crawler default.
          </p>
          <Input
            id={`${id}-timeout`}
            type="number"
            min={5}
            max={120}
            value={form.pageTimeoutSecs ?? ""}
            onChange={(e) =>
              setForm({ ...form, pageTimeoutSecs: e.target.value ? Number(e.target.value) : undefined })
            }
            placeholder="30 seconds"
            className="w-40"
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor={`${id}-wait`}>Wait before content extraction</Label>
          <p className="text-muted-foreground text-xs">
            Extra seconds to wait for JavaScript pages. Uses a real-browser crawler.
          </p>
          <Input
            id={`${id}-wait`}
            type="number"
            min={1}
            max={30}
            value={form.waitSecs ?? ""}
            onChange={(e) =>
              setForm({ ...form, waitSecs: e.target.value ? Number(e.target.value) : undefined })
            }
            placeholder="2 seconds"
            className="w-40"
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor={`${id}-max-pages`}>Max pages to crawl</Label>
          <p className="text-muted-foreground text-xs">
            Up to 30 pages run locally, up to 5,000 on Crawl4AI, more on Apify. No limit crawls the whole site on your own Apify account.
          </p>
          <div className="flex items-center gap-4">
            <PageBudgetInput
              id={`${id}-max-pages`}
              budget={
                isUnlimitedPages(form.maxPages)
                  ? null
                  : (form.maxPages ?? DEFAULT_PAGE_BUDGET)
              }
              onBudgetChange={(maxPages) => setForm({ ...form, maxPages })}
            />
            <label className="flex items-center gap-2 text-sm">
              <Switch
                checked={isUnlimitedPages(form.maxPages)}
                onCheckedChange={(on) =>
                  setForm({
                    ...form,
                    maxPages: on ? NO_PAGE_LIMIT : DEFAULT_PAGE_BUDGET,
                  })
                }
                aria-label="No page limit"
              />
              No page limit
            </label>
          </div>
        </div>
      </Collapsible>

      <label className="flex cursor-pointer items-start gap-3 text-sm">
        <Checkbox
          checked={form.loginProtected ?? false}
          onCheckedChange={(checked) => setForm({ ...form, loginProtected: checked })}
          className="mt-0.5"
        />
        <span>
          <span className="text-primary font-semibold">Includes content behind a login</span>
          <span className="text-muted-foreground block text-xs">
            Noted on the source: authenticated crawling isn&apos;t supported yet.
          </span>
        </span>
      </label>
    </>
  );
}

/**
 * The page budget as typed text. `NO_PAGE_LIMIT` is 0, so `Number("")` from a
 * cleared field used to switch on an unlimited crawl the Organization pays
 * for. Only a whole number of at least one reaches the form; anything else
 * (empty, mid-edit) stays local and the last valid budget stands, restored to
 * the field on blur. Unlimited is the switch's job alone.
 */
function PageBudgetInput({
  id,
  budget,
  onBudgetChange,
}: {
  id: string;
  /** null while the "No page limit" switch is on. */
  budget: number | null;
  onBudgetChange: (pages: number) => void;
}) {
  const shown = budget === null ? "" : String(budget);
  const [text, setText] = useState(shown);
  const [synced, setSynced] = useState(shown);
  // The switch (or a reset) moved the budget from outside: show that.
  if (shown !== synced) {
    setSynced(shown);
    setText(shown);
  }
  return (
    <Input
      id={id}
      type="number"
      inputMode="numeric"
      min={1}
      max={100_000}
      disabled={budget === null}
      value={text}
      placeholder="No limit"
      onChange={(e) => {
        const next = e.target.value;
        setText(next);
        const pages = Number(next);
        if (next.trim() !== "" && Number.isInteger(pages) && pages >= 1) {
          onBudgetChange(pages);
        }
      }}
      onBlur={() => setText(shown)}
      className="w-32"
    />
  );
}

/** Header shared by the view/edit dialogs: "Entire website" · N Documents · URL. */
function SourceSummary({
  source,
  documentCount,
}: {
  source: Source;
  documentCount: number;
}) {
  return (
    <DialogDescription className="flex min-w-0 flex-wrap items-center gap-3">
      <Badge variant="outline" className="rounded-full">
        Entire website
      </Badge>
      <span>
        <DocumentCount count={documentCount} />
      </span>
      {source.config.url && (
        <a
          href={source.config.url}
          target="_blank"
          rel="noreferrer"
          className="text-primary inline-flex min-w-0 items-center gap-1 hover:underline"
        >
          <span className="min-w-0 break-all">{source.config.url}</span>
          <ExternalLink className="size-3 shrink-0" />
        </a>
      )}
    </DialogDescription>
  );
}

function WebsiteEditDialog({
  assistantId,
  source,
  documents,
  onClose,
  crawl4aiAvailable,
  apifyAvailable,
}: {
  assistantId: string;
  source: Source;
  documents: Concept[];
  onClose: () => void;
  crawl4aiAvailable: boolean;
  apifyAvailable: boolean;
}) {
  const [initial] = useState(() => websiteFormDefaults(source));
  const [form, setForm] = useState<WebsiteFormInput>(initial);
  const [isPending, startTransition] = useTransition();
  const { confirmDelete, confirmDeleteModal } = useConfirmDelete();
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);

  const { leave } = useUnsavedChanges({
    dirty,
    confirmDelete,
    description: "The edits to this website are not saved yet.",
  });

  function requestClose() {
    if (isPending) return;
    leave(onClose);
  }

  function save() {
    startTransition(async () => {
      try {
        await updateWebsiteSourceAction(assistantId, source.id, form);
      } catch (error) {
        toast.error(actionErrorMessage(error, "Could not update the website"));
        return;
      }
      toast.success("Knowledge source updated");
      onClose();
    });
  }

  return (
    <>
      {confirmDeleteModal}
      <Dialog open onOpenChange={(o) => !o && requestClose()}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>
              Edit knowledge source: <RollInText text={source.name} />
            </DialogTitle>
            <SourceSummary source={source} documentCount={documents.length} />
          </DialogHeader>

          <DialogBody className="space-y-4">
            <WebsiteConfigFields
              readOnlyUrl
              form={form}
              setForm={setForm}
              crawl4aiAvailable={crawl4aiAvailable}
              apifyAvailable={apifyAvailable}
            />
          </DialogBody>

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={requestClose}
              disabled={isPending}
            >
              Cancel
            </Button>
            <Button
              loading={isPending}
              onClick={save}
              disabled={isPending}
            >
              <RollInText text={isPending ? "Updating…" : "Update"} />
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * Binds `sourceRemovalChoice` to the two actions: unlink for a shared Source,
 * delete for one only this assistant answers from. The copy and the choice
 * itself live in lib/knowledge-hub.ts, where they are unit-tested.
 */
function removeSourceRequest(args: {
  assistantId: string;
  sourceId: string;
  name: string;
  sharedWith: string[] | undefined;
  /** Its kind as a toast starts with it: "Website". */
  what: string;
  deleteLabel: string;
  deleteEffect: string;
  mayDelete: boolean;
}): ConfirmDeleteRequest {
  const choice = sourceRemovalChoice(args);
  const deleteSource = async () => toastTrashed(args.what, [await deleteOrgSourceAction(args.sourceId)]);
  const remove = () =>
    choice.mode === "unlink"
      ? unlinkSourceAction(args.assistantId, args.sourceId)
      : deleteSource();
  return {
    title:
      choice.mode === "unlink" ? (
        <>Remove &ldquo;{choice.name}&rdquo; from this assistant?</>
      ) : (
        <>Delete &ldquo;{choice.name}&rdquo;?</>
      ),
    description: choice.description,
    confirmLabel: choice.confirmLabel,
    onConfirm: remove,
    secondaryLabel: choice.secondaryLabel,
    onSecondary: choice.secondaryLabel
      ? deleteSource
      : undefined,
  };
}

/**
 * The bulk bar over an Assistant's Knowledge tables.
 *
 * One button, two outcomes, the same pair `removeSourceRequest` offers per
 * row: remove these Sources from this Assistant, or delete them for the whole
 * Organization. It is a dialog rather than two buttons in the bar because
 * with twenty rows ticked the difference between the two is the whole
 * decision, and a bar button is not where that gets read.
 *
 * Unlike the per-row menu it never infers the choice from whether a row
 * happens to be shared: across a selection, half of them usually are.
 */
function SourceBulkBar({
  assistantId,
  selection,
  noun,
  pluralNoun,
  deleteEffect,
}: {
  assistantId: string;
  selection: RowSelection;
  noun: string;
  pluralNoun?: string;
  /**
   * What the org-wide delete takes with it, in a clause that finishes
   * "…removes it/them everywhere: ". It reads the count because a selection
   * of one and a selection of twelve are different sentences.
   */
  deleteEffect: (one: boolean) => string;
}) {
  const { mayDelete } = useKnowledgeAccess();
  const { confirmDelete, confirmDeleteModal } = useConfirmDelete();
  const plural = pluralNoun ?? `${noun}s`;
  return (
    <>
      <TableBulkBar
        selection={selection}
        count={selection.count}
        noun={noun}
        pluralNoun={pluralNoun}
        onClear={selection.clear}
      >
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            const ids = selection.ids;
            const one = ids.length === 1;
            const what = `${ids.length} ${one ? noun : plural}`;
            const stay = one
              ? "It stays in the Library and keeps answering for every other assistant linked to it."
              : "They stay in the Library and keep answering for every other assistant linked to them.";
            const deletable = ids.every(mayDelete);
            confirmDelete({
              title: `Remove ${what} from this assistant?`,
              description: !deletable
                ? stay
                : one
                  ? `${stay} Deleting it for the organization instead removes it everywhere: ${deleteEffect(true)} ${RESTORABLE}`
                  : `${stay} Deleting them for the organization instead removes them everywhere: ${deleteEffect(false)} ${RESTORABLE}`,
              confirmLabel: "Remove from this assistant",
              onConfirm: async () => {
                await unlinkSourcesAction(assistantId, ids);
                selection.clear();
              },
              secondaryLabel: deletable ? "Delete for the organization" : undefined,
              onSecondary: deletable
                ? async () => {
                    toastTrashed(what, await deleteOrgSourcesAction(ids));
                    selection.clear();
                  }
                : undefined,
            });
          }}
        >
          <Unlink className="mr-1.5 size-4" /> Remove
        </Button>
      </TableBulkBar>
      {confirmDeleteModal}
    </>
  );
}

function WebsitesTab({
  assistantId,
  collectionId,
  sources,
  concepts,
  sharedWith,
  crawl4aiAvailable,
  apifyAvailable,
  apifyOrgConnected,
  addDraft,
  setAddDraft,
}: {
  assistantId: string;
  collectionId: string;
  sources: Source[];
  concepts: Concept[];
  /** sourceId → the other assistants answering from it (PRD #726). */
  sharedWith: Record<string, string[]>;
  crawl4aiAvailable: boolean;
  apifyAvailable: boolean;
  /** The Organization connected its own Apify account (Settings → Crawling). */
  apifyOrgConnected: boolean;
  /**
   * Held by `KnowledgeClient`: only the active tab is mounted, so a form kept
   * in here was thrown away, unasked, by a look at the Documents tab.
   */
  addDraft: WebsiteAddDraft;
  setAddDraft: Dispatch<SetStateAction<WebsiteAddDraft>>;
}) {
  const { canEdit, canDelete, mayEdit, mayDelete } = useKnowledgeAccess();
  const dates = useDates();
  const [query, setQuery] = useState("");
  const { open: showAdd, form, confirmed } = addDraft;
  const setShowAdd = (open: boolean) => setAddDraft((draft) => ({ ...draft, open }));
  const setForm = (next: WebsiteFormInput) => setAddDraft((draft) => ({ ...draft, form: next }));
  const setConfirmed = (next: boolean) => setAddDraft((draft) => ({ ...draft, confirmed: next }));
  const [editing, setEditing] = useState<Source | null>(null);
  const [isPending, startTransition] = useTransition();
  const { confirmDelete, confirmDeleteModal } = useConfirmDelete();
  const router = useRouter();

  const [statusFilter, setStatusFilter] = useState("");
  const order = useClientSort();
  const websiteSources = order.sorted(
    tabSources(sources, "websites", { query, status: statusFilter }),
    {
      name: (s) => s.name,
      status: (s) => s.status,
      content: (s) => documentsOf(s).length,
      recrawl: (s) => s.recrawlSchedule,
      lastCrawled: (s) => s.lastCrawledAt,
      updated: (s) => s.updatedAt ?? s.createdAt,
    },
  );
  // The same footer the Library has, over rows this component already holds:
  // "Showing 1-25 of 61", a rows-per-page control and the page arrows,
  // rather than a bare count that behaves differently from its twin.
  const paged = useClientPage(websiteSources);
  const selection = useRowSelection(paged.items.map((s) => s.id));
  const columns = useColumnWidths("assistant-websites", [
    ...(canDelete ? [{ key: "select", width: 44, fixed: true } as TableColumnLayout] : []),
    { key: "name", width: 380, min: 200 },
    { key: "status", width: 130 },
    { key: "content", width: 140 },
    { key: "updated", width: 190 },
    { key: "lastCrawled", width: 190 },
    { key: "recrawl", width: 170 },
    { key: "actions", width: 130, fixed: true },
  ] satisfies TableColumnLayout[]);

  /** The Documents this Source stores. The seam still says Concept; ADR-0002. */
  function documentsOf(source: Source): Concept[] {
    return concepts.filter((c) => c.sourceId === source.id);
  }

  // While any source is still crawling, poll the server until it finishes,
  // then refresh so its status/Documents update. The crawl runs on the resolved
  // provider, so this just checks + finalizes, it doesn't hold it open itself.
  const processingIds = sources
    // The poll writes, so the server refuses it on a Source this Member may not
    // edit; the page's own refresh shows that one once it settles.
    .filter((s) => s.status === "processing" && mayEdit(s.id))
    .map((s) => s.id)
    .join(",");
  useEffect(() => {
    if (!processingIds) return;
    const ids = processingIds.split(",");
    let cancelled = false;
    const interval = setInterval(async () => {
      let settled = false;
      for (const id of ids) {
        try {
          const status = await pollWebsiteCrawlAction(
            assistantId,
            collectionId,
            id,
          );
          if (status !== "processing") settled = true;
        } catch {
          // transient, try again next tick
        }
      }
      if (settled && !cancelled) router.refresh();
    }, 4000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [processingIds, assistantId, collectionId, router]);

  /** Re-crawl a website, or retry a URL list. The row button and the row's
   * context menu both call this rather than each holding a copy. */
  function recrawl(source: Source) {
    startTransition(async () => {
      try {
        if (source.kind === "website") {
          await recrawlSourceAction(source.id);
          ingestionStarted();
          toast.success("Website re-crawled");
        } else {
          await retrySourceIngestAction(assistantId, collectionId, source.id);
          ingestionStarted();
          toast.success("Retry started");
        }
      } catch (error) {
        toast.error(actionErrorMessage(error, "Retry failed"));
      }
    });
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!confirmed) {
      toast.error("Confirm you have the right to use this content");
      return;
    }
    // The field's own `type="url"` lets ftp:// and the like through, and the
    // crawler only refuses them after the Source is written.
    const urlProblem = websiteUrlProblem(form.url);
    if (urlProblem) {
      toast.error(urlProblem);
      return;
    }
    startTransition(async () => {
      try {
        const result = await addWebsiteSourceAction(assistantId, collectionId, {
          ...form,
          url: form.url.trim(),
        });
        if (result.started) {
          ingestionStarted();
          toast.success(
            "Crawl started, Documents will appear as they're indexed",
          );
        } else {
          toast.error(websiteNotStartedMessage(result));
          // Nothing was written: keep the form open so the address can be corrected.
          if (!result.created) return;
        }
        setForm(websiteFormDefaults(undefined, apifyOrgConnected));
        setShowAdd(false);
      } catch (error) {
        toast.error(actionErrorMessage(error, "Crawl failed"));
      }
    });
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold flex items-center gap-2">
            Websites
            <Badge variant="secondary">
              <RollingNumber value={websiteSources.length} />
            </Badge>
          </h2>
        </div>
        {canEdit && (
          <Button
            size="sm"
            onClick={() => setShowAdd(!showAdd)}
          >
            <Plus className="size-4" /> Add
          </Button>
        )}
      </div>

      {canEdit && showAdd && (
        <form
          onSubmit={submit}
          className="space-y-4 rounded-xl border bg-card p-4"
        >
          <WebsiteConfigFields
            form={form}
            setForm={setForm}
            crawl4aiAvailable={crawl4aiAvailable}
            apifyAvailable={apifyAvailable}
          />
          <label className="flex cursor-pointer items-start gap-3 text-sm">
            <Checkbox
              checked={confirmed}
              onCheckedChange={(checked) => setConfirmed(checked)}
              className="mt-0.5"
            />
            I confirm that by importing content from the websites above I am not
            violating any copyright regulations.
          </label>
          <div className="flex justify-end">
            <Button
              loading={isPending}
              type="submit"
              disabled={isPending}
            >
              <Plus className="size-4" />
              <RollInText
                text={isPending ? "Starting crawl…" : "Add Website"}
              />
            </Button>
          </div>
        </form>
      )}

      <TableCard
        title="Websites"
        results={{ total: websiteSources.length, noun: "website" }}
        filters={
          <>
            <TableFilter
              label="Status"
              value={statusFilter}
              anyLabel="All statuses"
              options={SOURCE_STATUS_OPTIONS}
              onChange={(value) => {
                setStatusFilter(value);
                paged.onPageChange(1);
              }}
            />
            <TableSearch
              label="Search websites"
              value={query}
              onChange={(value) => {
                setQuery(value);
                paged.onPageChange(1);
              }}
            />
          </>
        }
        footer={
          <TablePagination
            page={paged.page}
            pageSize={paged.pageSize}
            total={websiteSources.length}
            noun="website"
            onPageChange={paged.onPageChange}
            onPageSizeChange={paged.onPageSizeChange}
          />
        }
      >
        {canDelete && (
          <SourceBulkBar
            assistantId={assistantId}
            selection={selection}
            noun="website"
            deleteEffect={(one) =>
              one
                ? "The website and every page crawled from it are deleted."
                : "The websites and every page crawled from them are deleted."
            }
          />
        )}
        <Table fixed empty={websiteSources.length === 0}>
          {columns.colGroup}
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              {canDelete && (
                <SelectAllHead
                  selection={selection}
                  state={selection.allState}
                  onToggle={selection.toggleAll}
                  disabled={websiteSources.length === 0}
                />
              )}
              <TableColumnHeader
                label="Name"
                resize={columns.handleFor("name")}
                sort={order.column("name", { asc: "A to Z", desc: "Z to A" })}
                filter={{
                  kind: "text",
                  value: query,
                  placeholder: "Search websites…",
                  onChange: setQuery,
                }}
              />
              <TableColumnHeader
                label="Status"
                resize={columns.handleFor("status")}
                sort={order.column("status", {
                  asc: "Errors first",
                  desc: "Ready first",
                })}
                filter={{
                  kind: "options",
                  value: statusFilter,
                  anyLabel: "Any status",
                  options: SOURCE_STATUS_OPTIONS,
                  onChange: setStatusFilter,
                }}
              />
              <TableColumnHeader
                label="Content"
                resize={columns.handleFor("content")}
                sort={order.column("content", {
                  asc: "Fewest Documents",
                  desc: "Most Documents",
                })}
              />
              <TableColumnHeader
                label="Last updated"
                resize={columns.handleFor("updated")}
                sort={order.column("updated")}
              />
              <TableColumnHeader
                label="Last crawled"
                resize={columns.handleFor("lastCrawled")}
                sort={order.column("lastCrawled")}
              />
              <TableColumnHeader
                label="Re-crawl"
                resize={columns.handleFor("recrawl")}
                sort={order.column("recrawl")}
              />
              <TableColumnHeader label="Actions" align="right" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {websiteSources.length === 0 && (
              <TableRow>
                <TableCell colSpan={canDelete ? 8 : 7} className="hover:bg-transparent">
                  <EmptyState
                    size="sm"
                    title="No websites yet"

                  />
                </TableCell>
              </TableRow>
            )}
            {paged.items.map((source) => {
              const documentCount = documentsOf(source).length;
              const nextCrawl = nextCrawlHint(source, dates);
              const editable = mayEdit(source.id);
              const remove = () =>
                confirmDelete(
                  removeSourceRequest({
                    assistantId,
                    sourceId: source.id,
                    name: source.name,
                    sharedWith: sharedWith[source.id],
                    what: "Website",
                    deleteLabel: "Delete website",
                    deleteEffect:
                      "The website and every page crawled from it are deleted.",
                    mayDelete: mayDelete(source.id),
                  }),
                );
              return (
                <TableRowMenu
                  key={source.id}
                  title={source.name}
                  onOpen={canDelete ? () => selection.selectForMenu(source.id) : undefined}
                  actions={[
                    {
                      label: "Open documents",
                      icon: Maximize2,
                      href: assistantDocumentsHref(assistantId, source.id),
                    },
                    {
                      label: "Copy ID",
                      icon: Copy,
                      onSelect: () =>
                        void copyToClipboard(source.id, "ID copied."),
                    },
                    editable && {
                      label:
                        source.kind === "website"
                          ? "Re-crawl now"
                          : "Retry ingestion",
                      icon: RefreshCw,
                      disabled: isPending || source.status === "processing",
                      onSelect: () => recrawl(source),
                    },
                    editable && {
                      label: "Edit website",
                      icon: Pencil,
                      onSelect: () => setEditing(source),
                    },
                    canDelete && {
                      label: "Remove from this assistant",
                      icon: Unlink,
                      destructive: true,
                      onSelect: remove,
                    },
                  ]}
                >
                  <TableRow
                    data-state={
                      selection.isSelected(source.id) ? "selected" : undefined
                    }
                  >
                    {canDelete && (
                      <SelectRowCell
                        checked={selection.isSelected(source.id)}
                        onToggle={() => selection.toggle(source.id)}
                        label={source.name}
                      />
                    )}
                    <TableEditableCell
                      editor={editable ? {
                        value: source.name,
                        label: "Source name",
                        maxLength: 500,
                        onSave: (name) =>
                          renameSourceAction(source.id, name, assistantId),
                      } : undefined}
                    >
                      <TableOpenCell
                        href={assistantDocumentsHref(assistantId, source.id)}
                        label={source.name}
                      >
                        <span className="flex items-center gap-2 text-sm font-medium">
                          <SourceIcon kind={source.kind} status={source.status} />
                          <span className="truncate">
                            <RollInText text={source.name} />
                          </span>
                        </span>
                        {source.config.url && (
                          <span className="ml-6 block min-w-0">
                            <a
                              href={source.config.url}
                              target="_blank"
                              rel="noreferrer"
                              className="text-muted-foreground inline-flex max-w-full items-center gap-1 text-xs hover:underline"
                            >
                              {/* truncate needs a block box, so it sits on the text
                              and not on the inline-flex link around it. */}
                              <span className="min-w-0 truncate">
                                {source.config.url}
                              </span>
                              <ExternalLink className="size-3 shrink-0" />
                            </a>
                            {/* A crawl refused for budget (#510) leaves the Source on
                            its previous status, so the reason needs saying here,
                            the status badge alone would look like nothing happened. */}
                            {source.config.crawlBlockedReason ? (
                              <span className="block text-[0.7rem] text-amber-600 dark:text-amber-500">
                                {source.config.crawlBlockedReason}
                              </span>
                            ) : null}
                          </span>
                        )}
                        {/* The reason used to live only in the badge's tooltip,
                        which touch and keyboard never reach. */}
                        {source.status === "error" && source.error && (
                          <p
                            className="text-destructive ml-6 line-clamp-2 text-xs break-words"
                            title={source.error}
                          >
                            {source.error}
                          </p>
                        )}
                      </TableOpenCell>
                    </TableEditableCell>
                    <TableCell>
                      <SourceStatusBadge
                        status={source.status}
                        error={source.error}
                      />
                    </TableCell>
                    <TableCell>
                      <Link
                        href={assistantDocumentsHref(assistantId, source.id)}
                        className="text-primary press-text text-sm font-semibold hover:underline"
                        title="Open this Source's Documents"
                      >
                        <DocumentCount count={documentCount} />
                      </Link>
                    </TableCell>
                    <TableCell
                      className="text-muted-foreground whitespace-nowrap"
                      suppressHydrationWarning
                    >
                      {dates.dateTime(source.updatedAt ?? source.createdAt)}
                    </TableCell>
                    <TableCell
                      className="text-muted-foreground whitespace-nowrap"
                      suppressHydrationWarning
                    >
                      {source.lastCrawledAt
                        ? dates.dateTime(source.lastCrawledAt)
                        : "Never"}
                    </TableCell>
                    <TableCell>
                      <span className="flex flex-col gap-0.5">
                        <Select
                          value={source.recrawlSchedule}
                          disabled={!editable}
                          onValueChange={(value) =>
                            startTransition(async () => {
                              try {
                                await setRecrawlScheduleAction(
                                  assistantId,
                                  source.id,
                                  value as RecrawlSchedule,
                                );
                              } catch (error) {
                                toast.error(actionErrorMessage(error, "Could not save schedule"));
                              }
                            })
                          }
                        >
                          <SelectTrigger
                            size="sm"
                            className="w-[7.5rem]"
                            aria-label="Re-crawl schedule"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="never">Never</SelectItem>
                            <SelectItem value="daily">Daily</SelectItem>
                            <SelectItem value="weekly">Weekly</SelectItem>
                            <SelectItem value="monthly">Monthly</SelectItem>
                          </SelectContent>
                        </Select>
                        {nextCrawl && (
                          <span
                            className="text-muted-foreground text-2xs"
                            suppressHydrationWarning
                          >
                            {nextCrawl}
                          </span>
                        )}
                      </span>
                    </TableCell>
                    <TableCell>
                      <TableActions>
                        {editable && (
                          <>
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              aria-label={
                                source.kind === "website"
                                  ? "Re-crawl website"
                                  : "Retry ingestion"
                              }
                              disabled={isPending || source.status === "processing"}
                              onClick={() => recrawl(source)}
                            >
                              <RefreshCw className="size-3.5" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              aria-label="Edit website"
                              onClick={() => setEditing(source)}
                            >
                              <Pencil className="size-3.5" />
                            </Button>
                          </>
                        )}
                        {canDelete && (
                          <DeleteSourceButton
                            noun="website"
                            unlinks={!mayDelete(source.id) || (sharedWith[source.id] ?? []).length > 0}
                            onClick={remove}
                          />
                        )}
                      </TableActions>
                    </TableCell>
                  </TableRow>
                </TableRowMenu>
              );
            })}
          </TableBody>
        </Table>
      </TableCard>

      {editing && (
        <WebsiteEditDialog
          key={editing.id}
          assistantId={assistantId}
          source={editing}
          documents={documentsOf(editing)}
          onClose={() => setEditing(null)}
          crawl4aiAvailable={crawl4aiAvailable}
          apifyAvailable={apifyAvailable}
        />
      )}

      {confirmDeleteModal}
    </div>
  );
}

/* ------------------------------ Documents tab ----------------------------- */

function DocumentsTab({
  assistantId,
  collectionId,
  sources,
  sharedWith,
  uploads,
  setUploads,
}: {
  assistantId: string;
  collectionId: string;
  sources: Source[];
  sharedWith: Record<string, string[]>;
  /**
   * The upload queue, held by `KnowledgeClient` for the same reason as the
   * website form: an upload still running when the tab changed lost its row,
   * and with it the only place a refusal is reported.
   */
  uploads: FileUploadItem[];
  setUploads: Dispatch<SetStateAction<FileUploadItem[]>>;
}) {
  const { canEdit, canDelete, mayEdit, mayDelete } = useKnowledgeAccess();
  const dates = useDates();
  const [query, setQuery] = useState("");
  // Documents used to delete on the first click, with no confirmation at all.
  const { confirmDelete, confirmDeleteModal } = useConfirmDelete();

  const [statusFilter, setStatusFilter] = useState("");
  const order = useClientSort();
  const documents = order.sorted(
    tabSources(sources, "files", { query, status: statusFilter }),
    { name: (s) => s.name, status: (s) => s.status },
  );
  const paged = useClientPage(documents);
  const selection = useRowSelection(paged.items.map((s) => s.id));
  const columns = useColumnWidths("assistant-files", [
    ...(canDelete ? [{ key: "select", width: 44, fixed: true } as TableColumnLayout] : []),
    { key: "name", width: 420, min: 200 },
    { key: "status", width: 280 },
    { key: "actions", width: 130, fixed: true },
  ] satisfies TableColumnLayout[]);

  function patchUpload(id: string, patch: Partial<FileUploadItem>) {
    setUploads((prev) =>
      prev.map((u) => (u.id === id ? { ...u, ...patch } : u)),
    );
  }

  async function ingest(item: FileUploadItem, file: File) {
    const validation = validateKnowledgeFile({
      name: file.name,
      size: file.size,
    });
    if (!validation.ok) {
      patchUpload(item.id, { status: "error", error: validation.error });
      return;
    }
    const formData = new FormData();
    formData.set("assistantId", assistantId);
    formData.set("collectionId", collectionId);
    formData.set("file", file);
    // The server action reports no byte-level progress, so ramp the bar while
    // ingestion runs and snap it to 100% when the action settles.
    const timer = setInterval(() => {
      setUploads((prev) =>
        prev.map((u) =>
          u.id === item.id && u.status === "uploading"
            ? {
                ...u,
                progress: Math.min(
                  90,
                  (u.progress ?? 0) + 4 + Math.random() * 8,
                ),
              }
            : u,
        ),
      );
    }, 350);
    try {
      const result = await uploadFileSourceAction(formData);
      if (result?.error) {
        patchUpload(item.id, { status: "error", error: result.error });
      } else {
        patchUpload(item.id, { status: "success", progress: 100 });
        toast.success(`"${file.name}" ingested`);
        // The ingested Source now shows in the documents list below, retire
        // the queue row once its success state has had a beat on screen.
        setTimeout(() => {
          setUploads((prev) => prev.filter((u) => u.id !== item.id));
        }, 2000);
      }
    } catch (error) {
      patchUpload(item.id, {
        status: "error",
        error: actionErrorMessage(error, "Upload failed"),
      });
    } finally {
      clearInterval(timer);
    }
  }

  return (
    <div className="space-y-4">
      {canEdit && (
        <FileUpload
          value={uploads}
          onValueChange={setUploads}
          accept=".pdf,.docx,.pptx,.xlsx,.md,.txt,.markdown,.csv"
          title="Drop files here or browse"
          description="PDF, Word, PowerPoint, Excel, Markdown, text, CSV · up to 25 MB"
          onFilesAdded={(added) => {
            for (const item of added) {
              if (item.file) void ingest(item, item.file);
            }
          }}
          onRetry={(item) => {
            if (item.file) void ingest(item, item.file);
          }}
        />
      )}

      <TableCard
        title="Files"
        results={{ total: documents.length, noun: "file" }}
        filters={
          <>
            <TableFilter
              label="Status"
              value={statusFilter}
              anyLabel="All statuses"
              options={SOURCE_STATUS_OPTIONS}
              onChange={(value) => {
                setStatusFilter(value);
                paged.onPageChange(1);
              }}
            />
            <TableSearch
              label="Search files"
              value={query}
              onChange={(value) => {
                setQuery(value);
                paged.onPageChange(1);
              }}
            />
          </>
        }
        footer={
          <TablePagination
            page={paged.page}
            pageSize={paged.pageSize}
            total={documents.length}
            noun="file"
            onPageChange={paged.onPageChange}
            onPageSizeChange={paged.onPageSizeChange}
          />
        }
      >
        {canDelete && (
          <SourceBulkBar
            assistantId={assistantId}
            selection={selection}
            noun="file"
            deleteEffect={(one) =>
              one
                ? "The file and everything indexed from it are deleted."
                : "The files and everything indexed from them are deleted."
            }
          />
        )}
        <Table fixed empty={documents.length === 0}>
          {columns.colGroup}
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              {canDelete && (
                <SelectAllHead
                  selection={selection}
                  state={selection.allState}
                  onToggle={selection.toggleAll}
                  disabled={documents.length === 0}
                />
              )}
              <TableColumnHeader
                label="Name"
                resize={columns.handleFor("name")}
                sort={order.column("name", { asc: "A to Z", desc: "Z to A" })}
                filter={{
                  kind: "text",
                  value: query,
                  placeholder: "Search files…",
                  onChange: setQuery,
                }}
              />
              {/* The cell carries the badge and the date, but the column is
                  named Status, so that is what its header orders by: a caret
                  and an `aria-sort` on "Status" over rows in date order say
                  the wrong thing. Same pair of labels as the Websites tab. */}
              <TableColumnHeader
                label="Status"
                resize={columns.handleFor("status")}
                sort={order.column("status", {
                  asc: "Errors first",
                  desc: "Ready first",
                })}
                filter={{
                  kind: "options",
                  value: statusFilter,
                  anyLabel: "Any status",
                  options: SOURCE_STATUS_OPTIONS,
                  onChange: setStatusFilter,
                }}
              />
              <TableColumnHeader label="Actions" align="right" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {documents.length === 0 && (
              <TableRow>
                <TableCell colSpan={canDelete ? 4 : 3} className="hover:bg-transparent">
                  <EmptyState
                    size="sm"
                    title="No files yet"

                  />
                </TableCell>
              </TableRow>
            )}
            {paged.items.map((source) => {
              const remove = () =>
                confirmDelete(
                  removeSourceRequest({
                    assistantId,
                    sourceId: source.id,
                    name: source.name,
                    sharedWith: sharedWith[source.id],
                    what: "File",
                    deleteLabel: "Delete document",
                    deleteEffect:
                      "The document and everything indexed from it are deleted.",
                    mayDelete: mayDelete(source.id),
                  }),
                );
              return (
                <TableRowMenu
                  key={source.id}
                  title={source.name}
                  onOpen={canDelete ? () => selection.selectForMenu(source.id) : undefined}
                  actions={[
                    {
                      label: "Open documents",
                      icon: Maximize2,
                      href: assistantDocumentsHref(assistantId, source.id),
                    },
                    {
                      label: "Copy ID",
                      icon: Copy,
                      onSelect: () =>
                        void copyToClipboard(source.id, "ID copied."),
                    },
                    canDelete && {
                      label: "Remove from this assistant",
                      icon: Unlink,
                      destructive: true,
                      onSelect: remove,
                    },
                  ]}
                >
                  <TableRow
                    data-state={
                      selection.isSelected(source.id) ? "selected" : undefined
                    }
                  >
                    {canDelete && (
                      <SelectRowCell
                        checked={selection.isSelected(source.id)}
                        onToggle={() => selection.toggle(source.id)}
                        label={source.name}
                      />
                    )}
                    <TableEditableCell
                      editor={mayEdit(source.id) ? {
                        value: source.name,
                        label: "Source name",
                        maxLength: 500,
                        onSave: (name) =>
                          renameSourceAction(source.id, name, assistantId),
                      } : undefined}
                    >
                      <TableOpenCell
                        href={assistantDocumentsHref(assistantId, source.id)}
                        label={source.name}
                      >
                        <span className="flex min-w-0 items-center gap-2 text-sm font-medium">
                          <SourceIcon kind={source.kind} status={source.status} />
                          <span className="truncate">
                            <RollInText text={source.name} />
                          </span>
                        </span>
                        {source.status === "error" && source.error && (
                          <p
                            className="text-destructive ml-6 line-clamp-2 text-xs break-words"
                            title={source.error}
                          >
                            {source.error}
                          </p>
                        )}
                      </TableOpenCell>
                    </TableEditableCell>
                    <TableCell>
                      <span className="flex items-center gap-2">
                        <SourceStatusBadge
                          status={source.status}
                          error={source.error}
                        />
                        <span
                          className="text-muted-foreground text-xs"
                          suppressHydrationWarning
                        >
                          <RollInText text={dates.dateTime(source.createdAt)} />
                        </span>
                      </span>
                    </TableCell>
                    <TableCell>
                      <TableActions>
                        {mayEdit(source.id) && source.status === "error" && (
                          <RetrySourceButton
                            assistantId={assistantId}
                            collectionId={collectionId}
                            sourceId={source.id}
                          />
                        )}
                        {mayEdit(source.id) &&
                          source.kind === "file" &&
                          source.status !== "error" && (
                            <ReprocessSourceButton
                              assistantId={assistantId}
                              collectionId={collectionId}
                              sourceId={source.id}
                              disabled={source.status === "processing"}
                              hasOriginal={Boolean(source.originalObjectPath)}
                            />
                          )}
                        {canDelete && (
                          <DeleteSourceButton
                            noun="document"
                            unlinks={!mayDelete(source.id) || (sharedWith[source.id] ?? []).length > 0}
                            onClick={remove}
                          />
                        )}
                      </TableActions>
                    </TableCell>
                  </TableRow>
                </TableRowMenu>
              );
            })}
          </TableBody>
        </Table>
      </TableCard>
      {confirmDeleteModal}
    </div>
  );
}

function RetrySourceButton({
  assistantId,
  collectionId,
  sourceId,
}: {
  assistantId: string;
  collectionId: string;
  sourceId: string;
}) {
  const [isPending, startTransition] = useTransition();
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label="Retry ingestion"
      disabled={isPending}
      onClick={() =>
        startTransition(async () => {
          try {
            await retrySourceIngestAction(assistantId, collectionId, sourceId);
            toast.success("Retry started");
          } catch (error) {
            toast.error(actionErrorMessage(error, "Retry failed"));
          }
        })
      }
    >
      <RefreshCw className="size-3.5" />
    </Button>
  );
}

function ReprocessSourceButton({
  assistantId,
  collectionId,
  sourceId,
  disabled,
  hasOriginal,
}: {
  assistantId: string;
  collectionId: string;
  sourceId: string;
  disabled: boolean;
  hasOriginal: boolean;
}) {
  const [isPending, startTransition] = useTransition();
  const unavailableReason =
    "Original file not stored, re-upload this file to enable re-processing";
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={hasOriginal ? "Re-process document" : unavailableReason}
      title={
        hasOriginal ? "Re-process from the stored original" : unavailableReason
      }
      disabled={isPending || disabled || !hasOriginal}
      onClick={() =>
        startTransition(async () => {
          try {
            await reprocessSourceAction(assistantId, collectionId, sourceId);
            toast.success("Re-processing started");
          } catch (error) {
            toast.error(actionErrorMessage(error, "Re-process failed"));
          }
        })
      }
    >
      <RefreshCw className="size-3.5" />
    </Button>
  );
}

function DeleteSourceButton({
  noun,
  onClick,
  unlinks,
}: {
  noun: "website" | "document";
  onClick: () => void;
  /**
   * A shared Source is unlinked from this assistant, not deleted, so the
   * button says which of the two it will offer.
   */
  unlinks: boolean;
}) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      data-destructive=""
      aria-label={
        unlinks ? `Remove ${noun} from this assistant` : `Delete ${noun}`
      }
      onClick={onClick}
    >
      <AnimatedIcon icon={unlinks ? Unlink : Trash2} size={14} />
    </Button>
  );
}

/* -------------------------------- FAQs tab -------------------------------- */

function FaqDialog({
  assistantId,
  collectionId,
  faq,
  open,
  onClose,
}: {
  assistantId: string;
  collectionId: string;
  faq: Concept | null;
  open: boolean;
  onClose: () => void;
}) {
  const initialQuestion = faq?.frontmatter.title ?? "";
  const initialAnswer = faq?.body ?? "";
  const [question, setQuestion] = useState(initialQuestion);
  const [answer, setAnswer] = useState(initialAnswer);
  const [baseline, setBaseline] = useState({ question: initialQuestion, answer: initialAnswer });
  const [showErrors, setShowErrors] = useState(false);
  const [isPending, startTransition] = useTransition();
  const { confirmDelete, confirmDeleteModal } = useConfirmDelete();
  const questionRef = useRef<HTMLInputElement>(null);
  const answerRef = useRef<HTMLTextAreaElement>(null);

  const questionMissing = !question.trim();
  const answerMissing = !answer.trim();
  const questionInvalid = showErrors && questionMissing;
  const answerInvalid = showErrors && answerMissing;
  const dirty = question !== baseline.question || answer !== baseline.answer;

  const { leave } = useUnsavedChanges({
    dirty: open && dirty,
    confirmDelete,
    description: faq
      ? "The edits to this FAQ are not saved yet."
      : "This FAQ has not been added yet.",
  });

  function requestClose() {
    if (isPending) return;
    leave(onClose);
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (questionMissing || answerMissing) {
      setShowErrors(true);
      // Land on the first field that needs fixing, not on a silent form.
      (questionMissing ? questionRef : answerRef).current?.focus();
      return;
    }
    startTransition(async () => {
      if (faq) {
        // A FAQ is a Source in the Library, so the per-Assistant tab edits it
        // through the same operation the Library does.
        if (!faq.sourceId) {
          toast.error("This FAQ has no Library entry to update.");
          return;
        }
        try {
          await updateOrgFaqAction(faq.sourceId, question, answer);
        } catch (error) {
          toast.error(actionErrorMessage(error, "Could not update the FAQ"));
          return;
        }
        toast.success("FAQ updated");
      } else {
        try {
          await createFaqAction(assistantId, collectionId, question, answer);
        } catch (error) {
          toast.error(actionErrorMessage(error, "Could not add the FAQ"));
          return;
        }
        toast.success("FAQ added");
      }
      onClose();
    });
  }

  return (
    <>
      {confirmDeleteModal}
      <Dialog open={open} onOpenChange={(o) => !o && requestClose()}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>
              {faq ? "Edit FAQ Knowledge" : "Add New FAQ Knowledge"}
            </DialogTitle>

          </DialogHeader>
          <form onSubmit={submit} className="space-y-4">
            <DialogBody>
              <DialogSection>
                <div className="space-y-2">
                  <Label htmlFor="faq-q">
                    Question <span className="text-destructive">*</span>
                  </Label>
                  <Input
                    id="faq-q"
                    ref={questionRef}
                    value={question}
                    onChange={(e) => setQuestion(e.target.value.slice(0, 1000))}
                    placeholder="Enter the question or title of your content.."
                    autoFocus={!faq && canAutoFocus()}
                    aria-invalid={questionInvalid}
                    aria-describedby={
                      questionInvalid ? "faq-q-error" : undefined
                    }
                    className={
                      questionInvalid
                        ? "border-destructive placeholder:text-destructive/70 focus-visible:ring-destructive/30"
                        : undefined
                    }
                  />
                  <div className="flex items-center justify-between text-xs">
                    <span id="faq-q-error" className="text-destructive">
                      {questionInvalid ? "Question is required" : ""}
                    </span>
                    <span className="text-muted-foreground">
                      <CharCount count={question.length} max={1000} />
                    </span>
                  </div>
                </div>
              </DialogSection>
              <DialogSection>
                <div className="space-y-2">
                  <Label htmlFor="faq-a">
                    Answer <span className="text-destructive">*</span>
                  </Label>

                  <MarkdownEditor
                    id="faq-a"
                    ref={answerRef}
                    value={answer}
                    onChange={setAnswer}
                    toolbar={MARKDOWN_TOOLBAR_FULL}
                    history
                    maxLength={20000}
                    placeholder="Enter your answer or content here.."
                    aria-invalid={answerInvalid}
                    aria-describedby={answerInvalid ? "faq-a-error" : undefined}
                    rows={12}
                  />
                  <div className="flex items-center justify-between text-xs">
                    <span id="faq-a-error" className="text-destructive">
                      {answerInvalid ? "Answer is required" : ""}
                    </span>
                    <span className="text-muted-foreground">
                      <CharCount count={answer.length} max={20000} />
                    </span>
                  </div>
                </div>
              </DialogSection>
            </DialogBody>
            <div className="px-6 pb-4">{faq?.sourceId ? <FaqHistory sourceId={faq.sourceId} onRestored={restored => { setQuestion(restored.question); setAnswer(restored.answer); setBaseline(restored); }} /> : <FaqDuplicateCheck question={question} collectionId={collectionId} />}</div>
          <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                onClick={requestClose}
                disabled={isPending}
              >
                Cancel
              </Button>
              <Button
                loading={isPending}
                type="submit"
                disabled={isPending}
              >
                <RollInText
                  text={
                    isPending
                      ? "Saving…"
                      : faq
                        ? "Save FAQ"
                        : "Add FAQ Knowledge"
                  }
                />
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** "12.3 kB": the chosen CSV's size, grouped and unit-labelled by Intl. */
const FILE_SIZE_KB = new Intl.NumberFormat("en-US", {
  style: "unit",
  unit: "kilobyte",
  maximumFractionDigits: 1,
});

/** The "Import FAQs" CSV modal, click-to-upload / drag-drop, two-column contract. */
function ImportFaqsDialog({
  assistantId,
  collectionId,
  onClose,
}: {
  assistantId: string;
  collectionId: string;
  onClose: () => void;
}) {
  const [duplicates, setDuplicates] = useState<import("@agent-hub/core").FaqImportDuplicate[]>([]);
  const [skippedRows, setSkippedRows] = useState<string[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [isPending, startTransition] = useTransition();
  const fileRef = useRef<HTMLInputElement>(null);

  function pick(candidate: File | undefined) {
    if (!candidate) return;
    if (!/\.csv$/i.test(candidate.name) && candidate.type !== "text/csv") {
      toast.error("Choose a CSV file");
      return;
    }
    if (candidate.size > FAQ_CSV_MAX_BYTES) {
      toast.error("File is too large, the maximum supported size is 10 MB");
      return;
    }
    setFile(candidate);
  }

  function upload() {
    if (!file) return;
    const formData = new FormData();
    formData.set("assistantId", assistantId);
    formData.set("collectionId", collectionId);
    formData.set("file", file);
    startTransition(async () => {
      try {
        const { imported, skipped, duplicates: matches, duplicateCheckIncomplete } = await importFaqsAction(formData);
        const outcome = faqImportOutcome({ imported, skipped });
        if (outcome.ok) toast.success(outcome.message);
        else toast.error(outcome.message);
        // Which rows were left out, not only how many: the dialog stays open on
        // them, the way it already does on likely duplicates.
        setSkippedRows(skipped);
        if (imported > 0) {
          setFile(null);
          setDuplicates(matches);
          if (matches.length) toast.warning(`${matches.length} imported rows may duplicate another FAQ. Review the import summary.`);
          if (duplicateCheckIncomplete) toast.warning("Some duplicate checks were unavailable. The import completed.");
          if (!matches.length && skipped.length === 0) onClose();
        }
      } catch (error) {
        toast.error(actionErrorMessage(error, "Import failed"));
      }
    });
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Import FAQs</DialogTitle>
        </DialogHeader>
        <DialogBody className="space-y-4">
          <FaqImportSkipped skipped={skippedRows} />
          <FaqImportWarnings duplicates={duplicates} />
          <DialogSection>
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                pick(e.dataTransfer.files?.[0]);
              }}
              className={`flex flex-col items-center justify-center rounded-xl border px-6 py-10 text-center transition-colors ${
                dragging ? "border-primary bg-primary/5" : ""
              }`}
            >
              <input
                ref={fileRef}
                type="file"
                accept=".csv,text/csv"
                className="hidden"
                onChange={(e) => {
                  pick(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
              <span className="flex size-12 items-center justify-center rounded-xl border">
                <CloudUpload className="size-5" />
              </span>
              <p className="mt-4 text-[0.9375rem]">
                <Button
                  variant="secondary"
                  size="sm"
                  type="button"
                  onClick={() => fileRef.current?.click()}
                >
                  Click to upload
                </Button>{" "}
                or drag and drop
              </p>
              <p className="text-muted-foreground mt-0.5 text-sm">CSV file.</p>
              {file && (
                <p className="mt-3 max-w-full min-w-0 text-sm font-medium break-all">
                  {file.name}{" "}
                  <span className="text-muted-foreground whitespace-nowrap">
                    ({FILE_SIZE_KB.format(file.size / 1024)})
                  </span>
                </p>
              )}
            </div>
          </DialogSection>

          <DialogSection>
            <div className="bg-muted/40 flex gap-3 rounded-xl border px-4 py-4">
              <span className="bg-primary/10 text-primary flex size-8 shrink-0 items-center justify-center rounded-full">
                <Info className="size-4" />
              </span>
              <div className="text-sm">
                <p className="font-semibold">
                  Please note that only two columns are expected in the CSV
                  file.
                </p>
                <p className="text-muted-foreground mt-1.5">
                  Questions can be up to 1000 characters, and answers can be up
                  to 20000 characters.
                  <br />
                  Maximum supported file size is 10 MB.
                </p>
              </div>
            </div>
          </DialogSection>
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={isPending}
            type="button"
            onClick={upload}
            disabled={!file || isPending}
          >
            <RollInText text={isPending ? "Uploading…" : "Upload"} />
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

async function saveFaqCell(faq: Concept, question: string, answer: string) {
  if (!faq.sourceId) throw new Error("This FAQ has no Library entry to update.");
  await updateOrgFaqAction(faq.sourceId, question, answer);
}

function FaqsTab({
  assistantId,
  collectionId,
  faqs,
  sharedWith,
}: {
  assistantId: string;
  collectionId: string;
  faqs: Concept[];
  sharedWith: Record<string, string[]>;
}) {
  const { canEdit, canDelete, mayEdit, mayDelete } = useKnowledgeAccess();
  const [query, setQuery] = useState("");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [editing, setEditing] = useState<Concept | null>(null);
  const { confirmDelete, confirmDeleteModal } = useConfirmDelete();

  const order = useClientSort();
  const filtered = order.sorted(
    faqs.filter(
      (f) =>
        (f.frontmatter.title ?? "")
          .toLowerCase()
          .includes(query.toLowerCase()) ||
        f.body.toLowerCase().includes(query.toLowerCase())
    ),
    {
      question: (f) => f.frontmatter.title ?? f.path,
      answer: (f) => f.body,
    }
  );
  /**
   * A FAQ owns a `faq` Source (PRD #726), so a FAQ shared with another
   * assistant gets the same remove-or-delete choice; an unshared one keeps
   * the Concept-level delete, which retires its Source anyway. The row
   * button and the row's context menu both call this, and the bulk bar below
   * asks the same question of a whole selection through `bulkRemovalChoice`.
   */
  function removeFaq(faq: Concept) {
    const shared = faq.sourceId ? sharedWith[faq.sourceId] : undefined;
    const deletable = mayDelete(faq.sourceId);
    if (faq.sourceId && (!deletable || (shared && shared.length > 0))) {
      confirmDelete(
        removeSourceRequest({
          assistantId,
          sourceId: faq.sourceId,
          name: faq.frontmatter.title || "this FAQ",
          sharedWith: shared,
          what: "FAQ",
          deleteLabel: "Delete FAQ",
          deleteEffect: "The question and its answer are deleted.",
          mayDelete: deletable,
        })
      );
      return;
    }
    confirmDelete({
      title: "Delete this FAQ?",
      description: `“${faq.frontmatter.title || "This FAQ"}” and its answer are deleted. You can restore them from Trash for 30 days.`,
      confirmLabel: "Delete FAQ",
      // Returned, not wrapped in a transition: the modal awaits it to show
      // progress and to toast a failure.
      onConfirm: async () => toastTrashed("FAQ", [await deleteConceptAction(assistantId, faq.id)]),
    });
  }

  /** Open the FAQ dialog on one FAQ, or on a blank one with `null`. */
  function openFaq(faq: Concept | null) {
    setEditing(faq);
    setDialogOpen(true);
  }

  const paged = useClientPage(filtered);
  const selection = useRowSelection(paged.items.map((f) => f.id));

  /**
   * The ticked rows, and which of their Sources another assistant answers
   * from. The bulk bar needs the second number for the same reason `removeFaq`
   * needs `sharedWith`: deleting a FAQ deletes the Source it owns, for the
   * whole Organization.
   */
  const selected = (() => {
    const ticked = new Set(selection.ids);
    const rows = paged.items.filter((faq) => ticked.has(faq.id));
    const sourceIds = rows
      .map((faq) => faq.sourceId)
      .filter((id): id is string => Boolean(id));
    return {
      ids: rows.map((faq) => faq.id),
      sourceIds,
      sharedCount: sourceIds.filter((id) => (sharedWith[id] ?? []).length > 0)
        .length,
      deletable: rows.every((faq) => mayDelete(faq.sourceId)),
    };
  })();

  const unlinksSelection = selected.sharedCount > 0 || !selected.deletable;

  const columns = useColumnWidths("assistant-faqs", [
    ...(canDelete ? [{ key: "select", width: 44, fixed: true } as TableColumnLayout] : []),
    { key: "question", width: 340, min: 180 },
    { key: "answer", width: 400, min: 180 },
    { key: "status", width: 200 },
    { key: "actions", width: 110, fixed: true },
  ] satisfies TableColumnLayout[]);

  function exportCsv() {
    const csv = serializeFaqCsv(
      faqs.map((f) => ({
        question: f.frontmatter.title ?? f.path,
        answer: f.body,
      }))
    );
    downloadFile(csv, "text/csv", "faqs.csv");
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold flex items-center gap-2">
            Questions and Answers
            <Badge variant="secondary">
              <RollingNumber value={faqs.length} />
            </Badge>
          </h2>
        </div>
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={exportCsv}
            disabled={faqs.length === 0}
          >
            Export
          </Button>
          {canEdit && (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={<Button size="sm" />}
              >
                <Plus className="size-4" /> New FAQ <ChevronDown className="size-4" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => openFaq(null)}>
                  <Plus className="size-4" /> Single Q&amp;A
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setImportOpen(true)}>
                  <FileUp className="size-4" /> Import FAQs
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>

      <TableCard title="FAQs" results={{ total: filtered.length, noun: "FAQ" }}
        filters={<>
          <TableSearch label="Search FAQs" value={query} onChange={(value) => { setQuery(value); paged.onPageChange(1); }} />
        </>}
        footer={
          <TablePagination
            page={paged.page}
            pageSize={paged.pageSize}
            total={filtered.length}
            noun="FAQ"
            pluralNoun="FAQs"
            onPageChange={paged.onPageChange}
            onPageSizeChange={paged.onPageSizeChange}
          />
        }
      >
        {canDelete && (
          <TableBulkBar
            selection={selection}
            count={selection.count}
            noun="FAQ"
            pluralNoun="FAQs"
            onClear={selection.clear}
          >
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                const { ids, sourceIds, sharedCount, deletable } = selected;
                const one = ids.length === 1;
                const choice = bulkRemovalChoice({
                  count: ids.length,
                  sharedCount,
                  noun: "FAQ",
                  pluralNoun: "FAQs",
                  deleteLabel: one ? "Delete FAQ" : "Delete FAQs",
                  deleteEffect: one
                    ? "The question and its answer are deleted."
                    : "The questions and their answers are deleted.",
                          mayDelete: deletable,
                });
                const deleteFaqs = async () => {
                  const trashIds = await deleteConceptsAction(assistantId, ids);
                  toastTrashed(countLabel(ids.length, "FAQ"), trashIds);
                  selection.clear();
                };
                const remove = async () => {
                  // Deleting a FAQ Concept retires the `faq` Source it owns, so
                  // the org-wide outcome is the Concept delete and the
                  // this-assistant-only one is an unlink of those Sources.
                  if (choice.mode === "unlink") {
                    await unlinkSourcesAction(assistantId, sourceIds);
                  } else {
                    await deleteFaqs();
                  }
                  selection.clear();
                };
                confirmDelete({
                  title: choice.title,
                  description: choice.description,
                  confirmLabel: choice.confirmLabel,
                  onConfirm: remove,
                  secondaryLabel: choice.secondaryLabel,
                  onSecondary: choice.secondaryLabel
                    ? deleteFaqs
                    : undefined,
                });
              }}
            >
              {unlinksSelection ? (
                <Unlink className="mr-1.5 size-4" />
              ) : (
                <Trash2 className="mr-1.5 size-4" />
              )}
              <RollInText text={unlinksSelection ? "Remove" : "Delete"} />
            </Button>
          </TableBulkBar>
        )}
        <Table fixed empty={filtered.length === 0}>
          {columns.colGroup}
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              {canDelete && (
                <SelectAllHead
                  selection={selection}
                  state={selection.allState}
                  onToggle={selection.toggleAll}
                  disabled={filtered.length === 0}
                />
              )}
              <TableColumnHeader
                label="Question"
                resize={columns.handleFor("question")}
                sort={order.column("question", {
                  asc: "A to Z",
                  desc: "Z to A",
                })}
                filter={{
                  kind: "text",
                  value: query,
                  placeholder: "Search questions and answers…",
                  onChange: setQuery,
                }}
              />
              <TableColumnHeader
                label="Answer"
                resize={columns.handleFor("answer")}
                sort={order.column("answer", { asc: "A to Z", desc: "Z to A" })}
              />
              <TableColumnHeader
                label="Status"
                resize={columns.handleFor("status")}
              />
              <TableColumnHeader label="Actions" align="right" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {filtered.length === 0 && (
              <TableRow>
                <TableCell colSpan={canDelete ? 5 : 4} className="hover:bg-transparent">
                  <EmptyState
                    size="sm"
                    title="No FAQs yet"

                  />
                </TableCell>
              </TableRow>
            )}
            {paged.items.map((faq) => (
                <TableRowMenu
                  key={faq.id}
                  title={faq.frontmatter.title ?? faq.path}
                  onOpen={canDelete ? () => selection.selectForMenu(faq.id) : undefined}
                  actions={[
                    mayEdit(faq.sourceId) && {
                      label: "Edit FAQ",
                      icon: Pencil,
                      onSelect: () => openFaq(faq),
                    },
                    {
                      label: "Copy answer",
                      icon: Copy,
                      onSelect: () => void copyToClipboard(faq.body, "Answer copied."),
                    },
                    canDelete && {
                      label: mayDelete(faq.sourceId) ? "Delete FAQ" : "Remove from this assistant",
                      icon: mayDelete(faq.sourceId) ? Trash2 : Unlink,
                      destructive: true,
                      onSelect: () => removeFaq(faq),
                    },
                  ]}
                >
                <TableRow
                  data-state={
                    selection.isSelected(faq.id) ? "selected" : undefined
                  }
                >
                  {canDelete && (
                    <SelectRowCell
                      checked={selection.isSelected(faq.id)}
                      onToggle={() => selection.toggle(faq.id)}
                      label={faq.frontmatter.title ?? faq.path}
                    />
                  )}
                  <TableEditableCell className="align-top" editor={mayEdit(faq.sourceId) && faq.sourceId ? { value: faq.frontmatter.title || faq.path, label: "FAQ question", maxLength: 500, onSave: (question) => saveFaqCell(faq, question, faq.body) } : undefined}>
                    <span
                      className="block truncate text-sm font-medium"
                      title={faq.frontmatter.title || faq.path}
                    >
                      {faq.frontmatter.title || faq.path}
                    </span>
                  </TableEditableCell>
                  <TableEditableCell className="text-muted-foreground align-top" editor={mayEdit(faq.sourceId) && faq.sourceId ? { value: faq.body, label: "FAQ answer", multiline: true, maxLength: 10000, onSave: (answer) => saveFaqCell(faq, faq.frontmatter.title || faq.path, answer) } : undefined}>
                    <span className="block truncate text-sm">{faq.body}</span>
                  </TableEditableCell>
                  <TableCell>
                    <span className="flex items-center gap-1.5">
                      {/* Trust tier (OKF §5.3), the FAQ list is where it matters most:
                          an accepted Suggested Fix is agent-drafted but human-reviewed,
                          a hand-typed FAQ is neither. Unverified stays unlabelled, since
                          a badge on every row would carry no signal. */}
                      <TrustTierBadge view={conceptProvenanceView(faq.frontmatter)} />
                      <StatusPill status="online" primaryText="READY" />
                    </span>
                  </TableCell>
                  <TableCell>
                    <TableActions>
                      {mayEdit(faq.sourceId) && (
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label="Edit FAQ"
                          onClick={() => openFaq(faq)}
                        >
                          <Pencil className="size-3.5" />
                        </Button>
                      )}
                      {canDelete && (
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          data-destructive=""
                          aria-label={mayDelete(faq.sourceId) ? "Delete FAQ" : "Remove FAQ from this assistant"}
                          onClick={() => removeFaq(faq)}
                        >
                          {mayDelete(faq.sourceId) ? <AnimatedIcon icon={Trash2} size={14} /> : <Unlink className="size-3.5" />}
                        </Button>
                      )}
                    </TableActions>
                  </TableCell>
                </TableRow>
                </TableRowMenu>
            ))}
          </TableBody>
        </Table>
      </TableCard>
      {dialogOpen && (
        <FaqDialog
          key={editing?.id ?? "new"}
          assistantId={assistantId}
          collectionId={collectionId}
          faq={editing}
          open={dialogOpen}
          onClose={() => setDialogOpen(false)}
        />
      )}
      {importOpen && (
        <ImportFaqsDialog
          assistantId={assistantId}
          collectionId={collectionId}
          onClose={() => setImportOpen(false)}
        />
      )}
      {confirmDeleteModal}
    </div>
  );
}

/* ----------------------------- Concept browser ---------------------------- */

/** A Concept's OKF trust tier; unverified stays unlabelled. */
function TrustTierBadge({ view }: { view: ReturnType<typeof conceptProvenanceView> }) {
  return <StatusPill status={view.tier === "human-reviewed" ? "online" : "info"} primaryText={view.trustLabel} />;
}

/**
 * Provenance timestamps are whatever the producer stamped, usually ISO. A
 * parseable one reads as a date; anything else is shown as written rather
 * than as "Invalid Date".
 */
function readableInstant(value: string, dates: Dates): string {
  return Number.isNaN(Date.parse(value)) ? value : dates.dateTime(value);
}

function ConceptCard({ assistantId, concept }: { assistantId: string; concept: Concept }) {
  const { mayDelete } = useKnowledgeAccess();
  const dates = useDates();
  const [open, setOpen] = useState(false);
  const { confirmDelete, confirmDeleteModal } = useConfirmDelete();
  const provenance = conceptProvenanceView(concept.frontmatter);
  const detailsId = useId();
  return (
    <div className="rounded-xl border">
      {confirmDeleteModal}
      <div className="flex items-center gap-2 px-4 py-2.5">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={detailsId}
          onClick={() => setOpen(!open)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          <ChevronDown className={`size-4 shrink-0 transition-transform ${open ? "" : "-rotate-90"}`} />
          <code
            className="text-muted-foreground max-w-[40%] truncate font-mono text-xs"
            title={concept.path}
          >
            {concept.path}
          </code>
          <span className="truncate text-sm font-medium"><RollInText text={concept.frontmatter.title ?? concept.path} /></span>
        </button>
        <TrustTierBadge view={provenance} />
        {provenance.showStatus && (
          <StatusPill
            status={provenance.status === "stable" ? "online" : provenance.status === "deprecated" ? "offline" : "away"}
            className="capitalize"
            primaryText={provenance.status}
          />
        )}
        {provenance.stale && (
          <StatusPill status="warning" primaryText="Stale" />
        )}
        <Badge variant="outline" className="shrink-0 rounded-full">{concept.frontmatter.type}</Badge>
        {mayDelete(concept.sourceId) && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Delete concept"
            onClick={() =>
              confirmDelete({
                title: "Delete this concept?",
                description: `“${concept.frontmatter.title ?? concept.path}” leaves this assistant's knowledge. This cannot be undone.`,
                confirmLabel: "Delete concept",
                onConfirm: async () => {
                  await deleteConceptAction(assistantId, concept.id);
                },
              })
            }
          >
            <AnimatedIcon icon={Trash2} size={14} />
          </Button>
        )}
      </div>
      {open && (
        <div id={detailsId} className="border-t px-4 py-3">
          {concept.frontmatter.description && (
            <p className="text-muted-foreground mb-2 text-xs italic">{concept.frontmatter.description}</p>
          )}
          <dl className="text-muted-foreground mb-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
            {provenance.generatedBy && (
              <>
                <dt className="font-medium">Generated by</dt>
                <dd className="font-mono break-all">
                  {provenance.generatedBy}
                  {provenance.generatedAt ? ` · ${readableInstant(provenance.generatedAt, dates)}` : ""}
                </dd>
              </>
            )}
            {provenance.verifiedBy && (
              <>
                <dt className="font-medium">Verified by</dt>
                <dd className="font-mono break-all">
                  {provenance.verifiedBy}
                  {provenance.verifiedAt ? ` · ${readableInstant(provenance.verifiedAt, dates)}` : ""}
                </dd>
              </>
            )}
            {provenance.sources.length > 0 && (
              <>
                <dt className="font-medium">Derived from</dt>
                <dd className="min-w-0">
                  <ul className="space-y-0.5">
                    {provenance.sources.map((source) => (
                      <li key={source.label} className="truncate">
                        {source.href ? (
                          <a
                            href={source.href}
                            target="_blank"
                            rel="noreferrer"
                            className="underline underline-offset-2"
                          >
                            {source.label}
                          </a>
                        ) : (
                          source.label
                        )}
                      </li>
                    ))}
                  </ul>
                </dd>
              </>
            )}
          </dl>
          <pre className="text-muted-foreground max-h-64 overflow-y-auto text-xs whitespace-pre-wrap">
            {concept.body.slice(0, 3000)}
          </pre>
        </div>
      )}
    </div>
  );
}

/* --------------------------------- Shell ---------------------------------- */

export function KnowledgeClient({
  assistantId,
  selected,
  sources,
  concepts,
  sharedWith,
  crawl4aiAvailable,
  apifyAvailable,
  apifyOrgConnected,
  nullEmbeddingCount,
  applicationConnections,
  applicationImports,
  applicationOperationalState,
  assistants,
  currentMemberId,
  canEdit,
  canDelete,
  organizationEdit,
  organizationDelete,
  soleSourceIds,
  canEditApplications,
  canManageApplicationConnections,
  applicationOAuthAvailability,
  initialMode = "websites",
}: {
  assistantId: string;
  selected: KnowledgeCollection | null;
  sources: Source[];
  concepts: Concept[];
  /**
   * sourceId → the *other* Assistants that answer from it. Present entries are
   * the shared Sources, where removing here unlinks instead of deleting.
   */
  sharedWith: Record<string, string[]>;
  crawl4aiAvailable: boolean;
  apifyAvailable: boolean;
  /** The Organization connected its own Apify account (Settings → Crawling). */
  apifyOrgConnected: boolean;
  /** Concepts whose chunks miss embeddings (lexical-only until re-embedded). */
  nullEmbeddingCount: number;
  applicationConnections: PublicApplicationConnection[];
  applicationImports: ApplicationImport[];
  applicationOperationalState: Record<
    string,
    { lastRun: ApplicationSyncRun | null; sourceCount: number }
  >;
  assistants: Array<{ id: string; title: string }>;
  currentMemberId: string;
  /** `knowledge:edit` on this Assistant: add, rename, re-crawl, edit a FAQ. */
  canEdit: boolean;
  /** `knowledge:delete` on this Assistant: delete, or remove from it. */
  canDelete: boolean;
  /** The same two in the Organization: a Source shared with other Assistants needs them. */
  organizationEdit: boolean;
  organizationDelete: boolean;
  /** The Sources that answer for this Assistant alone; only read when one of the two is false. */
  soleSourceIds: string[];
  canEditApplications: boolean;
  canManageApplicationConnections: boolean;
  applicationOAuthAvailability: ApplicationOAuthAvailability;
  /** `?mode=` on the route, so a drill-down's breadcrumb returns to its tab. */
  initialMode?: KnowledgeMode;
}) {
  const router = useRouter();
  const [mode, setMode] = useState<KnowledgeMode>(initialMode);
  // State that has to outlive its tab, since only the active one is mounted.
  const [websiteAdd, setWebsiteAdd] = useState<WebsiteAddDraft>(() => ({
    open: false,
    form: websiteFormDefaults(undefined, apifyOrgConnected),
    confirmed: false,
  }));
  const [uploads, setUploads] = useState<FileUploadItem[]>([]);
  const slideDirection = useSlidingDirection(mode, MODES.map((mode) => mode.id));
  const [isPending, startTransition] = useTransition();
  const tabsId = useId();
  function reembed() {
    startTransition(async () => {
      try {
        const { pending, reembedded } = await reembedKnowledgeAction(assistantId);
        const noun = (n: number) => `item${n === 1 ? "" : "s"}`;
        if (reembedded === pending) {
          toast.success(`Search updated for ${formatCount(reembedded)} ${noun(reembedded)}`);
        } else {
          toast.warning(
            `Search updated for ${formatCount(reembedded)} of ${formatCount(pending)} ${noun(pending)}`
          );
        }
      } catch (error) {
        toast.error(actionErrorMessage(error, "Re-embed failed"));
      }
    });
  }

  // Ingestion runs off the request path (Ingestion Jobs); poll while any
  // Source is still processing so its status settles without a manual reload.
  const hasProcessing = sources.some((s) => s.status === "processing");
  useEffect(() => {
    if (!hasProcessing) return;
    const timer = setInterval(() => router.refresh(), 3000);
    return () => clearInterval(timer);
  }, [hasProcessing, router]);

  // A FAQ here is one the Library owns: a `faq` Source. The FAQ dialog edits
  // through that Source, so a FAQ-typed Concept under a file or text Source
  // (the retired enricher drafted those) lists with the other Concepts.
  const faqSourceIds = new Set(sources.filter((s) => s.kind === "faq").map((s) => s.id));
  const isFaq = (c: Concept) =>
    c.frontmatter.type === "FAQ" && c.sourceId !== null && faqSourceIds.has(c.sourceId);
  const faqs = concepts.filter(isFaq);
  const nonFaqConcepts = concepts.filter((c) => !isFaq(c));

  const access: KnowledgeAccess = {
    canEdit,
    canDelete,
    mayEdit: (sourceId) => mayWriteSource({ assistant: canEdit, organization: organizationEdit, soleSourceIds }, sourceId),
    mayDelete: (sourceId) => mayWriteSource({ assistant: canDelete, organization: organizationDelete, soleSourceIds }, sourceId),
  };

  return (
    <KnowledgeAccessContext.Provider value={access}>
    <div className="mt-6 space-y-6 pb-16">
      {/* Re-embed backfill (#312): content ingested without embeddings is
          reachable only lexically until re-indexed with a working provider. */}
      {nullEmbeddingCount > 0 && (
        <div className="flex items-center justify-between gap-4 rounded-xl border border-amber-300/60 bg-amber-50 px-4 py-3 text-sm dark:border-amber-400/30 dark:bg-amber-950/30">
          <p>
            {nullEmbeddingCount} concept{nullEmbeddingCount === 1 ? "" : "s"}{" "}
            {nullEmbeddingCount === 1 ? "is" : "are"} missing embeddings and
            only found by keyword search. Re-embed once an embedding-capable
            provider (OpenAI or Google) is connected.
          </p>
          {canEdit && (
            <Button
              variant="outline"
              size="sm"
              disabled={isPending}
              onClick={reembed}
            >
              <RollInText text={isPending ? "Re-embedding…" : "Re-embed"} />
            </Button>
          )}
        </div>
      )}
      {selected ? (
        <>
          {/* The Library's pill rail, so the two knowledge surfaces switch
              tabs the same way. Its arrow-key handling replaces the one this
              component used to carry. Only the active panel renders: the
              rail's own TabsContent keeps every panel mounted, and five
              knowledge tables at once is not a cost worth paying. */}
          <Tabs value={mode} onValueChange={(value) => setMode(value as KnowledgeMode)}>
            <TabsList aria-label="Knowledge types">
              {MODES.map((m) => (
                <TabsTrigger key={m.id} value={m.id}>
                  {m.label}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>

          <SlidingPanel activeKey={mode} direction={slideDirection} sizing="flow"
            role="tabpanel"
            id={`${tabsId}-panel`}
            aria-label={MODES.find((m) => m.id === mode)?.label}
          >
          {mode === "websites" && (
            <WebsitesTab
              assistantId={assistantId}
              collectionId={selected.id}
              sources={sources}
              concepts={concepts}
              sharedWith={sharedWith}
              crawl4aiAvailable={crawl4aiAvailable}
              apifyAvailable={apifyAvailable}
              apifyOrgConnected={apifyOrgConnected}
              addDraft={websiteAdd}
              setAddDraft={setWebsiteAdd}
            />
          )}
          {mode === "documents" && (
            <DocumentsTab
              assistantId={assistantId}
              collectionId={selected.id}
              sources={sources}
              sharedWith={sharedWith}
              uploads={uploads}
              setUploads={setUploads}
            />
          )}
          {mode === "applications" && (
            <ApplicationKnowledgePanel
              connections={applicationConnections}
              imports={applicationImports}
              operationalState={applicationOperationalState}
              assistants={assistants}
              currentMemberId={currentMemberId}
              contextAssistantId={assistantId}
              canEdit={canEditApplications}
              canManageConnections={canManageApplicationConnections}
              oauthAvailability={applicationOAuthAvailability}
            />
          )}
          {mode === "faqs" && (
            <FaqsTab
              assistantId={assistantId}
              collectionId={selected.id}
              faqs={faqs}
              sharedWith={sharedWith}
            />
          )}
          {mode === "concepts" && (
            <div className="space-y-2">
              {/* Reader-facing copy: no internal vocabulary, no ADR numbers. */}
              <p className="text-muted-foreground text-sm">
                <RollInText text={formatCount(nonFaqConcepts.length)} /> concept
                {nonFaqConcepts.length === 1 ? "" : "s"} this assistant can
                cite, each one traceable to the source it came from and to who
                wrote or reviewed it.
              </p>
              {nonFaqConcepts.map((concept) => (
                <ConceptCard key={concept.id} assistantId={assistantId} concept={concept} />
              ))}
            </div>
          )}
          </SlidingPanel>
        </>
      ) : (
        <p className="text-muted-foreground text-sm">
          Knowledge is being prepared. Refresh in a moment.
        </p>
      )}
    </div>
    </KnowledgeAccessContext.Provider>
  );
}
