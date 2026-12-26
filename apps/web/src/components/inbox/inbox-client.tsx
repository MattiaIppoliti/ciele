"use client";

import { ThreadRow } from "@/components/thread-row";
import { ThreadListControls, useThreadListView, useThreadPreferences } from "@/components/thread-preferences";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useSearchParams } from "next/navigation";
import { type ReactNode, Suspense, useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from "react";
import type {
  AnswerVerdict,
  Conversation,
  ConversationOperator,
  ConversationSummary,
  ImprovementMessageLink,
  InboxConversation,
  InboxFacets,
  InboxPage,
  InboxQuery,
  ReviewRequest,
  StoredMessage,
  MessageReaction,
} from "@agent-hub/core";
import {
  feedbackReactionById,
  feedbackReactionScore,
  messageText,
  piiMaskingOrigins,
  piiMaskingSummary,
  type FeedbackReactionId,
} from "@agent-hub/core";
import { useExitTransition } from "@/components/motion/use-exit-transition";

import type { TriageOptions } from "@ciele/ops";
import type { ChatReplyPart } from "@agent-hub/agent/client";
import { CirclePlay, Download, ExternalLink, MessageSquareDashed, Search, ShieldCheck, SquareCheck, WandSparkles, Wrench, X } from "lucide-react";
import { ChevronLeft, Headphones, HelpCircle, Info, ListFilter, Radio, ShieldAlert } from "lucide-react";
import { ReactionRecord } from "@/components/chat/reaction-record";
import { EmojiFeedback } from "@/components/chat/emoji-feedback";
import { toast } from "@/lib/toast";
import {
  exportInboxConversationsAction,
  exportInboxSummariesAction,
  getInboxFacetsAction,
  getInboxConversationReviewAction,
  getInboxPageAction,
  listConversationImprovementLinksAction,
  setConversationLegalHoldAction,
  setMessageFeedbackAction,
} from "@/app/actions";
import {
  listConversationReviewsAction,
  listPendingReviewConversationIdsAction,
} from "@/app/(admin)/reviews/actions";
import { transcriptDocument } from "@/lib/inbox/transcript-print";
import {
  defaultInboxFilters,
  defaultInboxUrlState,
  ignoresDefaultDates,
  inboxQueryFromFilters,
  narrowToConversations,
  subjectName,
  type InboxFilters,
} from "@/lib/inbox/conversation-filter";
import { listLateConversationIdsAction } from "@/app/(admin)/inbox/operator-actions";
import type { ReadEmails } from "@/lib/inbox/email";
import type { ReadTargets } from "@/components/inbox/response-target-chip";
import { hasTriageLine } from "@/lib/inbox/triage";
import { replaceFilterParams } from "@/lib/url-state";
import { StudyProvider } from "@/components/chat/study-context";
import { ProgressLine } from "@/components/chat/progress-line";
import { PreflightRecordPanel } from "@/components/inbox/preflight-record";
import { WaitingQueue } from "@/components/inbox/waiting-queue";
import { mergeById } from "@/lib/widget-live";
import {
  storedTraceLabel,
  terminalBadge,
  visibleTraceSteps,
} from "@/components/chat/stored-trace";
import { Badge } from "@agent-hub/ui";
import { Button } from "@agent-hub/ui";
import { Card } from "@agent-hub/ui";
import { Hint } from "@agent-hub/ui";
import { DatePicker } from "@/components/ui/date-picker";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { FIELD_CLASS, FilterSelect } from "@/components/ui/filter-select";
import { formatTime } from "@/lib/format";
import { reviewDecisionLabel } from "@/lib/review-status";
import { EmptyState } from "@/components/ui/empty-state";
import { conversationSummaryCsv } from "@/lib/inbox/conversation-export";
import { downloadFile } from "@/lib/download";
import { SlotPortal, TOP_BAR_SLOT } from "@/components/shell/slot-portal";
import { RollInText, RollRow } from "@/components/motion/roll-in-text";
import { RollingNumber } from "@/components/motion/rolling-number";
import { useConfirmDelete } from "@/components/ui/confirm-delete-modal";
import { isPlainClick } from "@/lib/plain-click";
import { useDates } from "@/components/date-format-provider";
import { SearchField } from "@/components/ui/search-field";

// Transcript-only UI stays out of the Inbox list's initial bundle. In
// particular ChatMarkdown owns syntax highlighting, which is wasted until a
// reviewer opens a conversation. Plain `dynamic()`, no `ssr: false`: these
// render fine on the server, and the flag would only have hidden them from
// the first paint of a transcript that was requested by URL.
const CitationList = dynamic(() =>
  import("@/components/chat/citation-list").then((module) => module.CitationList),
);
const ComponentReplyPart = dynamic(() =>
  import("@/components/chat/component-part").then(
    (module) => module.ComponentReplyPart,
  ),
);
const ChatMarkdown = dynamic(() =>
  import("@/components/chat/chat-markdown").then((module) => module.ChatMarkdown),
);
const ThinkingPanel = dynamic(() =>
  import("@/components/chat/thinking-panel").then(
    (module) => module.ThinkingPanel,
  ),
);
// Mounted only once a reviewer clicks "Improve Answer", so it never renders
// on the server either way; the split keeps the dialog's form out of the list.
const ImproveAnswerDialog = dynamic(() =>
  import("@/components/inbox/improve-answer-dialog").then(
    (module) => module.ImproveAnswerDialog,
  ),
);
// `loading` gives each of these its own Suspense boundary: without one, the
// first to load suspends the whole route and drops keyboard focus.
const ConversationNotes = dynamic(
  () => import("@/components/inbox/conversation-notes").then((module) => module.ConversationNotes),
  { loading: () => null },
);

const ConversationOverview = dynamic(
  () => import("@/components/inbox/conversation-overview").then((module) => module.ConversationOverview),
  { loading: () => null },
);
const ContactLink = dynamic(
  () => import("@/components/inbox/contact-link").then((module) => module.ContactLink),
  { loading: () => null },
);
const PresenceFaces = dynamic(
  () => import("@/components/presence/presence-faces").then((module) => module.PresenceFaces),
  { loading: () => null },
);
const OperatorPanel = dynamic(
  () => import("@/components/inbox/operator-panel").then((module) => module.OperatorPanel),
  { loading: () => null },
);
const TriageBar = dynamic(
  () => import("@/components/inbox/triage-bar").then((module) => module.TriageBar),
  { loading: () => <div className="h-7" /> },
);
const TriageBulkBar = dynamic(
  () => import("@/components/inbox/triage-bulk-bar").then((module) => module.TriageBulkBar),
  { loading: () => null },
);
const TriageBadges = dynamic(
  () => import("@/components/inbox/triage-badges").then((module) => module.TriageBadges),
  { loading: () => null },
);
const TriageToggles = dynamic(
  () => import("@/components/inbox/triage-list-tools").then((module) => module.TriageToggles),
  { loading: () => null },
);
const TriageFilterFields = dynamic(
  () => import("@/components/inbox/triage-list-tools").then((module) => module.TriageFilterFields),
  { loading: () => null },
);
const ResponseTargetReader = dynamic(
  () => import("@/components/inbox/response-target-chip").then((module) => module.ResponseTargetReader),
  { loading: () => null },
);
const ResponseTargetChip = dynamic(
  () => import("@/components/inbox/response-target-chip").then((module) => module.ResponseTargetChip),
  { loading: () => null },
);
const ResponseTargetCard = dynamic(
  () => import("@/components/inbox/response-target-chip").then((module) => module.ResponseTargetCard),
  { loading: () => null },
);
const WaitMarker = dynamic(
  () => import("@/components/inbox/wait-marker").then((module) => module.WaitMarker),
  { loading: () => null },
);
const EmailPart = dynamic(
  () => import("@/components/inbox/email-part").then((module) => module.EmailPart),
  { loading: () => null },
);
const CopyConversationLink = dynamic(
  () => import("@/components/inbox/conversation-link").then((module) => module.CopyConversationLink),
  { loading: () => null },
);
const ConversationUnavailable = dynamic(
  () => import("@/components/inbox/conversation-link").then((module) => module.ConversationUnavailable),
  { loading: () => null },
);
const Checkbox = dynamic(
  () => import("@/components/ui/checkbox").then((module) => module.Checkbox),
  { loading: () => null },
);

const NO_OPTIONS: TriageOptions = { people: [], assignableIds: [], labels: [], editableAssistantIds: [] };
/** The most rows one bulk change takes. */
const MAX_PICKED = 100;

interface AssistantOption {
  id: string;
  title: string;
}

/** Tailwind's `lg`: below it the list and the thread share one pane. */
const LG_QUERY = "(min-width: 64rem)";

/**
 * Per-message time in the transcript. The conversation header already carries
 * the date, so a turn only needs its clock time, and reviewing a transcript
 * means reading the gaps between turns.
 */
function MessageTime({ iso }: { iso: string }) {
  const dates = useDates();
  return (
    <time
      dateTime={iso}
      title={dates.dateTime(iso)}
      className="text-muted-foreground mt-1 block text-2xs"
    >
      {formatTime(iso)}
    </time>
  );
}

/**
 * The Thinking panel's footer caveat. Says out loud when the stored trace is
 * not the whole turn, reasoning withheld by the Role gate, or steps the
 * runtime clipped on write, so a short panel is never mistaken for a turn that
 * did little work.
 */
function traceNote(trace: {
  hiddenThoughts: number;
  truncated: boolean;
}): string | undefined {
  const notes: string[] = [];
  if (trace.hiddenThoughts > 0) {
    notes.push(
      `${trace.hiddenThoughts} reasoning ${
        trace.hiddenThoughts === 1 ? "step is" : "steps are"
      } visible to admins only`
    );
  }
  if (trace.truncated) notes.push("this trace was shortened when it was saved");
  return notes.length > 0 ? `${notes.join("; ")}.` : undefined;
}

function conversationHref(id: string): string {
  return `/inbox?conversation=${encodeURIComponent(id)}`;
}

/** Set or clear `?conversation=` in place, leaving the filters beside it. */
function replaceConversationParam(id: string | null) {
  const params = new URLSearchParams(window.location.search);
  if (id) params.set("conversation", id);
  else params.delete("conversation");
  // Asked for by one notification's link, and spent on opening it.
  params.delete("notes");
  const query = params.toString();
  window.history.replaceState(
    window.history.state,
    "",
    `${window.location.pathname}${query ? `?${query}` : ""}`,
  );
}

function DateField({ value, onChange, className, label, compact = false }: {
  value: string; onChange: (iso: string) => void; className?: string; label: string; compact?: boolean;
}) {
  return <DatePicker value={value} onChange={onChange} label={label} compact={compact} size={compact ? "sm" : "md"} className={className} allowClear />;
}

function subjectInitials(c: InboxConversation): string {
  const name = subjectName(c);
  return (
    name
      .split(/[\s._-]+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0])
      .join("")
      .toUpperCase() || "?"
  );
}

/** The divider naming the Flow that started or finished a turn. */
function WorkflowMarker({
  icon,
  children,
}: {
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex items-center justify-center gap-2 py-1">
      <span className="bg-border h-px flex-1" />
      <span className="text-muted-foreground inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium">
        {icon}
        {children}
      </span>
      <span className="bg-border h-px flex-1" />
    </div>
  );
}

function DetailRow({ label, value }: { label: string; value?: string | null }) {
  return (
    <div className="min-w-0">
      <p className="text-muted-foreground text-xs">{label}</p>
      <p className="truncate text-sm" title={value ?? undefined}>
        {/* Selecting another conversation rolls each value to the new one. */}
        <RollInText text={value || "N/A"} />
      </p>
    </div>
  );
}

/**
 * The "Pending reviews" (#841) and "Late" filters: the Inbox query has a column
 * for neither, so the ids are read from their own rows and passed through the
 * existing `conversationIds` narrowing. Both together keep what is in both.
 */
async function withRowFilters(
  query: InboxQuery,
  { review, target }: Pick<InboxFilters, "review" | "target">,
): Promise<InboxQuery> {
  const sets = await Promise.all([
    ...(review === "pending" ? [listPendingReviewConversationIdsAction()] : []),
    ...(target === "late" ? [listLateConversationIdsAction()] : []),
  ]);
  return sets.reduce(narrowToConversations, query);
}

function MessagePart({ part }: { part: ChatReplyPart }) {
  const dates = useDates();
  if (part.type === "text") {
    return <ChatMarkdown text={part.text} className="max-w-[85%] text-sm" />;
  }
  if (part.type === "progress") {
    // The narration the Visitor watched stream, kept as its own part so the
    // transcript shows exactly what they saw, and stays distinguishable from
    // the answer itself (#560).
    return <ProgressLine text={part.text} className="max-w-[85%]" />;
  }
  if (part.type === "human_review") {
    // The gate (#841): the human step is part of the transcript.
    return (
      <div className="max-w-[85%] space-y-1 rounded-2xl border-l-2 bg-muted/50 px-3.5 py-3 text-sm">
        <p className="text-muted-foreground text-xs font-medium uppercase">Human review</p>
        <p className="font-medium [overflow-wrap:anywhere]">{part.title}</p>
        <p className="text-muted-foreground text-xs">
          {reviewDecisionLabel(part)}
          {part.simulated ? " · simulated" : ""}
        </p>
      </div>
    );
  }
  if (part.type === "webhook") {
    // The callback gate (#842): the wait is part of the transcript. Written
    // once when the gate opened; how it closed arrives as the continuation's
    // own parts, so this card never changes state.
    let host = part.subscribeUrl;
    try {
      host = new URL(part.subscribeUrl).host;
    } catch {
      /* an unresolved template; the raw string is still informative */
    }
    return (
      <div className="max-w-[85%] space-y-1 rounded-2xl border-l-2 bg-muted/50 px-3.5 py-3 text-sm">
        <p className="text-muted-foreground flex items-center gap-1.5 text-xs font-medium uppercase">
          <Radio className="size-3.5" />
          HTTP webhook
        </p>
        <p className="font-medium [overflow-wrap:anywhere]">Waited on {host}</p>
        <p className="text-muted-foreground text-xs">
          Until {dates.dateTime(part.expiresAt)}
          {part.simulated ? " · simulated" : ""}
        </p>
      </div>
    );
  }
  if (part.type === "notification") {
    // A proactive nudge: the assistant spoke first, so the transcript marks it
    // as such rather than showing it as an answer to something.
    return (
      <div className="max-w-[85%] space-y-1 rounded-2xl border-l-2 bg-muted/50 px-3.5 py-3 text-sm">
        <p className="text-muted-foreground text-xs font-medium uppercase">
          Notification
        </p>
        {part.title && <p className="font-medium [overflow-wrap:anywhere]">{part.title}</p>}
        <ChatMarkdown text={part.content} className="text-sm" />
      </div>
    );
  }
  if (part.type === "clarify") {
    return (
      <div className="max-w-[85%] rounded-2xl border border-dashed px-3.5 py-3 text-sm">
        <div className="text-muted-foreground flex items-center gap-1.5">
          <HelpCircle className="size-4" />
          <span className="text-xs font-medium tracking-wide uppercase">
            Asked for clarification
          </span>
        </div>
        <p className="mt-1.5 [overflow-wrap:anywhere]">{part.question}</p>
        {part.found && part.found.length > 0 && (
          <div className="text-muted-foreground mt-2 text-xs [overflow-wrap:anywhere]">
            <span>Surfaced before asking:</span>
            <ul className="mt-1 list-disc space-y-0.5 pl-4">
              {part.found.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    );
  }
  if (part.type === "sources") {
    // A disclosure in the transcript (#561): a reviewer scanning turns opens the
    // provenance for the one they are questioning, and the chips still link out.
    return (
      <CitationList sources={part.sources} className="max-w-[85%]" collapsible />
    );
  }
  if (part.type === "tool_calls") {
    // Audit trail (#665): which tools produced this answer.
    return (
      <div className="max-w-[85%] rounded-2xl border border-dashed px-3.5 py-2.5">
        <p className="text-muted-foreground flex items-center gap-1.5 text-xs font-medium tracking-wide uppercase">
          <Wrench className="size-3.5" />
          Tool calls
        </p>
        <ul className="mt-1.5 space-y-1 text-xs">
          {part.calls.map((call, i) => (
            <li key={i} className="flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className={
                  call.ok ? "text-emerald-500" : "text-red-400"
                }
              >
                ●
              </span>
              <span className="sr-only">{call.ok ? "succeeded:" : "failed:"}</span>
              <span className="font-mono font-medium">{call.tool}</span>
              <span className="text-muted-foreground truncate">
                {call.summary ? `— ${call.summary}` : `— ${call.label}`}
              </span>
            </li>
          ))}
        </ul>
      </div>
    );
  }
  if (part.type === "help_desk") {
    return (
      <div className="flex max-w-[85%] items-center gap-3 rounded-2xl border px-3.5 py-3">
        <span className="bg-primary/10 text-primary flex size-8 shrink-0 items-center justify-center rounded-full">
          <Headphones className="size-4" />
        </span>
        <p className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">{part.label}</p>
      </div>
    );
  }
  if (part.type === "button") {
    return (
      <Button variant="primary" size="sm" wrap render={<a href={part.url} target="_blank" rel="noopener noreferrer" />}

        className="max-w-[85%]"
      >
        <span className="min-w-0 [overflow-wrap:anywhere]">{part.label}</span>
        <ExternalLink aria-hidden="true" className="size-3 shrink-0" />
      </Button>
    );
  }
  if (part.type === "component") {
    // The same component the Visitor was shown: this is what the `showPart`
    // collector in the runtime exists for. No `onAsk` here, a transcript is a
    // record, and its rows are not buttons a Member can press.
    return <ComponentReplyPart part={part} />;
  }
  if (part.type === "iframe") {
    return (
      <span className="text-foreground/80 inline-flex max-w-[85%] items-center gap-1.5 truncate rounded-md border px-2.5 py-1 text-xs">
        <span className="truncate">
          {part.title?.trim() || "Embedded content"}: {part.url}
        </span>
        <ExternalLink className="text-muted-foreground size-3 shrink-0" />
      </span>
    );
  }
  if (part.type === "follow_ups") {
    return (
      <div className="flex max-w-[85%] flex-wrap gap-2">
        {part.questions.map((q) => (
          <span
            key={q}
            className="border-primary/30 text-primary max-w-full rounded-full border px-3 py-1 text-xs font-medium [overflow-wrap:anywhere]"
          >
            {q}
          </span>
        ))}
      </div>
    );
  }
  return null;
}

export function InboxClient({
  initialPage,
  initialFilters,
  initialSearch = "",
  assistants,
  canEdit = false,
  canViewReasoning = false,
  canManageRetention = false,
  canOperate = false,
  currentUserId = "",
  initialTriageOptions = NO_OPTIONS,
  canCreateLabels = false,
  canCreateTasks = false,
}: {
  initialPage: InboxPage;
  /** The filters the URL asked for; the server already read this page with them. */
  initialFilters?: InboxFilters;
  initialSearch?: string;
  assistants: AssistantOption[];
  canEdit?: boolean;
  /** Admins and above see the model's own reasoning in the trace (#557). */
  canViewReasoning?: boolean;
  /**
   * Owners and Admins also oversee the internal group threads (#778, story 15).
   * Their own surface rather than a filter here: a channel has no subject and no
   * Assistant, so it would be two empty columns in this table.
   */
  /**
   * Legal hold suspends a deletion the Organization has committed to, so the
   * toggle is `manageMembers` like the retention setting itself (#801, CYB-12).
   * Everyone still sees the status: a held conversation behaves differently.
   */
  canManageRetention?: boolean;
  /** May take a Conversation over and answer the Visitor (#1082). */
  canOperate?: boolean;
  /** The signed-in Member, to tell "you hold it" from "a colleague does". */
  currentUserId?: string;
  /** Who and which Labels the list names; the pickers read their own. */
  initialTriageOptions?: TriageOptions;
  canCreateLabels?: boolean;
  canCreateTasks?: boolean;
}) {
  const dates = useDates();
  const [conversations, setConversations] = useState(
    initialPage.conversations,
  );
  const [nextCursor, setNextCursor] = useState(initialPage.nextCursor);
  const [moderationAvailable, setModerationAvailable] = useState(initialPage.qualityAvailable !== false);
  const [triageAvailable, setTriageAvailable] = useState(initialPage.triageAvailable !== false);
  const [triageOptions, setTriageOptions] = useState(initialTriageOptions);
  const [targets, setTargets] = useState<ReadTargets>({ rows: [], now: 0 });
  // Raised when something here may have ended a clock, to read them at once.
  const [targetsVersion, setTargetsVersion] = useState(0);
  const [operator, setOperator] = useState<ConversationOperator | null>(null);
  const [emails, setEmails] = useState<ReadEmails | null>(null);
  // Null outside selection mode.
  const [picked, setPicked] = useState<string[] | null>(null);
  const [loadingList, setLoadingList] = useState(false);
  const [facets, setFacets] = useState<InboxFacets | null>(null);
  const [loadingFacets, setLoadingFacets] = useState(false);
  const searchParams = useSearchParams();
  // Deep link from an improvement's "View message in conversation context".
  const requestedId = searchParams.get("conversation");
  const initialId =
    requestedId && conversations.some((c) => c.id === requestedId)
      ? requestedId
      : null;

  const [search, setSearch] = useState(initialSearch);
  // The list query and the address bar follow the search at low priority, so a
  // keystroke paints the field before either catches up.
  const deferredSearch = useDeferredValue(search);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersPanelId = useId();
  const filtersTriggerRef = useRef<HTMLButtonElement>(null);
  const filtersHeadingRef = useRef<HTMLHeadingElement>(null);
  // Set by a pointerdown that React bubbled through the panel. That includes
  // the portaled Select and date popups, which the panel's DOM never contains.
  const pointerInFilters = useRef(false);
  const [filters, setFilters] = useState<InboxFilters>(
    initialFilters ?? defaultInboxFilters,
  );
  const filtersChanged =
    search !== "" || JSON.stringify(filters) !== JSON.stringify(defaultInboxFilters());
  // The address bar follows the filters and the search, so a reload or a copied
  // link lands on the same view; `?conversation=` rides along untouched.
  useEffect(() => {
    replaceFilterParams({ ...filters, q: deferredSearch }, defaultInboxUrlState());
  }, [filters, deferredSearch]);
  const [selectedId, setSelectedId] = useState<string | null>(initialId);
  // The address names a Conversation this Member cannot open.
  const [missing, setMissing] = useState(requestedId !== null && initialId === null);
  const [reactions, setReactions] = useState<MessageReaction[]>([]);
  const [messages, setMessages] = useState<StoredMessage[] | null>(null);
  const [transcriptError, setTranscriptError] = useState(false);
  const [links, setLinks] = useState<ImprovementMessageLink[]>([]);
  const [reviews, setReviews] = useState<ReviewRequest[]>([]);
  const [summary, setSummary] = useState<ConversationSummary | null>(null);
  const [verdicts, setVerdicts] = useState<AnswerVerdict[]>([]);
  const [improveMessageId, setImproveMessageId] = useState<string | null>(null);
  const improveTrigger = useRef<HTMLElement | null>(null);
  const [exporting, setExporting] = useState(false);
  const [legalHoldPending, setLegalHoldPending] = useState(false);
  const { confirmDelete, confirmDeleteModal } = useConfirmDelete();
  const preferences = useThreadPreferences();
  const [threadView, setThreadView] = useThreadListView();
  const visibleConversations = conversations.filter(c => preferences.visible({ kind: "inbox", id: c.id }, threadView));
  const threadHeadingRef = useRef<HTMLHeadingElement>(null);
  const detailsButtonRef = useRef<HTMLButtonElement>(null);
  const detailsHeadingRef = useRef<HTMLHeadingElement>(null);
  // Below `lg` the list and the thread swap places, so focus has to follow:
  // into the thread on select, back to the row it came from on "back".
  const focusThreadOnSelect = useRef(false);
  const restoreRowId = useRef<string | null>(null);
  // Only consulted below `xl`, where the details column is a sheet rather than
  // a pane. Reset on every selection so a new conversation opens on its
  // transcript, not on the previous one's metadata.
  // `notes=1` is a mention's link: it opens on the internal notes instead.
  const [detailsOpen, setDetailsOpen] = useState(
    initialId !== null && searchParams.get("notes") === "1",
  );
  const [noteCount, setNoteCount] = useState(0);
  const firstQuery = useRef(true);
  const listGeneration = useRef(0);
  const reviewGeneration = useRef(0);
  const selectedIdRef = useRef(selectedId);
  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  const options = useMemo(() => {
    const unique = (values: Array<string | undefined>) =>
      [...new Set(values.filter((v): v is string => !!v))].sort();
    const loaded = {
      locations: unique(conversations.map((c) => c.metadata.location)),
      cities: unique(conversations.map((c) => c.metadata.city)),
      roles: unique(conversations.map((c) => c.metadata.userRole)),
      languages: unique(conversations.map((c) => c.metadata.language)),
      workflows: unique(conversations.flatMap((c) => c.flowNames)),
    };
    return facets ?? loaded;
  }, [conversations, facets]);

  useEffect(() => {
    if (firstQuery.current) {
      firstQuery.current = false;
      return;
    }
    const generation = ++listGeneration.current;
    let cancelled = false;
    const timeout = window.setTimeout(async () => {
      setLoadingList(true);
      try {
        const page = await getInboxPageAction(
          await withRowFilters(
            inboxQueryFromFilters({ ...filters, search: deferredSearch }, { limit: 50 }, currentUserId),
            filters,
          ),
        );
        if (cancelled || generation !== listGeneration.current) return;
        setConversations((current) => {
          const selected = current.find(
            (row) => row.id === selectedIdRef.current,
          );
          return selected && !page.conversations.some((row) => row.id === selected.id)
            ? [selected, ...page.conversations]
            : page.conversations;
        });
        setNextCursor(page.nextCursor);
        setModerationAvailable(page.qualityAvailable !== false);
        setTriageAvailable(page.triageAvailable !== false);
      } catch {
        if (!cancelled && generation === listGeneration.current) {
          toast.error("Could not refresh conversations.");
        }
      } finally {
        if (!cancelled && generation === listGeneration.current) {
          setLoadingList(false);
        }
      }
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timeout);
    };
  }, [filters, deferredSearch, currentUserId]);

  async function loadMore() {
    if (!nextCursor || loadingList) return;
    const generation = listGeneration.current;
    setLoadingList(true);
    try {
      const page = await getInboxPageAction(
        await withRowFilters(
          inboxQueryFromFilters(
            { ...filters, search: deferredSearch },
            { cursor: nextCursor, limit: 50 },
            currentUserId,
          ),
          filters,
        ),
      );
      if (generation !== listGeneration.current) return;
      setConversations((current) => [
        ...current,
        ...page.conversations.filter(
          (row) => !current.some((existing) => existing.id === row.id),
        ),
      ]);
      setNextCursor(page.nextCursor);
    } catch {
      if (generation === listGeneration.current) {
        toast.error("Could not load more conversations.");
      }
    } finally {
      if (generation === listGeneration.current) setLoadingList(false);
    }
  }

  async function loadFacets() {
    if (facets || loadingFacets) return;
    setLoadingFacets(true);
    try {
      setFacets(await getInboxFacetsAction());
    } catch {
      toast.error("Could not load all filter choices.");
    } finally {
      setLoadingFacets(false);
    }
  }

  function toggleFilters() {
    const next = !filtersOpen;
    setFiltersOpen(next);
    if (next) void loadFacets();
  }

  /** Escape and the Close button hand focus back; an outside click keeps its own target. */
  function closeFilters() {
    setFiltersOpen(false);
    filtersTriggerRef.current?.focus();
  }

  // A non-modal popover: focus moves in on open, and a press anywhere outside
  // the panel and its trigger closes it.
  useEffect(() => {
    if (!filtersOpen) return;
    filtersHeadingRef.current?.focus();
    function onPointerDown(event: PointerEvent) {
      if (pointerInFilters.current) {
        pointerInFilters.current = false;
        return;
      }
      if (filtersTriggerRef.current?.contains(event.target as Node)) return;
      setFiltersOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [filtersOpen]);

  // A selected conversation should show even if the current filters would hide
  // it (e.g. when opened via a deep link outside the default date range).
  const selected = conversations.find((c) => c.id === selectedId) ?? null;

  const patchFilters = (patch: Partial<InboxFilters>) => setFilters((current) => ({ ...current, ...patch }));
  /** Keeps an edited row in the list even when it no longer matches the filters, so Undo has its row. */
  const applyTriage = useCallback((rows: Pick<Conversation, "id" | "triage">[]) => {
    const next = new Map(rows.map((row) => [row.id, row.triage]));
    setConversations((current) =>
      current.map((row) => (next.has(row.id) ? { ...row, triage: next.get(row.id) } : row)),
    );
    setTargetsVersion((version) => version + 1);
  }, []);
  // A row read before the columns existed says nothing about triage.
  const triageOn = conversations.every((row) => row.triage);
  const pickedRows = picked ? visibleConversations.filter((row) => picked.includes(row.id)) : [];
  function togglePicked(id: string) {
    if (!picked) return;
    if (picked.includes(id)) setPicked(picked.filter((row) => row !== id));
    else if (pickedRows.length >= MAX_PICKED) toast.info(`Select up to ${MAX_PICKED} conversations at a time.`);
    else setPicked([...picked, id]);
  }

  async function toggleLegalHold(conversationId: string, next: boolean) {
    // Optimistic, then reconciled: the sweep runs nightly, so a stale flag for
    // the duration of a failed request is recoverable, and the revert on error
    // keeps the rail honest.
    setLegalHoldPending(true);
    setConversations((current) =>
      current.map((c) => (c.id === conversationId ? { ...c, legalHold: next } : c)),
    );
    try {
      await setConversationLegalHoldAction(conversationId, next);
      toast.success(next ? "Legal hold placed" : "Legal hold released");
    } catch {
      setConversations((current) =>
        current.map((c) => (c.id === conversationId ? { ...c, legalHold: !next } : c)),
      );
      toast.error("Could not update the legal hold. Try again.");
    } finally {
      setLegalHoldPending(false);
    }
  }

  /** Placing a hold only protects; releasing one re-arms a deletion, so it asks first. */
  function requestLegalHoldChange(conversation: InboxConversation) {
    if (!conversation.legalHold) {
      void toggleLegalHold(conversation.id, true);
      return;
    }
    confirmDelete({
      title: "Release legal hold?",
      description:
        "This conversation goes back on the deletion schedule. The next retention sweep deletes it if it is older than the retention period.",
      confirmLabel: "Release legal hold",
      onConfirm: () => toggleLegalHold(conversation.id, false),
    });
  }
  // Only the user's own dismissal animates. Switching conversation replaces the
  // whole pane, so animating that exit would delay content the user asked for.
  const { exiting: detailsExiting, beginExit: closeDetails } = useExitTransition(
    () => setDetailsOpen(false),
    200,
  );

  /** The sheet's own dismissal: focus goes back to the button that opened it. */
  function dismissDetails() {
    closeDetails();
    detailsButtonRef.current?.focus();
  }

  useEffect(() => {
    if (detailsOpen) detailsHeadingRef.current?.focus();
  }, [detailsOpen]);

  useEffect(() => {
    if (selectedId && focusThreadOnSelect.current) {
      focusThreadOnSelect.current = false;
      threadHeadingRef.current?.focus();
    }
    if (!selectedId && restoreRowId.current) {
      const id = restoreRowId.current;
      restoreRowId.current = null;
      document
        .querySelector<HTMLElement>(`[data-conversation-row="${CSS.escape(id)}"]`)
        ?.focus();
    }
  }, [selectedId]);

  async function loadConversation(id: string) {
    const generation = ++reviewGeneration.current;
    selectedIdRef.current = id;
    setSelectedId(id);
    setMissing(false);
    // The open conversation lives in the address bar, so a reload or a copied
    // link lands on it. replaceState, not the router: page.tsx reads the same
    // param, and a navigation would refetch the page to learn nothing new.
    replaceConversationParam(id);
    setDetailsOpen(false);
    setMessages(null);
    setReactions([]);
    setTranscriptError(false);
    setLinks([]);
    setVerdicts([]);
    setReviews([]);
    setSummary(null);
    setOperator(null);
    try {
      const review = await getInboxConversationReviewAction(id);
      if (generation !== reviewGeneration.current) return;
      applyReview(review);
    } catch {
      if (generation !== reviewGeneration.current) return;
      setTranscriptError(true);
    }
  }

  /** Shows a fetched review: the transcript and what hangs off it. */
  function applyReview(
    review: Awaited<ReturnType<typeof getInboxConversationReviewAction>>,
  ) {
    setMessages(review.messages);
    setReactions(review.reactions);
    setLinks(review.improvementLinks);
    setVerdicts(review.answerVerdicts);
    setReviews(review.reviews);
    setSummary(review.summary);
    if (review.triage) applyTriage([{ id: selectedIdRef.current!, triage: review.triage }]);
  }

  function select(conversation: InboxConversation) {
    // Only where selecting hides the list; at `lg` the row keeps focus.
    focusThreadOnSelect.current = !window.matchMedia(LG_QUERY).matches;
    void loadConversation(conversation.id);
  }

  // Load the transcript once when arriving via a deep link. selectedId is
  // already seeded from the URL, so this only fetches (state is set in the
  // async callbacks, which is the sanctioned effect pattern).
  useEffect(() => {
    if (!initialId) return;
    const generation = ++reviewGeneration.current;
    let cancelled = false;
    getInboxConversationReviewAction(initialId).then((review) => {
      if (cancelled || generation !== reviewGeneration.current) return;
      applyReview(review);
    }).catch(() => {
      if (cancelled || generation !== reviewGeneration.current) return;
      setTranscriptError(true);
    });
    return () => {
      cancelled = true;
    };
    // Runs once on mount for the deep-linked conversation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function refreshLinks() {
    if (!selectedId) return;
    try {
      // Together, and applied together: two independent reads, and failing one
      // of them must not leave the pane showing a refreshed half beside a stale
      // one — which is what the comment below has always claimed.
      const [links, reviews] = await Promise.all([
        listConversationImprovementLinksAction(selectedId),
        listConversationReviewsAction(selectedId),
      ]);
      setLinks(links);
      setReviews(reviews);
    } catch {
      // The stale chips stay; the toast says they may be behind.
      toast.error("Could not refresh the improvement links. Reload to see them.");
    }
  }

  async function setFeedback(messageId: string, reaction: FeedbackReactionId | null) {
    const before = messages?.find((m) => m.id === messageId);
    const feedback = feedbackReactionScore(reaction);
    setMessages(
      (prev) =>
        prev?.map((m) =>
          m.id === messageId ? { ...m, feedback, feedbackReaction: reaction } : m
        ) ?? prev
    );
    try {
      await setMessageFeedbackAction(messageId, feedback, reaction);
    } catch {
      if (before) {
        setMessages(
          (prev) =>
            prev?.map((m) =>
              m.id === messageId
                ? { ...m, feedback: before.feedback, feedbackReaction: before.feedbackReaction }
                : m
            ) ?? prev
        );
      }
      toast.error("Could not save the feedback. Try again.");
    }
  }

  /**
   * The two filtered exports. `json` is the reference-parity export (#561):
   * 29-field Conversation records with their full transcripts and a serialized
   * `AgenticTrace` per message, assembled server-side because the transcripts
   * are not loaded in the browser and the reasoning gate has to be enforced
   * rather than requested. `csv` is the flat conversation list: one row per
   * Conversation, no transcripts.
   */
  async function exportFiltered(kind: "csv" | "json") {
    setExporting(true);
    try {
      const query = await withRowFilters(inboxQueryFromFilters({ ...filters, search }, {}, currentUserId), filters);
      let result: { truncated: boolean; limit: number };
      if (kind === "json") {
        const json = await exportInboxConversationsAction(query);
        downloadFile(
          JSON.stringify(json.rows, null, 2),
          "application/json",
          "conversations.json"
        );
        result = json;
      } else {
        const csv = await exportInboxSummariesAction(query);
        downloadFile(
          conversationSummaryCsv(csv.conversations, triageOptions),
          "text/csv",
          "conversations.csv"
        );
        result = csv;
      }
      if (result.truncated) {
        toast.warning(
          `Exported the first ${result.limit} matching conversations. Narrow the filters to export another window.`
        );
      }
    } catch {
      toast.error("Export failed, please try again.");
    } finally {
      setExporting(false);
    }
  }

  /**
   * PDF export of the open transcript (#561). The browser's own print pipeline
   * does the rendering, which is what makes a long transcript paginate instead of
   * being cut off; a hidden iframe keeps the Inbox on screen behind the dialog.
   */
  function printTranscript() {
    if (!selected || !messages) return;
    const frame = document.createElement("iframe");
    frame.setAttribute("aria-hidden", "true");
    frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
    document.body.appendChild(frame);
    // afterprint is the normal cleanup. The timer is the net for a browser that
    // never fires it, long enough that nobody is still in the dialog.
    const fallback = window.setTimeout(() => frame.remove(), 10 * 60_000);
    const cleanup = () => {
      window.clearTimeout(fallback);
      frame.remove();
    };
    try {
      const doc = frame.contentDocument;
      const win = frame.contentWindow;
      if (!doc || !win) throw new Error("No print frame");
      doc.open();
      doc.write(transcriptDocument({ conversation: selected, messages }));
      doc.close();
      // The frame must outlive print(), the dialog is modal but asynchronous,
      // and removing the frame while it is open cancels the job.
      win.addEventListener("afterprint", cleanup);
      win.focus();
      win.print();
    } catch {
      cleanup();
      toast.error("Could not open the print view. Try again.");
    }
  }

  const meta = selected?.metadata;
  const byEmail = meta?.origin === "email";
  const emailOf = (message: StoredMessage) =>
    byEmail && (
      <EmailPart
        view="message"
        message={message}
        emails={emails}
        mine={canOperate && operator?.state === "held" && operator.memberId === currentUserId}
        onRead={setEmails}
      />
    );
  const studyReplies = useMemo(
    () => (messages ?? []).map((message) => message.content as ChatReplyPart[]),
    [messages],
  );

  return (
    <StudyProvider replies={studyReplies}>
    <div className="flex h-full flex-col">
      {/* The breadcrumb is the visible title; the heading stays for screen
          readers, and the controls live in the top bar beside it. */}
      <h1 className="sr-only" data-testid="inbox-heading">
        Inbox
      </h1>
      <SlotPortal id={TOP_BAR_SLOT}>
        <div className="flex items-center gap-2">
          <SearchField
            className="w-28 sm:w-40 xl:w-56"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search conversations…"
            aria-label="Search conversations"
          />
          <div role="group" aria-label="Date range" className="flex shrink-0 items-center gap-2">
            <DateField
              value={filters.from}
              onChange={(from) => setFilters((current) => ({ ...current, from }))}
              label="From date"
              compact
            />
            <span aria-hidden="true" className="text-muted-foreground">–</span>
            <DateField
              value={filters.to}
              onChange={(to) => setFilters((current) => ({ ...current, to }))}
              label="To date"
              compact
            />
          </div>
          <Button
            size="sm"
            ref={filtersTriggerRef}
            variant="outline"
            aria-label="Filters"
            aria-expanded={filtersOpen}
            aria-controls={filtersOpen ? filtersPanelId : undefined}
            onClick={toggleFilters}
          >
            <ListFilter className="size-4" />{" "}
            <span className="hidden lg:inline">Filters</span>
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  size="sm"
                  variant="outline"
                  aria-label={exporting ? "Exporting…" : "Exports"}
                />
              }
              disabled={exporting}
            >
              <Download className="size-4" />{" "}
              <span className="hidden lg:inline">
                <RollInText text={exporting ? "Exporting…" : "Exports"} />
              </span>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                onClick={() => void exportFiltered("csv")}
                disabled={exporting}
              >
                Export filtered CSV
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => void exportFiltered("json")}
                disabled={exporting}
              >
                {exporting
                  ? "Preparing export…"
                  : "Export filtered JSON with transcripts"}
              </DropdownMenuItem>
              {selected && (
                <DropdownMenuItem onClick={printTranscript} disabled={!messages}>
                  Export this transcript as PDF
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {/* Filters panel */}
        {filtersOpen && (
          <div
            id={filtersPanelId}
            role="dialog"
            aria-labelledby={`${filtersPanelId}-title`}
            onPointerDown={() => {
              pointerInFilters.current = true;
            }}
            onKeyDown={(event) => {
              // Only a key pressed in the panel itself: an Escape inside an
              // open Select or date popup closes that popup, not the panel.
              if (
                event.key === "Escape" &&
                event.currentTarget.contains(event.target as Node)
              ) {
                event.stopPropagation();
                closeFilters();
              }
            }}
            className="absolute top-full right-4 left-4 z-30 max-h-[70vh] overflow-y-auto overscroll-contain rounded-xl border bg-popover p-5 shadow-strong sm:right-6 sm:left-auto sm:w-96"
          >
            <div className="mb-4 flex items-center justify-between">
              <h2
                id={`${filtersPanelId}-title`}
                ref={filtersHeadingRef}
                tabIndex={-1}
                className="text-base font-semibold outline-none"
              >
                Filters
              </h2>
              <Button
                variant="ghost"
                size="sm"
                type="button"
                onClick={closeFilters}
                className="flex"
              >
                <X aria-hidden="true" className="size-4" /> Close
              </Button>
            </div>

            <div className="space-y-4">
              {loadingFacets && (
                <p className="text-muted-foreground text-xs">
                  Loading all filter choices…
                </p>
              )}
              <p className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
                User information
              </p>
              <label className="block">
                <span className="mb-1.5 block text-sm font-medium">User Info</span>
                <div className="relative">
                  <Search className="text-muted-foreground absolute top-1/2 left-3 size-4 -translate-y-1/2" />
                  <input
                    name="user-info"
                    autoComplete="off"
                    data-text-completion="off"
                    value={filters.userInfo}
                    onChange={(e) =>
                      setFilters({ ...filters, userInfo: e.target.value })
                    }
                    placeholder="Type user info"
                    className={`${FIELD_CLASS} pl-9`}
                  />
                </div>
              </label>
              <FilterSelect
                label="Locations"
                value={filters.location}
                placeholder="All locations"
                options={options.locations.map((v) => ({ value: v, label: v }))}
                onChange={(location) => setFilters({ ...filters, location })}
                allowCustom
              />
              <FilterSelect
                label="Cities"
                value={filters.city}
                placeholder="All cities"
                options={options.cities.map((v) => ({ value: v, label: v }))}
                onChange={(city) => setFilters({ ...filters, city })}
                allowCustom
              />
              <FilterSelect
                label="Roles"
                value={filters.role}
                placeholder="All roles"
                options={options.roles.map((v) => ({ value: v, label: v }))}
                onChange={(role) => setFilters({ ...filters, role })}
                allowCustom
              />

              <p className="text-muted-foreground pt-2 text-xs font-medium tracking-wide uppercase">
                Conversation
              </p>
              <FilterSelect
                label="Assistants"
                value={filters.assistantId}
                placeholder="All assistants"
                options={assistants.map((a) => ({ value: a.id, label: a.title }))}
                onChange={(assistantId) => setFilters({ ...filters, assistantId })}
              />
              <FilterSelect
                label="Languages"
                value={filters.language}
                placeholder="All languages"
                options={options.languages.map((v) => ({ value: v, label: v }))}
                onChange={(language) => setFilters({ ...filters, language })}
                allowCustom
              />
              <FilterSelect
                label="Workflows"
                value={filters.workflow}
                placeholder="All workflows"
                options={options.workflows.map((v) => ({ value: v, label: v }))}
                onChange={(workflow) => setFilters({ ...filters, workflow })}
                allowCustom
              />
              <label className="block">
                <span className="mb-1 block text-sm font-medium">Conversation IDs</span>
                <span className="text-muted-foreground mb-1.5 block text-xs">
                  Separate IDs with commas or spaces.
                </span>
                <input
                  name="conversation-ids"
                  autoComplete="off"
                  data-text-completion="off"
                  spellCheck={false}
                  value={filters.conversationIds}
                  onChange={(e) =>
                    setFilters({ ...filters, conversationIds: e.target.value })
                  }
                  placeholder="Paste IDs…"
                  className={FIELD_CLASS}
                />
              </label>

              <p className="text-muted-foreground pt-2 text-xs font-medium tracking-wide uppercase">
                Feedback &amp; escalation
              </p>
              <FilterSelect
                label="Feedback"
                value={filters.feedback}
                placeholder="All feedback"
                options={[
                  { value: "up", label: "Positive 🎉" },
                  { value: "neutral", label: "Neutral 😶‍🌫️" },
                  { value: "down", label: "Negative 🤬" },
                ]}
                onChange={(feedback) =>
                  setFilters({ ...filters, feedback: feedback as InboxFilters["feedback"] })
                }
              />
              <FilterSelect
                label="Escalation"
                value={filters.escalation}
                placeholder="All escalations"
                options={[
                  { value: "escalated", label: "Escalated" },
                  { value: "not_escalated", label: "Not escalated" },
                ]}
                onChange={(escalation) =>
                  setFilters({
                    ...filters,
                    escalation: escalation as InboxFilters["escalation"],
                  })
                }
              />
              {triageOn && (
                <TriageFilterFields
                  filters={filters}
                  onChange={patchFilters}
                  options={triageOptions}
                  available={triageAvailable}
                  viewerId={currentUserId}
                />
              )}
              <FilterSelect label="Answer moderation" value={filters.answerModeration} placeholder="Any" options={[{ value: "flagged", label: "Flagged answers" }]} onChange={value => setFilters({ ...filters, answerModeration: value === "flagged" ? "flagged" : "" })} />
              {!moderationAvailable && <p className="text-muted-foreground text-xs">This filter isn&apos;t available yet. Try again in a few minutes.</p>}
              <FilterSelect
                label="Human review"
                value={filters.review}
                placeholder="Any"
                options={[{ value: "pending", label: "Pending reviews" }]}
                onChange={(review) =>
                  setFilters({ ...filters, review: review as InboxFilters["review"] })
                }
              />
              <FilterSelect
                label="Response target"
                value={filters.target}
                placeholder="Any"
                options={[{ value: "late", label: "Late" }]}
                onChange={(target) =>
                  setFilters({ ...filters, target: target as InboxFilters["target"] })
                }
              />
              <FilterSelect
                label="Staff conversations"
                value={filters.staff}
                placeholder="Hidden (default)"
                options={[
                  { value: "include", label: "Include staff" },
                  { value: "only", label: "Staff only" },
                ]}
                onChange={(staff) =>
                  setFilters({ ...filters, staff: staff as InboxFilters["staff"] })
                }
              />
              <div className="flex justify-end pt-1">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setFilters(defaultInboxFilters())}
                >
                  Reset filters
                </Button>
              </div>
            </div>
          </div>
        )}
      </SlotPortal>

      <div className="flex min-h-0 flex-1 border-t">
        {/* Conversation log. Three panes need ~1100px to all be usable; below
            `lg` the list and the thread take turns owning the screen, the way
            a phone mail client does, picking a conversation swaps to it and
            "All conversations" comes back. */}
        <aside
          aria-label="Conversations"
          aria-busy={loadingList}
          className={`touch-scroll-clearance w-full shrink-0 flex-col overflow-y-auto border-r lg:flex lg:w-72 ${
            selected || missing ? "hidden" : "flex"
          }`}
        >
          <div className="flex items-center gap-2 px-4 py-3">
            <h2 className="text-sm font-medium">Conversation log</h2>
            {/* The loaded window, not the total: "+" says more pages exist. */}
            <span className="text-muted-foreground text-sm">
              <RollingNumber value={conversations.length} />
              {nextCursor ? "+" : ""}
            </span>
          </div>
          <p role="status" aria-live="polite" className="sr-only">
            {loadingList
              ? "Loading conversations…"
              : `${conversations.length}${nextCursor ? " or more" : ""} ${
                  conversations.length === 1 ? "conversation" : "conversations"
                }`}
          </p>
          <ResponseTargetReader
            conversationIds={conversations.map((row) => row.id)}
            version={targetsVersion}
            onRead={setTargets}
          />
          <WaitingQueue
            currentUserId={currentUserId}
            onSelect={(id) => {
              focusThreadOnSelect.current = !window.matchMedia(LG_QUERY).matches;
              void loadConversation(id);
            }}
          />
          <p className="text-muted-foreground px-4 pb-2 text-xs">
            {ignoresDefaultDates(filters) ? "Open conversations from any date" : "Latest activity first"}
          </p>
          {!loadingList && conversations.length === 0 && (
            <EmptyState
              size="sm"
              title={filtersChanged ? "No matching conversations" : "No conversations in the last 30 days"}
              icon={<MessageSquareDashed size={24} />}

              action={filtersChanged ? <Button variant="outline" size="sm" onClick={() => { setSearch(""); setFilters(defaultInboxFilters()); }}>Reset filters</Button> : undefined}
            />
          )}
          <ThreadListControls value={threadView} onChange={setThreadView} />
          {triageOn && (
            <TriageToggles
              filters={filters}
              onChange={patchFilters}
              selecting={picked !== null}
              onSelecting={canEdit ? (selecting) => setPicked(selecting ? [] : null) : undefined}
            />
          )}
          {picked && (
            <TriageBulkBar
              selected={pickedRows}
              options={triageOptions}
              onOptions={setTriageOptions}
              onChanged={applyTriage}
              onClear={() => setPicked([])}
              currentUserId={currentUserId}
              canCreateLabels={canCreateLabels}
            />
          )}
          {!loadingList && conversations.length > 0 && visibleConversations.length === 0 && <p className="px-4 py-3 text-sm text-muted-foreground">No {threadView} conversations in this loaded window.</p>}
          {/* A block, not the aside's flex column: a swipe row clips its own
              overflow, so as a flex item it shrinks to nothing in a long list
              instead of making the list scroll. */}
          <div className="shrink-0">
          {visibleConversations.map((c, index) => {
            const clocks = targets.rows.filter((target) => target.conversationId === c.id && !target.doneAt);
            const row = (
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold">
                  <RollInText text={subjectName(c)} />
                </span>
                <span className="text-muted-foreground block truncate text-xs">
                  {c.metadata.origin === "email" && <EmailPart view="mark" />}
                  <RollInText text={c.title || "Untitled conversation"} />
                </span>
                {/* The assistant spoke first and nobody answered, a nudge, not a
                    conversation. Marked so the queue isn't padded with these. */}
                {c.notificationOnly && (
                  <span className="text-muted-foreground mt-1 mr-1 inline-block max-w-full truncate rounded-full border border-dashed px-2 py-0.5 text-2xs font-medium">
                    Notification only
                  </span>
                )}
                {c.collectionName && (
                  <span className="mt-1 inline-block max-w-full truncate rounded-full border px-2 py-0.5 text-2xs font-medium">
                    <RollInText text={c.collectionName} />
                  </span>
                )}
                {clocks.length > 0 && <ResponseTargetChip targets={clocks} now={targets.now} />}
                {c.triage && hasTriageLine(c.triage) && <TriageBadges triage={c.triage} options={triageOptions} />}
                <span className="text-muted-foreground mt-1 block text-xs">
                  <RollInText text={dates.day(c.updatedAt)} />
                </span>
              </span>
            );
            return (
            <RollRow key={c.id} index={index}>
            <ThreadRow target={{ kind: "inbox", id: c.id }} label={c.title || subjectName(c)} href={conversationHref(c.id)} height={`calc(var(--row-inbox) + ${(c.notificationOnly ? 20 : 0) + (c.collectionName ? 20 : 0) + (hasTriageLine(c.triage) ? 20 : 0) + (clocks.length > 0 ? 24 : 0)}px)`} disabled={picked !== null} dimmed={false} canDelete={!c.legalHold} onDeleted={() => {
              setConversations(current => current.filter(row => row.id !== c.id));
              if (selectedId === c.id) { setSelectedId(null); replaceConversationParam(null); }
            }}>
            {picked ? (
              // Not a checkbox inside the link: while selecting, the row is its box.
              <label className="hover:bg-muted/50 flex h-full w-full cursor-pointer gap-3 border-b py-3 pr-8 pl-4 text-left transition-colors">
                <span className="flex size-9 shrink-0 items-center justify-center">
                  <Checkbox checked={picked.includes(c.id)} onCheckedChange={() => togglePicked(c.id)} />
                </span>
                {row}
              </label>
            ) : (
            // A link, so Cmd/Ctrl/middle-click opens the conversation in a new
            // tab; a plain click selects it in place.
            <a
              href={conversationHref(c.id)}
              data-conversation-row={c.id}
              aria-current={selectedId === c.id ? "page" : undefined}
              onClick={(event) => {
                if (!isPlainClick(event)) return;
                event.preventDefault();
                select(c);
              }}
              className={`focus-visible:ring-ring flex gap-3 border-b px-4 py-3 text-left transition-colors [contain-intrinsic-size:auto_96px] [content-visibility:auto] focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset ${
                selectedId === c.id ? "bg-primary/5 dark:bg-primary/25" : "hover:bg-muted/50"
              }`}
            >
              <span className="bg-primary/10 text-primary flex size-9 shrink-0 items-center justify-center rounded-full text-xs font-semibold">
                {subjectInitials(c)}
              </span>
              {row}
            </a>
            )}
            </ThreadRow>
            </RollRow>
            );
          })}
          </div>
          {nextCursor && (
            <Button
              size="sm"
              variant="ghost"
              className="m-3"
              disabled={loadingList}
              onClick={() => void loadMore()}
            >
              <RollInText text={loadingList ? "Loading…" : "Load more"} />
            </Button>
          )}
        </aside>

        {/* Thread */}
        <section
          aria-label="Transcript"
          className={`touch-scroll-clearance min-w-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6 lg:block ${
            selected || missing ? "block" : "hidden"
          }`}
        >
          {missing && (
            <ConversationUnavailable
              onBack={() => {
                setMissing(false);
                replaceConversationParam(null);
              }}
            />
          )}
          {!selected && !missing && (
            <EmptyState className="h-full justify-center" icon={<MessageSquareDashed size={24} />} title="Select a conversation"  />
          )}

          {selected && (
            <div className="space-y-4">
              {/* The two panes the layout drops below `lg`/`xl` need a way
                  back in. Each button disappears exactly where its pane
                  rejoins the flow. */}
              <div className="flex items-center gap-2 xl:hidden">
                <Button
                  variant="outline"
                  size="sm"
                  className="lg:hidden"
                  onClick={() => {
                    restoreRowId.current = selectedId;
                    setSelectedId(null);
                    replaceConversationParam(null);
                  }}
                >
                  <ChevronLeft className="size-4" /> All conversations
                </Button>
                <Button
                  ref={detailsButtonRef}
                  variant="outline"
                  size="sm"
                  className="ml-auto"
                  aria-expanded={detailsOpen}
                  aria-label={
                    noteCount > 0
                      ? `Details, ${noteCount} internal ${noteCount === 1 ? "note" : "notes"}`
                      : undefined
                  }
                  onClick={() => setDetailsOpen(true)}
                >
                  <Info className="size-4" /> Details
                  {noteCount > 0 && (
                    <Badge>
                      <RollingNumber value={noteCount} />
                    </Badge>
                  )}
                </Button>
              </div>

              <div className="flex items-center gap-3 rounded-xl border px-4 py-3">
                <span className="bg-primary/10 text-primary flex size-10 shrink-0 items-center justify-center rounded-full text-sm font-semibold">
                  {subjectInitials(selected)}
                </span>
                <div className="min-w-0 flex-1">
                  <h2
                    ref={threadHeadingRef}
                    tabIndex={-1}
                    className="text-base font-semibold truncate outline-none"
                  >
                    {subjectName(selected)}
                  </h2>
                  <p className={`text-muted-foreground text-sm ${byEmail ? "[overflow-wrap:anywhere]" : "truncate"}`}>
                    {byEmail ? (
                      <EmailPart
                        key={`email-${selected.id}`}
                        view="sender"
                        conversationId={selected.id}
                        messageCount={messages?.length ?? 0}
                        emails={emails}
                        onRead={setEmails}
                      />
                    ) : (
                      selected.metadata.userEmail ?? selected.subjectId
                    )}
                    {selected.metadata.userRole ? ` • ${selected.metadata.userRole}` : ""}
                  </p>
                </div>
                <ContactLink key={`contact-${selected.id}`} conversationId={selected.id} />
                <PresenceFaces conversationId={selected.id} />
                {/* A full UUID does not fit beside a name on a phone; the
                    Details pane carries it there. */}
                <Badge
                  variant="outline"
                  translate="no"
                  title={selected.id}
                  className="hidden max-w-[40%] font-mono sm:inline-flex"
                >
                  <span className="truncate">ID {selected.id}</span>
                </Badge>
                <CopyConversationLink href={conversationHref(selected.id)} />
              </div>

              {selected.triage && selected.assistantId && (
                <TriageBar
                  key={`triage-${selected.id}`}
                  conversation={{ id: selected.id, assistantId: selected.assistantId }}
                  triage={selected.triage}
                  operator={operator}
                  options={triageOptions}
                  onOptions={setTriageOptions}
                  onChanged={applyTriage}
                  currentUserId={currentUserId}
                  canEdit={canEdit}
                  canCreateLabels={canCreateLabels}
                />
              )}

              <p className="text-muted-foreground text-xs font-medium">
                <RollingNumber value={selected.messageCount} />{" "}
                {selected.messageCount === 1 ? "message" : "messages"} •{" "}
                {dates.day(selected.createdAt)}{" "}
                <span className="ml-1 inline-block h-px w-40 translate-y-[-3px] bg-current opacity-30" />
              </p>

              {messages === null && !transcriptError && (
                <p role="status" className="text-muted-foreground animate-pulse text-sm">
                  Loading messages…
                </p>
              )}

              {transcriptError && (
                <div role="alert" className="flex flex-col items-start gap-2 rounded-xl border border-dashed px-4 py-3 text-sm">
                  <p className="font-medium">Could not load this conversation</p>
                  <p className="text-muted-foreground">
                    Check your connection, then try again.
                  </p>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void loadConversation(selected.id)}
                  >
                    Retry
                  </Button>
                </div>
              )}

              <ConversationOverview
                key={`overview-${selected.id}`}
                conversationId={selected.id}
                messages={messages}
                initialSummary={summary}
                canSummarize={canEdit}
                canCreateTasks={canCreateTasks}
              />

              {messages !== null && selected.messagesDeletedThrough && (
                <p
                  role="note"
                  className="text-muted-foreground rounded-xl border border-dashed px-4 py-3 text-center text-sm"
                >
                  Earlier messages were deleted by this organization&apos;s data retention
                  policy.
                </p>
              )}

              {messages?.length === 0 && !selected.messagesDeletedThrough && (
                <EmptyState
                  size="sm"
                  title="No messages"
                  icon={<MessageSquareDashed size={24} />}

                />
              )}

              {/* The transcript's renderers are lazy chunks. Without a boundary
                  here the first one to load suspends the whole route, which
                  hides the Inbox and drops keyboard focus. */}
              <Suspense
                fallback={
                  <p role="status" className="text-muted-foreground animate-pulse text-sm">
                    Loading messages…
                  </p>
                }
              >
              {messages?.map((m) => {
                if (m.role === "system") {
                  // A line about the Conversation itself (#1082).
                  return (
                    <p key={m.id} role="status" className="text-muted-foreground text-center text-xs">
                      {messageText(m.content)} · {formatTime(m.createdAt)}
                    </p>
                  );
                }
                if (m.role === "operator") {
                  // A Member's reply to the Visitor: on the answer side, with
                  // their name, and none of an AI answer's review tools.
                  return (
                    <div key={m.id} className="space-y-1 pl-10">
                      <p className="text-muted-foreground text-xs font-medium">
                        {m.authorName ?? "Operator"} · Operator
                      </p>
                      <div className="bg-muted max-w-[75%] rounded-2xl rounded-tl-sm px-4 py-2.5 text-sm leading-relaxed [overflow-wrap:anywhere] whitespace-pre-wrap">
                        {messageText(m.content)}
                      </div>
                      <MessageTime iso={m.createdAt} />
                      {emailOf(m)}
                    </div>
                  );
                }
                if (m.role === "user") {
                  // Visitor messages sit on the right, assistant replies on the
                  // left, the convention every messaging app trains readers on.
                  return (
                    <div
                      key={m.id}
                      className="flex flex-row-reverse items-start gap-2.5 [contain-intrinsic-size:auto_64px] [content-visibility:auto]"
                    >
                      <span className="bg-primary/10 text-primary flex size-8 shrink-0 items-center justify-center rounded-full text-2xs font-semibold">
                        {subjectInitials(selected)}
                      </span>
                      <div className="flex min-w-0 flex-1 flex-col items-end">
                        <div className="bg-primary text-primary-foreground max-w-[75%] rounded-2xl rounded-tr-sm px-4 py-2.5 text-sm leading-relaxed [overflow-wrap:anywhere] whitespace-pre-wrap">
                          {messageText(m.content)}
                        </div>
                        {emailOf(m)}
                        <ReactionRecord reactions={reactions.filter((reaction) => reaction.messageId === m.id)} />
                    <MessageTime iso={m.createdAt} />
                      </div>
                    </div>
                  );
                }
                // How this answer was reached, replayed from the persisted
                // Thinking Steps through the same panel the live chat renders.
                const trace = visibleTraceSteps(m.trace, { canViewReasoning });
                return (
                  <div key={m.id} className="space-y-2 pl-10">
                    {m.flowName && (
                      <WorkflowMarker
                        icon={<CirclePlay className="size-3.5 text-emerald-500" />}
                      >
                        Workflow triggered: {m.flowName}
                      </WorkflowMarker>
                    )}
                    {/* Off-screen turns skip layout and paint. Only the content:
                        containment clips overflow, and the reaction menu in the
                        row below opens outside its box. The side padding keeps
                        a child's focus ring inside the clip. */}
                    <div className="-mx-1 space-y-2 px-1 [contain-intrinsic-size:auto_120px] [content-visibility:auto]">
                      {trace && (
                        <ThinkingPanel
                          steps={trace.steps}
                          phase="done"
                          searchCount={trace.searchCount}
                          active={false}
                          summaryLabel={storedTraceLabel(trace)}
                          note={traceNote(trace)}
                        />
                      )}
                      {trace?.preflight && <PreflightRecordPanel record={trace.preflight} />}
                      {(m.content as ChatReplyPart[]).map((part, i) => (
                        part.type === "wait"
                          ? <WaitMarker key={i} part={part} pendingWait={meta?.pendingWait} messages={messages ?? []} />
                          : <MessagePart key={i} part={part} />
                      ))}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      {canEdit && (
                        <Button
                          variant="primary"
                          size="sm"
                          type="button"
                          onClick={(event) => {
                            improveTrigger.current = event.currentTarget;
                            setImproveMessageId(m.id);
                          }}
                        >
                          <WandSparkles aria-hidden="true" className="size-3.5" /> Improve answer
                        </Button>
                      )}
                      {(m.content as ChatReplyPart[]).some(
                        (p) => p.type === "text" && p.action === "refusal"
                      ) && (
                        <span className="inline-flex items-center gap-1.5 rounded-md border border-amber-400 px-2 py-1 text-xs font-medium text-amber-700 dark:border-amber-600 dark:text-amber-400">
                          <ShieldAlert className="size-3.5" /> Refusal
                        </span>
                      )}
                      {m.trace?.guardrails?.map((hit) => (
                        <span
                          key={`guardrail-${hit.target ?? "visitor"}-${hit.id}`}
                          title={[hit.detail, ...(hit.scores ?? []).map(item => `${item.category}: ${(item.score * 100).toFixed(1)}%`)].filter(Boolean).join(" · ")}
                          className="text-muted-foreground inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium"
                        >
                          <ShieldAlert className="size-3.5" />
                          <RollInText text={`${hit.target === "answer" ? "Answer · " : ""}${hit.name}: ${hit.outcome === "unavailable" ? "could not run" : hit.outcome}`} />
                        </span>
                      ))}
                      {m.trace?.piiMasking && (
                        // Counts only: the values are in the transcript above,
                        // and the placeholders were never stored. Where each
                        // value came from is one hover away.
                        <Hint label={piiMaskingOrigins(m.trace.piiMasking.masked)} side="top">
                          <span className="text-muted-foreground inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium">
                            <ShieldCheck className="size-3.5" />
                            {m.trace.piiMasking.name}: masked {piiMaskingSummary(m.trace.piiMasking.masked)}
                          </span>
                        </Hint>
                      )}
                      {terminalBadge(trace?.terminal) && (
                        <span className="text-muted-foreground inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium">
                          {terminalBadge(trace?.terminal)}
                        </span>
                      )}
                      {verdicts
                        .filter((v) => v.messageId === m.id)
                        .map((v) => (
                          <span
                            key={`verdict-${v.messageId}`}
                            title={v.reason}
                            className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium ${
                              v.verdict === "pass"
                                ? "text-emerald-600"
                                : "text-destructive"
                            }`}
                          >
                            {v.verdict === "pass" ? (
                              <ShieldCheck className="size-3.5" />
                            ) : (
                              <ShieldAlert className="size-3.5" />
                            )}
                            {v.verdict === "pass"
                              ? "Verified"
                              : "Failed verification"}
                            {/* The tooltip is pointer-only; this is the same reason, read aloud. */}
                            {v.reason && <span className="sr-only">: {v.reason}</span>}
                          </span>
                        ))}
                      {links
                        .filter((l) => l.messageId === m.id)
                        .map((l) => (
                          <Link
                            key={l.improvementId}
                            href={`/improvements/${l.improvementId}`}
                            className="hover:bg-muted inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium transition-colors"
                          >
                            <span className="font-mono">IMP-{l.seq}</span>
                            <span className="max-w-40 truncate">{l.title}</span>
                            <ExternalLink className="text-muted-foreground size-3" />
                          </Link>
                        ))}
                      <div className="ml-auto flex items-center gap-2">
                        {m.feedbackReaction ? (
                          <span className="inline-flex items-center gap-1.5 rounded-full border px-2 py-1 text-xs">
                            <span aria-hidden>{feedbackReactionById(m.feedbackReaction)?.emoji}</span>
                            <RollInText
                              text={feedbackReactionById(m.feedbackReaction)?.label ?? ""}
                            />
                          </span>
                        ) : m.feedback !== 0 ? (
                          <span className="text-muted-foreground text-xs">
                            {m.feedback === 1 ? "Positive feedback" : "Negative feedback"}
                          </span>
                        ) : null}
                        <EmojiFeedback
                          value={m.feedbackReaction ?? null}
                          onChange={(reaction) => setFeedback(m.id, reaction)}
                        />
                      </div>
                    </div>
                    <ReactionRecord reactions={reactions.filter((reaction) => reaction.messageId === m.id)} />
                    <MessageTime iso={m.createdAt} />
                    {m.flowName && (
                      <WorkflowMarker
                        icon={<SquareCheck className="size-3.5 text-red-400" />}
                      >
                        Workflow ended: {m.flowName}
                      </WorkflowMarker>
                    )}
                  </div>
                );
              })}
              </Suspense>
              <OperatorPanel
                key={selected.id}
                conversationId={selected.id}
                canOperate={canOperate}
                currentUserId={currentUserId}
                onMessages={(incoming) => {
                  setMessages((current) => (current ? mergeById(current, incoming) : current));
                  if (incoming.some((message) => message.role === "operator")) setTargetsVersion((version) => version + 1);
                }}
                onOperator={setOperator}
                byEmail={byEmail}
                emails={emails}
                onConversation={(conversation) => applyTriage([conversation])}
              />
            </div>
          )}
        </section>

        {/* Details, docked as a third column only where all three panes fit
            (`xl`), and reachable everywhere else through the thread's
            "Details" button, which opens this same content as a sheet. */}
        {selected && (
          <aside
            aria-label="Details"
            onKeyDown={
              detailsOpen
                ? (event) => {
                    if (event.key !== "Escape") return;
                    event.stopPropagation();
                    dismissDetails();
                  }
                : undefined
            }
            className={
              detailsOpen
                ? `bg-background fixed inset-y-0 right-0 z-50 w-[22rem] max-w-[88vw] space-y-4 overflow-y-auto overscroll-contain border-l p-4 shadow-strong duration-200 xl:static xl:z-auto xl:w-80 xl:max-w-none xl:shrink-0 xl:animate-none xl:bg-muted/40 xl:shadow-none ${
                    // Leaves toward the edge it arrived from. It used to slide
                    // in from the right and then switch to `hidden`, so the
                    // sheet's exit contradicted its entrance.
                    detailsExiting
                      ? "animate-out slide-out-to-right motion-reduce:animate-none!"
                      : "animate-in slide-in-from-right motion-reduce:animate-none!"
                  }`
                : "bg-muted/40 hidden w-80 shrink-0 space-y-4 overflow-y-auto border-l p-4 xl:block"
            }
          >
            <div className="flex items-center justify-between xl:hidden">
              <h2
                ref={detailsHeadingRef}
                tabIndex={-1}
                className="text-sm font-medium outline-none"
              >
                Conversation
              </h2>
              <Button
                variant="ghost"
                size="icon-sm"
                type="button"
                aria-label="Close details"
                onClick={dismissDetails}
                className="flex"
              >
                <X aria-hidden="true" className="size-4" />
              </Button>
            </div>
            <ConversationNotes
              key={selected.id}
              conversationId={selected.id}
              onCount={setNoteCount}
            />
            <Card size="sm" className="gap-3 p-4">
              <h3 className="text-sm font-medium">Conversation details</h3>
              <DetailRow label="Assistant" value={selected.assistantTitle} />
              <div className="grid grid-cols-2 gap-3">
                <DetailRow
                  label="Timestamp"
                  value={dates.dateTime(selected.createdAt)}
                />
                <DetailRow label="Collection" value={selected.collectionName} />
              </div>
              <DetailRow label="Collection ID" value={selected.collectionId} />
              <DetailRow label="Conversation ID" value={selected.id} />
            </Card>

            <Card size="sm" className="gap-3 p-4">
              <h3 className="text-sm font-medium">Session</h3>
              {selected.subjectType === "sso" && (
                <DetailRow
                  label="Signed-in user"
                  value={meta?.ssoClaimValue ?? selected.subjectId}
                />
              )}
              <DetailRow label="Launch URL" value={meta?.launchUrl} />
              <div className="grid grid-cols-2 gap-3">
                <DetailRow label="IP address" value={meta?.ip} />
                <DetailRow label="OS" value={meta?.os} />
                <DetailRow label="Browser" value={meta?.browser} />
                <DetailRow label="Language" value={meta?.language} />
                <DetailRow label="Location" value={meta?.location} />
                <DetailRow label="City" value={meta?.city} />
                <DetailRow label="Resolution" value={meta?.resolution} />
              </div>
            </Card>

            <Card size="sm" className="gap-3 p-4">
              <h3 className="text-sm font-medium">Escalation</h3>
              <DetailRow
                label="Status"
                value={meta?.escalated ? "Escalated" : "Not escalated"}
              />
              {meta?.escalated && (
                <div className="grid grid-cols-2 gap-3">
                  <DetailRow label="Help desk" value={meta.escalationHelpDesk} />
                  <DetailRow label="Option" value={meta.escalationOption} />
                  {meta.escalationTicket && (
                    <div className="min-w-0">
                      <p className="text-muted-foreground text-xs">Ticket</p>
                      {meta.escalationTicket.url ? (
                        <a
                          href={meta.escalationTicket.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="press-text block truncate text-sm underline"
                          title={meta.escalationTicket.url}
                        >
                          {meta.escalationTicket.number || meta.escalationTicket.id}
                        </a>
                      ) : (
                        <p className="truncate text-sm">
                          {meta.escalationTicket.number || meta.escalationTicket.id}
                        </p>
                      )}
                    </div>
                  )}
                  {/* The Chat summary sent with the escalation (#1081). */}
                  {meta.escalationSummary && (
                    <div className="space-y-1">
                      <p className="text-muted-foreground text-xs font-medium">Summary sent</p>
                      <p className="text-sm leading-relaxed whitespace-pre-wrap">{meta.escalationSummary}</p>
                    </div>
                  )}
                  {/* What the Visitor wrote on a Live operator form (#1083). */}
                  {meta.operatorRequestFields?.map((field) => (
                    <DetailRow key={field.label} label={field.label} value={field.value} />
                  ))}
                  {meta.escalationRecommendedHelpDesk && (
                    <DetailRow
                      label="Recommended"
                      value={`${meta.escalationRecommendedHelpDesk}${meta.escalationFollowedRecommendation ? " (followed)" : " (not followed)"}`}
                    />
                  )}
                </div>
              )}
              {meta?.feedbackText && (
                <div>
                  <p className="text-muted-foreground text-xs">User feedback</p>
                  <p className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{meta.feedbackText}</p>
                </div>
              )}
            </Card>

            <ResponseTargetCard
              targets={targets.rows.filter((target) => target.conversationId === selected.id)}
              now={targets.now}
            />

            {meta?.csatScore !== undefined && (
              <Card size="sm" className="gap-3 p-4">
                <h3 className="font-semibold">Satisfaction</h3>
                <DetailRow label="Rating" value={`${meta.csatScore} of 5`} />
                {meta.csatComment && (
                  <div>
                    <p className="text-muted-foreground text-xs">Comment</p>
                    <p className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{meta.csatComment}</p>
                  </div>
                )}
              </Card>
            )}

            {reviews.length > 0 && (
              <Card size="sm" className="gap-3 p-4">
                <h3 className="text-sm font-medium">Human review</h3>
                {reviews.map((review) => (
                  <div key={review.id} className="space-y-1">
                    <DetailRow
                      label={review.title}
                      value={`${reviewDecisionLabel(review)}${review.decidedAt ? ` · ${dates.dateTime(review.decidedAt)}` : ""}`}
                    />
                    {review.decision && Object.keys(review.decision).length > 0 && (
                      <div className="grid grid-cols-2 gap-3">
                        {review.inputs.map((field) => (
                          <DetailRow
                            key={field.id}
                            label={field.label}
                            value={review.decision?.[field.id] ?? ""}
                          />
                        ))}
                      </div>
                    )}
                    {review.status === "pending" && (
                      <Link
                        href={`/reviews/${review.id}`}
                        className="text-primary text-sm hover:underline"
                      >
                        Open the decision page →
                      </Link>
                    )}
                  </div>
                ))}
              </Card>
            )}

            <Card size="sm" className="gap-3 p-4">
              <h3 className="text-sm font-medium">Retention</h3>
              <div aria-live="polite">
                <DetailRow
                  label="Legal hold"
                  value={
                    selected.legalHold
                      ? "Held: the retention sweep skips this conversation"
                      : "Not held"
                  }
                />
              </div>
              {canManageRetention && (
                <Button
                  variant="outline"
                  size="sm"
                  className="w-fit"
                  disabled={legalHoldPending}
                  onClick={() => requestLegalHoldChange(selected)}
                >
                  <RollInText
                    text={selected.legalHold ? "Release legal hold" : "Place legal hold"}
                  />
                </Button>
              )}
            </Card>
          </aside>
        )}
      </div>

      <ImproveAnswerDialog
        messageId={improveMessageId}
        onClose={() => setImproveMessageId(null)}
        onChanged={refreshLinks}
        returnFocus={improveTrigger}
      />
      {confirmDeleteModal}
    </div>
    </StudyProvider>
  );
}
