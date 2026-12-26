"use client";

import { useState, type ReactNode } from "react";
import {
  ArrowUp,
  ArrowUpDown,
  ArrowUpRight,
  AtSign,
  CalendarDays,
  ChevronDown,
  ChevronUp,
  CirclePlay,
  Columns3,
  Copy,
  CornerDownRight,
  Download,
  Ellipsis,
  Folder,
  GitPullRequest,
  Globe,
  Headset,
  KanbanSquare,
  LayoutGrid,
  List,
  ListFilter,
  MessageCircle,
  MessageSquare,
  Plus,
  Search,
  SlidersHorizontal,
  Smile,
  Sparkles,
  Star,
  Undo2,
  Redo2,
  UserPlus,
  WandSparkles,
} from "lucide-react";
import { TASK_PRIORITY_LABELS, TASK_STATUS_LABELS } from "@agent-hub/core";
import { RollingNumber } from "@/components/motion/rolling-number";
import { StatusBadge } from "@/components/spaceui/status-badge";
import { CieleAiLogo } from "@/components/teammates/ciele-ai-logo";
import { PriorityIcon, ProjectGlyph, TaskStatusIcon } from "@/components/work/work-icons";
import { PREVIEW_SETUP_SECTIONS } from "@/components/home/preview-nav";
import {
  Initials,
  MockButton,
  MockSearch,
  MockSelect,
  MockTabs,
  PersonAvatar,
  PreviewIcon,
} from "@/components/home/preview-ui";
import {
  ASSISTANTS,
  CHAT_MESSAGES,
  CHAT_PEOPLE,
  CHAT_PROMPTS,
  CONTACTS,
  CONVERSATIONS,
  CONVERSATION_DETAILS,
  DASHBOARD_CARDS,
  EVAL_RUNS,
  HELP_DESKS,
  IMPROVEMENT_LANES,
  LIBRARY_TABS,
  LIBRARY_WEBSITES,
  MY_TASK_GROUPS,
  NOTIFICATIONS,
  PROJECTS,
  STATS,
  TASKS,
  TRENDS,
  TREND_BOX,
  chatPerson,
  moveImprovement,
  trendPaths,
  type ChatMessage,
  type GlobalView,
  type PreviewAssistant,
  type PreviewImprovement,
  type PreviewProject,
  type PreviewTask,
  type View,
} from "@/components/home/preview-model";
import { cn } from "@/lib/utils";

/* The pane components for the marketing hero's live console mock. Pure
   renderers over preview-model data; the shell (app-preview.tsx) owns state
   and composes these. The feature pages draw them too, and the phone hero
   shows them at 384px, so each pane lays itself out by the width of its own
   container (PreviewPane), never by the viewport. */

const GUTTER = "min-h-0 flex-1 overflow-hidden px-4 py-4 @2xl:px-6 @2xl:py-5";

/* ---------------------------------------------------------------- */
/* Assistants                                                        */
/* ---------------------------------------------------------------- */

const DOTS =
  "absolute inset-0 bg-[radial-gradient(circle_at_center,rgba(0,0,0,0.05)_1px,transparent_1px)] bg-[length:4px_4px] dark:bg-[radial-gradient(circle_at_center,rgba(255,255,255,0.02)_1px,transparent_1px)]";

function AssistantCard({ title, nickname, description, id, wide }: PreviewAssistant) {
  return (
    <div
      className={cn(
        "bg-card border-alpha-medium relative flex flex-col gap-2 overflow-hidden rounded-xl border p-4",
        wide && "shadow-light @2xl:col-span-2"
      )}
    >
      {wide && <span aria-hidden className={DOTS} />}
      <div className="relative flex items-center justify-between">
        <span className="bg-foreground/5 flex size-8 items-center justify-center rounded-lg dark:bg-white/10">
          <MessageCircle className="text-foreground/70 size-4" />
        </span>
        <span className="flex items-center gap-3">
          <StatusBadge status="online" primaryText="Active" />
          <Ellipsis className="size-4" />
        </span>
      </div>
      <p className="relative text-base font-semibold">
        {title}
        <span className="text-muted-foreground ml-2 text-xs font-normal">{nickname}</span>
      </p>
      <p className="text-muted-foreground relative line-clamp-2 min-h-10 text-sm leading-snug">{description}</p>
      <div className="text-muted-foreground relative mt-1 flex items-center gap-3 text-xs">
        <Copy className="ml-1 size-3.5" />
        <span className="font-mono">{id}</span>
        <span className="bg-foreground/5 rounded-md px-2 py-1 whitespace-nowrap dark:bg-white/10">Updated 17 Jul</span>
      </div>
    </div>
  );
}

function DashboardPane() {
  return (
    <div className={cn(GUTTER, "grid auto-rows-max grid-cols-1 gap-4 @2xl:grid-cols-2")}>
      {DASHBOARD_CARDS.map((card) => (
        <div key={card.title} className="rounded-xl border p-5">
          <p className="flex items-center justify-between gap-3 text-sm font-medium">
            {card.title}
            <ArrowUpRight className="text-muted-foreground size-3.5" />
          </p>
          <p className="mt-2 text-2xl font-medium tabular-nums">{card.value}</p>
          <div className="mt-3 divide-y border-t text-sm">
            {card.rows.map((row) => (
              <p key={row} className="text-muted-foreground truncate py-2">
                {row}
              </p>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function AssistantsPane() {
  return (
    <div className={GUTTER}>
      <div className="flex items-center gap-2">
        <MockSearch className="h-10 min-w-0 flex-1">Search Assistants…</MockSearch>
        <span className="border-alpha-medium bg-alpha-lighter hidden size-10 items-center justify-center rounded-lg border @2xl:flex">
          <ListFilter className="size-4" />
        </span>
        <ViewToggle />
        <MockButton variant="primary">New assistant</MockButton>
      </div>
      <div className="mt-4 grid grid-cols-1 gap-3 @2xl:mt-6 @2xl:grid-cols-3">
        {ASSISTANTS.map((assistant) => (
          <AssistantCard key={assistant.id} {...assistant} />
        ))}
      </div>
    </div>
  );
}

/** Grid or list, with the grid on. */
function ViewToggle() {
  return (
    <span className="hidden items-center gap-1 @2xl:flex">
      <span className="bg-alpha-medium flex size-8 items-center justify-center rounded-lg">
        <LayoutGrid className="size-4" />
      </span>
      <span className="text-muted-foreground flex size-8 items-center justify-center">
        <List className="size-4" />
      </span>
    </span>
  );
}

/* ---------------------------------------------------------------- */
/* Help Desks                                                        */
/* ---------------------------------------------------------------- */

function HelpDesksPane() {
  return (
    <div className={cn(GUTTER, "overview-panels grid auto-rows-max grid-cols-1 gap-4 @2xl:grid-cols-2")}>
      {HELP_DESKS.map((desk) => (
        <div key={desk.name} className="overview-card">
          <div className="overview-card-content min-h-32 p-5">
            <p className="text-muted-foreground text-sm">{desk.description}</p>
          </div>
          <div className="flex items-center gap-3 px-3 pt-3 pb-1">
            <span className="overview-card-icon flex size-9 items-center justify-center rounded-full">
              <Headset strokeWidth={1.5} className="size-4" />
            </span>
            <span className="text-sm font-medium">{desk.name}</span>
            <span className="text-muted-foreground ml-auto flex items-center gap-2 text-xs font-medium">
              Manage desk
              <ArrowUpRight className="size-3.5" />
            </span>
          </div>
        </div>
      ))}
      <div className="overview-card">
        <div className="overview-card-content flex min-h-32 items-center justify-center">
          <Plus strokeWidth={1.5} className="size-5" />
        </div>
        <div className="flex items-center gap-3 px-3 pt-3 pb-1">
          <span className="overview-card-icon flex size-9 items-center justify-center rounded-full">
            <Plus strokeWidth={1.5} className="size-4" />
          </span>
          <span className="text-sm font-medium">Create help desk</span>
          <ArrowUpRight className="text-muted-foreground ml-auto size-3.5" />
        </div>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- */
/* Inbox                                                             */
/* ---------------------------------------------------------------- */

/** A line across the transcript with a Flow's name on it. */
function FlowMarker({ children, ended = false }: { children: ReactNode; ended?: boolean }) {
  return (
    <div className="flex items-center gap-3">
      <span className="bg-border h-px flex-1" />
      <span className="text-muted-foreground flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs">
        <CirclePlay className={cn("size-3.5", ended ? "text-red-500" : "text-emerald-500")} />
        {children}
      </span>
      <span className="bg-border h-px flex-1" />
    </div>
  );
}

function InboxPane() {
  const [open] = CONVERSATIONS;
  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <div className="hidden w-72 shrink-0 flex-col overflow-hidden border-r @3xl:flex">
        <div className="px-4 pt-4">
          <p className="text-sm font-medium">
            Conversation log <span className="text-muted-foreground font-normal">50+</span>
          </p>
          <p className="text-muted-foreground mt-2 text-xs">Latest activity first</p>
        </div>
        <div className="text-muted-foreground flex items-center gap-1 px-3 py-2 text-xs font-medium">
          <span className="bg-muted text-foreground rounded-md px-2 py-1">Active</span>
          <span className="px-2 py-1">Archived</span>
          <span className="px-2 py-1">Flagged</span>
        </div>
        {CONVERSATIONS.map((conversation) => (
          <div
            key={conversation.snippet}
            className={cn("flex shrink-0 gap-3 border-b px-4 py-3", conversation === open && "bg-foreground/10")}
          >
            <Initials>{conversation.initials}</Initials>
            <div className="min-w-0 flex-1 text-xs">
              <p className="truncate text-sm font-medium">{conversation.who}</p>
              <p className="text-muted-foreground mt-0.5 truncate">{conversation.snippet}</p>
              <span className="text-muted-foreground mt-1.5 inline-block rounded-full border px-2 py-px text-2xs">
                {conversation.topic}
              </span>
              <p className="text-muted-foreground mt-1.5">{conversation.date}</p>
            </div>
          </div>
        ))}
      </div>

      <div className="min-w-0 flex-1 space-y-4 overflow-hidden p-4 text-sm @2xl:px-6">
        <div className="flex items-center gap-3 rounded-xl border p-3.5">
          <Initials className="bg-primary/10 size-10">{open.initials}</Initials>
          <div className="min-w-0">
            <p className="text-base font-medium">{open.who}</p>
            <p className="text-muted-foreground truncate">j.miller@acme.com • Employee</p>
          </div>
          <span className="ml-auto hidden rounded-md border px-2 py-0.5 font-mono text-xs @2xl:block">ID conv-4821</span>
        </div>

        <div className="text-muted-foreground flex items-center gap-3 text-xs whitespace-nowrap">
          2 messages • {open.date}
          <span className="bg-border h-px flex-1" />
        </div>

        <div className="flex items-start justify-end gap-3">
          <div className="text-right">
            <p className="bg-primary text-primary-foreground rounded-2xl rounded-tr-sm px-4 py-2.5">{open.snippet}</p>
            <span className="text-muted-foreground mt-1 block text-xs">12:41</span>
          </div>
          <Initials className="bg-primary/10 size-8">{open.initials}</Initials>
        </div>

        <FlowMarker>Workflow triggered: Access and passwords</FlowMarker>

        <div className="space-y-3 @2xl:pl-8">
          <p className="text-muted-foreground flex items-center gap-2">
            <span className="flex -space-x-1">
              {[Search, Sparkles, WandSparkles].map((Icon, index) => (
                <span key={index} className="bg-muted flex size-6 items-center justify-center rounded-full border">
                  <Icon className="size-3" />
                </span>
              ))}
            </span>
            Thought · 2 tool calls
            <ChevronDown className="ml-auto size-4" />
          </p>
          <p className="leading-relaxed">
            You can reset it yourself from the self-service portal. Open vpn.acme.com/reset, sign in with single sign on
            and follow the Reset passphrase steps. The new passphrase works within 5 minutes.
          </p>
          <span className="text-muted-foreground inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs">
            <CornerDownRight className="size-3" />
            Sources
          </span>
          <div className="flex items-center justify-between">
            <MockButton variant="primary" icon={<WandSparkles className="size-4" />}>
              Improve answer
            </MockButton>
            <span className="text-muted-foreground flex items-center gap-2 text-xs">
              Positive feedback
              <Smile className="size-4" />
            </span>
          </div>
        </div>

        <FlowMarker ended>Workflow ended: Access and passwords</FlowMarker>

        <div className="bg-background flex items-center gap-2 rounded-xl border px-4 py-3">
          <Headset strokeWidth={1.5} className="text-muted-foreground size-4 shrink-0" />
          <span className="text-muted-foreground mr-auto truncate">The assistant is answering this conversation.</span>
          <MockButton variant="primary">Take over</MockButton>
        </div>
      </div>

      <div className="hidden w-[295px] shrink-0 space-y-4 overflow-hidden border-l p-4 @5xl:block">
        {CONVERSATION_DETAILS.map((card) => (
          <div key={card.title} className="rounded-xl border p-4 text-sm">
            <p className="font-medium">{card.title}</p>
            <dl className="mt-3 grid grid-cols-2 gap-3">
              {card.fields.map(([label, value]) => (
                <div key={label} className="min-w-0">
                  <dt className="text-muted-foreground text-xs">{label}</dt>
                  <dd className="mt-0.5 truncate">{value}</dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- */
/* Teammates, one group chat                                         */
/* ---------------------------------------------------------------- */

function Comment({ message }: { message: ChatMessage }) {
  const author = chatPerson(message.from);
  return (
    <div className="flex gap-3">
      <PersonAvatar id={message.from} size="size-7" />
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-2">
          <span className="font-medium">{author.name}</span>
          {author.ai && <span className="text-muted-foreground text-2xs font-medium">AI</span>}
          <span className="text-muted-foreground text-xs">{message.time}</span>
        </p>
        <p className="mt-1 leading-relaxed">
          {message.mention && (
            <span className="mr-1.5 inline-flex items-center gap-1 rounded-md bg-current/20 px-1.5 py-px align-bottom font-medium">
              <PersonAvatar id={message.mention} size="size-4" />
              {chatPerson(message.mention).name}
            </span>
          )}
          {message.text}
        </p>
        <p className="text-muted-foreground mt-2 flex items-center gap-4 text-xs font-medium">
          <span className="flex items-center gap-1.5">
            <CornerDownRight className="size-3.5" />
            Reply
          </span>
          <Smile className="size-3.5" />
        </p>
        {message.replies && (
          <>
            <p className="mt-3 flex items-center gap-1.5 text-xs font-medium">
              <ChevronDown className="size-3.5" />
              Hide replies
            </p>
            <div className="mt-3 space-y-4 border-l pl-4">
              {message.replies.map((reply) => (
                <Comment key={reply.text} message={reply} />
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function TeammatesPane() {
  return (
    <div className="flex min-h-0 flex-1 justify-center overflow-hidden p-3 @2xl:p-4">
      <div className="bg-card flex w-full max-w-3xl flex-col overflow-hidden rounded-xl border text-sm">
        <div className="relative flex h-14 shrink-0 items-center justify-center border-b text-lg font-medium">
          Launch week
          <Ellipsis className="absolute right-5 size-4" />
        </div>
        <div className="min-h-0 flex-1 space-y-6 overflow-hidden p-4 @2xl:p-8">
          {CHAT_MESSAGES.map((message) => (
            <Comment key={message.text} message={message} />
          ))}
        </div>
        <div className="hidden shrink-0 px-4 pb-4 @2xl:block">
          <div className="bg-background rounded-2xl border p-2">
            <p className="text-muted-foreground px-2 pt-1 pb-4">Write @Juno, @Sable or @Milo to ask a teammate…</p>
            <div className="text-muted-foreground flex items-center gap-4 px-2">
              <Plus className="size-4" />
              <span className="flex items-center gap-1.5 text-xs font-medium">
                <CieleAiLogo className="size-4" />
                Auto
                <ChevronDown className="ml-6 size-3.5" />
              </span>
              <span className="bg-muted ml-auto flex size-8 items-center justify-center rounded-lg">
                <ArrowUp className="size-4" />
              </span>
            </div>
          </div>
          <div className="mt-3 flex justify-center gap-2">
            {CHAT_PROMPTS.map((prompt) => (
              <span key={prompt} className="rounded-full border px-3 py-1 text-xs font-medium whitespace-nowrap">
                {prompt}
              </span>
            ))}
          </div>
          <p className="text-muted-foreground mt-2 text-center text-xs">
            Mention @name for a reply. Max 10 replies per message.
          </p>
        </div>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- */
/* Tables: the framed card the Library and Eval share                */
/* ---------------------------------------------------------------- */

function TableCard({
  total,
  filters,
  children,
}: {
  total: string;
  filters: string[];
  children: ReactNode;
}) {
  return (
    <div className="bg-table-frame mt-4 overflow-hidden rounded-3xl border p-2">
      <div className="flex items-center gap-2 px-3 pt-2 pb-4 text-xs">
        <p className="mr-auto whitespace-nowrap">
          <span className="text-muted-foreground block">Total</span>
          <span className="text-sm font-medium">{total}</span>
        </p>
        <span className="hidden items-center gap-2 @3xl:flex">
          {filters.map((filter) => (
            <span
              key={filter}
              className="bg-table-sheet flex h-7 items-center gap-3 rounded-full border px-3 font-medium whitespace-nowrap"
            >
              {filter}
              <ChevronDown className="text-muted-foreground size-3.5" />
            </span>
          ))}
          <Undo2 className="text-muted-foreground/60 mx-1.5 size-3.5" />
          <Redo2 className="text-muted-foreground/60 mx-1.5 size-3.5" />
        </span>
      </div>
      <div className="bg-table-sheet overflow-hidden rounded-xl border text-sm">{children}</div>
      <div className="text-muted-foreground flex items-center justify-center gap-4 py-3 text-xs font-medium">
        <span>‹ Previous</span>
        <span className="text-foreground flex size-7 items-center justify-center rounded-lg border">1</span>
        <span>Next ›</span>
        <span className="bg-table-sheet text-foreground hidden h-7 items-center gap-2 rounded-full border px-3 @3xl:flex">
          25 per page
          <ChevronDown className="size-3.5" />
        </span>
      </div>
    </div>
  );
}

const TABLE_ROW = "grid items-center divide-x [&>*]:truncate [&>*]:px-3 [&>*]:py-3";
const TABLE_HEAD = cn(TABLE_ROW, "text-muted-foreground border-b text-xs font-medium [&>*]:py-2.5");

/* ---------------------------------------------------------------- */
/* Library, the org-level knowledge hub (Websites tab)              */
/* ---------------------------------------------------------------- */

const LIBRARY_COLUMNS =
  "grid-cols-[1.4fr_1fr] @3xl:grid-cols-[1.3fr_1.4fr_1fr_1.2fr_0.8fr_0.9fr_1.2fr] [&>*:nth-child(n+3)]:hidden @3xl:[&>*:nth-child(n+3)]:block";

function LibraryPane() {
  return (
    <div className={GUTTER}>
      <MockTabs
        tabs={LIBRARY_TABS.map((tab) => (
          <span key={tab.label} className="flex items-center gap-1.5">
            {tab.label}
            <span className="text-muted-foreground text-xs">{tab.count}</span>
            {tab.live && (
              <span className="hidden @3xl:block">
                <StatusBadge status="online" primaryText="Ready" />
              </span>
            )}
          </span>
        ))}
      />
      <div className="mt-3 flex justify-end">
        <MockButton variant="primary" icon={<Plus className="size-4" />}>
          Add
        </MockButton>
      </div>
      <TableCard
        total={`${LIBRARY_WEBSITES.length} websites`}
        filters={["All statuses", "All sources", "All assistants"]}
      >
        <div className={cn(TABLE_HEAD, LIBRARY_COLUMNS)}>
          {["Name", "Site", "Content", "Linked assistants", "Status", "Cited (30 days)", "Last crawled"].map((name) => (
            <span key={name}>{name}</span>
          ))}
        </div>
        {LIBRARY_WEBSITES.map((site) => (
          <div key={site.url} className={cn(TABLE_ROW, LIBRARY_COLUMNS, "border-b last:border-b-0")}>
            <span className="font-medium">
              <Globe className="text-muted-foreground mr-2 inline size-4 align-text-bottom" />
              {site.name}
            </span>
            <span className="text-muted-foreground">{site.url}</span>
            <span className="font-medium">{site.content}</span>
            <span>
              <span className="rounded-full border px-2 py-0.5 text-xs font-medium">{site.assistant}</span>
            </span>
            <span>
              <StatusBadge status="online" primaryText="Ready" />
            </span>
            <span>{site.cited}</span>
            <span className="text-muted-foreground">{site.updated}</span>
          </div>
        ))}
      </TableCard>
    </div>
  );
}

/* ---------------------------------------------------------------- */
/* Contacts                                                          */
/* ---------------------------------------------------------------- */

const CONTACT_COLUMNS =
  "grid-cols-[1.4fr_1fr] @3xl:grid-cols-[1.4fr_1.6fr_0.8fr_0.8fr] [&>*:nth-child(n+3)]:hidden @3xl:[&>*:nth-child(n+3)]:block";

function ContactsPane() {
  return (
    <div className={GUTTER}>
      <TableCard total={`${CONTACTS.length} contacts`} filters={[]}>
        <div className={cn(TABLE_HEAD, CONTACT_COLUMNS)}>
          {["Name", "Email", "Conversations", "Last seen"].map((name) => (
            <span key={name}>{name}</span>
          ))}
        </div>
        {CONTACTS.map((contact) => (
          <div key={contact.email} className={cn(TABLE_ROW, CONTACT_COLUMNS, "border-b last:border-b-0")}>
            <span className="font-medium">{contact.name}</span>
            <span className="text-muted-foreground">{contact.email}</span>
            <span className="tabular-nums">{contact.conversations}</span>
            <span className="text-muted-foreground">{contact.lastSeen}</span>
          </div>
        ))}
      </TableCard>
    </div>
  );
}

/* ---------------------------------------------------------------- */
/* Improvements                                                      */
/* ---------------------------------------------------------------- */

const PRIORITY_INK = { high: "text-red-600", medium: "text-amber-500", low: "text-blue-500" };

function ImprovementRow({
  item,
  tone,
  onDragStart,
}: {
  item: PreviewImprovement;
  tone: string;
  onDragStart: () => void;
}) {
  return (
    <div
      draggable
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = "move";
        // Firefox needs data set for the drag to start at all.
        event.dataTransfer.setData("text/plain", item.id);
        onDragStart();
      }}
      className="hover:bg-alpha-lighter grid cursor-grab grid-cols-[1rem_minmax(0,1fr)_5.5rem] items-center gap-x-3 border-t px-5 py-2.5 text-sm transition-colors active:cursor-grabbing @3xl:grid-cols-[1rem_minmax(12rem,1fr)_6rem_7.5rem_3.5rem_6rem_1.5rem] [&>*:nth-child(n+4)]:hidden @3xl:[&>*:nth-child(n+4)]:flex"
    >
      <PriorityIcon priority={item.priority} className={PRIORITY_INK[item.priority]} />
      <span className="truncate font-medium">{item.title}</span>
      <span className={cn("flex w-fit items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium", tone)}>
        <GitPullRequest className="size-3" />
        {item.id}
      </span>
      <span>
        <span className="text-muted-foreground rounded-full border px-2 py-0.5 text-xs">{item.tag}</span>
      </span>
      <span className="text-muted-foreground items-center gap-1.5 text-xs">
        <MessageSquare className="size-3.5" />
        {item.messages}
      </span>
      <span className="text-muted-foreground text-xs whitespace-nowrap">{item.date}</span>
      <PersonAvatar id={item.assignee} size="size-6" />
    </div>
  );
}

function ImprovementsPane() {
  // The one live behaviour in this pane: the rows drag between statuses, the
  // way they do on the real Improvements list. Local state only, a page
  // reload puts every row back where the fixture data has it.
  const [lanes, setLanes] = useState(IMPROVEMENT_LANES);
  const [dragging, setDragging] = useState(false);
  const [dropLane, setDropLane] = useState<string | null>(null);

  return (
    <div className={GUTTER}>
      <div className="bg-content overflow-hidden rounded-xl border">
        {lanes.map((lane) => (
          <div
            key={lane.label}
            onDragOver={(event) => {
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
              setDropLane(lane.label);
            }}
            onDragLeave={(event) => {
              if (event.currentTarget.contains(event.relatedTarget as Node)) return;
              setDropLane((current) => (current === lane.label ? null : current));
            }}
            onDrop={(event) => {
              event.preventDefault();
              setLanes(moveImprovement(lanes, event.dataTransfer.getData("text/plain"), lane.label));
              setDragging(false);
              setDropLane(null);
            }}
            onDragEnd={() => setDragging(false)}
            className={cn(
              "border-b transition-colors last:border-b-0",
              dragging && dropLane === lane.label && "bg-alpha-medium"
            )}
          >
            <div className="bg-alpha-lighter flex items-center gap-2 px-4 py-2 text-sm font-medium">
              {lane.label}
              <span className="text-muted-foreground text-xs">
                <RollingNumber value={lane.items.length} />
              </span>
              <ChevronUp className="text-muted-foreground mr-3 ml-auto size-4" />
              <Download className="text-muted-foreground size-4" />
            </div>
            <p className="text-muted-foreground truncate border-t px-4 py-2 text-xs">{lane.hint}</p>
            {lane.items.map((item) => (
              <ImprovementRow key={item.id} item={item} tone={lane.tone} onDragStart={() => setDragging(true)} />
            ))}
            <p className="text-muted-foreground border-t px-4 py-2 text-xs">
              Showing {lane.items.length} of {lane.items.length}
            </p>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- */
/* Insights                                                          */
/* ---------------------------------------------------------------- */

function TrendChart({ trend }: { trend: (typeof TRENDS)[number] }) {
  const { line, area } = trendPaths(trend.points);
  return (
    <div className="min-w-0">
      <p className="text-muted-foreground text-sm">{trend.label}</p>
      <p className="text-2xl font-medium">{trend.value}</p>
      <p className="text-muted-foreground text-xs">{trend.note}</p>
      <div className="mt-4 flex gap-3">
        <svg
          aria-hidden
          viewBox={`0 0 ${TREND_BOX.width} ${TREND_BOX.height}`}
          preserveAspectRatio="none"
          className="h-44 min-w-0 flex-1"
        >
          {trend.ticks.map((tick, index) => (
            <line
              key={tick}
              x2={TREND_BOX.width}
              y1={(index * TREND_BOX.height) / trend.ticks.length + 1}
              y2={(index * TREND_BOX.height) / trend.ticks.length + 1}
              className="stroke-border"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          <path d={area} className="fill-foreground/10" />
          <path d={line} fill="none" strokeWidth="1.75" className="stroke-foreground" vectorEffect="non-scaling-stroke" />
        </svg>
        <div className="text-muted-foreground flex h-44 w-14 flex-col text-xs">
          {trend.ticks.map((tick) => (
            <span key={tick} className="flex-1 whitespace-nowrap">
              {tick}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

function InsightsPane() {
  return (
    <div className={GUTTER}>
      <div className="flex items-center justify-between">
        <MockTabs tabs={["Insights", "Costs", "Observability", "Exports"]} />
        <span className="bg-muted hidden rounded-md border px-3 py-1.5 text-sm font-medium @3xl:block">
          Date range: 18 Jun 2026 to 17 Jul 2026
        </span>
      </div>
      <div className="bg-border mt-5 grid grid-cols-2 gap-px overflow-hidden rounded-xl border @3xl:grid-cols-4">
        {STATS.map((stat) => (
          <div key={stat.label} className="bg-content flex min-h-28 flex-col gap-2 p-4">
            <p className="text-muted-foreground truncate text-sm">{stat.label}</p>
            <p className="text-2xl leading-none font-medium @3xl:text-3xl">{stat.value}</p>
            {stat.note && <p className="text-muted-foreground mt-auto truncate text-xs">{stat.note}</p>}
          </div>
        ))}
      </div>
      <div className="bg-muted mt-4 rounded-xl border p-2">
        <div className="bg-content grid gap-8 rounded-lg p-5 @3xl:grid-cols-2">
          {TRENDS.map((trend) => (
            <TrendChart key={trend.label} trend={trend} />
          ))}
        </div>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- */
/* Eval                                                             */
/* ---------------------------------------------------------------- */

const EVAL_COLUMNS =
  "grid-cols-[1.2fr_1fr] @3xl:grid-cols-[1.2fr_1fr_1.3fr_0.8fr_0.6fr_0.7fr_0.8fr_0.9fr] [&>*:nth-child(n+3)]:hidden @3xl:[&>*:nth-child(n+3)]:block";

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="mb-2 text-sm font-medium">{label}</p>
      {children}
    </div>
  );
}

function EvalPane() {
  return (
    <div className={GUTTER}>
      <MockTabs tabs={["Runs", "Datasets", "Models"]} />
      <div className="mt-4 rounded-xl border p-5">
        <p className="text-base font-medium">New experiment</p>
        <p className="text-muted-foreground text-sm">Up to 24 evaluations per run.</p>
        <div className="mt-4 grid gap-4 @3xl:grid-cols-3">
          <Field label="Assistant">
            <MockSelect>Acme Helpdesk</MockSelect>
          </Field>
          <Field label="Dataset">
            <MockSelect>Common IT questions · 8 examples</MockSelect>
          </Field>
          <Field label="Stage to evaluate">
            <MockSelect>Answer</MockSelect>
          </Field>
        </div>
        <div className="mt-4 max-w-xl">
          <Field label="Models to compare (2 or 3)">
            <MockSelect>3 models selected</MockSelect>
          </Field>
        </div>
        <div className="mt-5">
          <MockButton variant="primary">Start run</MockButton>
        </div>
      </div>
      <TableCard total={`${EVAL_RUNS.length} runs`} filters={["All stages", "All assistants", "All datasets"]}>
        <div className={cn(TABLE_HEAD, EVAL_COLUMNS)}>
          {["Date", "Assistant", "Dataset", "Stage", "Models", "Accuracy", "Model cost", "Status"].map((name) => (
            <span key={name}>{name}</span>
          ))}
        </div>
        {EVAL_RUNS.map((run) => (
          <div key={run.date} className={cn(TABLE_ROW, EVAL_COLUMNS, "border-b last:border-b-0")}>
            <span>{run.date}</span>
            <span>{run.assistant}</span>
            <span>{run.dataset}</span>
            <span>{run.stage}</span>
            <span>{run.models}</span>
            <span>{run.accuracy}</span>
            <span>{run.cost}</span>
            <span>
              <StatusBadge status="online" primaryText="completed" />
            </span>
          </div>
        ))}
      </TableCard>
    </div>
  );
}

/* ---------------------------------------------------------------- */
/* Work: My Tasks, All tasks, Projects, Notifications                */
/* ---------------------------------------------------------------- */

/** The task views that show who a task belongs to add a column for it. */
function taskColumns(assignee: boolean): string {
  return cn(
    "grid items-center gap-x-2 px-4 @2xl:px-6 grid-cols-[18px_52px_minmax(0,1fr)] [&>*:nth-child(n+4)]:hidden @4xl:[&>*:nth-child(n+4)]:flex",
    assignee
      ? "@4xl:grid-cols-[18px_52px_minmax(220px,1fr)_150px_126px_150px_108px_104px_120px]"
      : "@4xl:grid-cols-[18px_52px_minmax(220px,1fr)_170px_126px_108px_104px_120px]"
  );
}

function projectOf(task: PreviewTask): PreviewProject {
  const project = PROJECTS.find((candidate) => candidate.key === task.project);
  if (!project) throw new Error(`Unknown project: ${task.project}`);
  return project;
}

const CHECKBOX = <span className="border-input size-4 rounded-[4px] border" />;

function TaskRow({ task, assignee }: { task: PreviewTask; assignee: boolean }) {
  const project = projectOf(task);
  return (
    <div className={cn(taskColumns(assignee), "hover:bg-alpha-lighter min-h-(--row-task,2.5rem) border-t text-sm")}>
      {CHECKBOX}
      <span className="text-muted-foreground font-mono text-2xs whitespace-nowrap">{task.key}</span>
      <span className="truncate font-medium">{task.title}</span>
      <span className="text-muted-foreground items-center gap-2 truncate">
        <ProjectGlyph icon={project.icon} color={project.color} />
        {project.name}
      </span>
      <span className="items-center gap-2">
        <TaskStatusIcon status={task.status} />
        {TASK_STATUS_LABELS[task.status]}
      </span>
      {assignee && (
        <span className="items-center gap-2 truncate">
          <PersonAvatar id={task.assignee} size="size-5" />
          {chatPerson(task.assignee).name}
        </span>
      )}
      <span className="items-center gap-2">
        <PriorityIcon priority={task.priority} />
        {TASK_PRIORITY_LABELS[task.priority]}
      </span>
      <span className={task.due?.tone}>{task.due?.text}</span>
      <span>
        {task.label && (
          <span className="flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs">
            <span className={cn("size-1.5 rounded-full", task.label.dot)} />
            {task.label.name}
          </span>
        )}
      </span>
    </div>
  );
}

function TaskGroup({
  label,
  icon,
  tasks,
  assignee = false,
}: {
  label: string;
  icon?: ReactNode;
  tasks: PreviewTask[];
  assignee?: boolean;
}) {
  return (
    <>
      <p className="flex h-10 items-center gap-2 border-t px-4 text-sm font-medium @2xl:px-6">
        <ChevronDown className="text-muted-foreground size-3.5" />
        {icon}
        {label}
        <span className="text-muted-foreground font-normal">{tasks.length}</span>
        <Plus className="text-muted-foreground ml-1 size-3.5" />
      </p>
      {tasks.map((task) => (
        <TaskRow key={task.key} task={task} assignee={assignee} />
      ))}
      <p className="text-muted-foreground flex h-9 items-center gap-2 border-t px-4 text-sm @2xl:px-6">
        <Plus className="size-3.5" />
        Add task
      </p>
    </>
  );
}

function TaskToolbar({ sort, group, views }: { sort: string; group?: string; views: ReactNode[] }) {
  return (
    <div className="flex items-center gap-1 px-4 py-2 text-xs font-medium whitespace-nowrap @2xl:px-6">
      <MockSearch className="w-36 @4xl:w-44">Search tasks</MockSearch>
      <span className="text-muted-foreground hidden items-center @4xl:flex [&>span]:flex [&>span]:items-center [&>span]:gap-1.5 [&>span]:px-2.5">
        <span>
          <ListFilter className="size-3.5" />
          Filter
        </span>
        <span>
          <ArrowUpDown className="size-3.5" />
          Sort: {sort}
        </span>
        {group ? (
          <span>
            <Columns3 className="size-3.5" />
            Group: {group}
          </span>
        ) : (
          <span>
            <Star className="size-3.5" />
            Starred
          </span>
        )}
      </span>
      <MockTabs tabs={views} className="hidden text-xs @4xl:flex" />
      <span className="ml-auto">
        <MockButton variant="primary" icon={<Plus className="size-4" />}>
          New task
        </MockButton>
      </span>
    </div>
  );
}

const LIST_TAB = (
  <span key="list" className="flex items-center gap-1.5">
    <List className="size-3.5" />
    List
  </span>
);

function TaskHead({ assignee = false }: { assignee?: boolean }) {
  const names = ["Task", "", "Project", "Status", ...(assignee ? ["Assignee"] : []), "Priority", "Due date", "Labels"];
  return (
    <div className={cn(taskColumns(assignee), "text-muted-foreground h-9 border-t text-xs font-medium")}>
      {CHECKBOX}
      {names.map((name, index) => (
        <span key={index}>{name}</span>
      ))}
    </div>
  );
}

function MyTasksPane() {
  return (
    <div className="min-h-0 flex-1 overflow-hidden">
      <div className="px-4 pt-5 pb-4 @2xl:px-6">
        <p className="text-display font-semibold">My Tasks</p>
        <p className="text-muted-foreground mt-1 text-sm">
          3 open · 1 due today · <span className="text-tone-red-ink">1 overdue</span> · 0 completed this week
        </p>
      </div>
      <TaskToolbar
        sort="Due date"
        views={[
          LIST_TAB,
          <span key="calendar" className="flex items-center gap-1.5">
            <CalendarDays className="size-3.5" />
            Calendar
          </span>,
        ]}
      />
      <TaskHead />
      {MY_TASK_GROUPS.map((group) => (
        <TaskGroup
          key={group.label}
          label={group.label}
          tasks={TASKS.filter((task) => group.keys.includes(task.key))}
        />
      ))}
    </div>
  );
}

function AllTasksPane() {
  return (
    <div className="min-h-0 flex-1 overflow-hidden">
      <p className="text-display px-4 pt-5 pb-4 font-semibold @2xl:px-6">All tasks</p>
      <TaskToolbar
        sort="Manual"
        group="Project"
        views={[
          LIST_TAB,
          <span key="board" className="flex items-center gap-1.5">
            <KanbanSquare className="size-3.5" />
            Board
          </span>,
          "Table",
          "Calendar",
          "Timeline",
        ]}
      />
      <TaskHead assignee />
      {PROJECTS.map((project) => ({
        project,
        tasks: TASKS.filter((task) => task.project === project.key),
      }))
        .filter(({ tasks }) => tasks.length > 0)
        .map(({ project, tasks }) => (
          <TaskGroup
            key={project.key}
            label={project.name}
            icon={<ProjectGlyph icon={project.icon} color={project.color} />}
            tasks={tasks}
            assignee
          />
        ))}
    </div>
  );
}

function ProjectsPane() {
  return (
    <div className={GUTTER}>
      <p className="text-display font-semibold">Projects</p>
      <div className="mt-4 flex items-center gap-2 text-sm">
        <MockSearch className="h-9 w-52">Search projects</MockSearch>
        <MockSelect className="hidden w-36 @3xl:flex">All statuses</MockSelect>
        <MockSelect className="hidden w-36 @3xl:flex">Name</MockSelect>
        <span className="text-muted-foreground mr-auto hidden px-3 @3xl:block">Archived (0)</span>
        <ViewToggle />
      </div>
      <div className="mt-4 grid gap-3 @2xl:grid-cols-3">
        {PROJECTS.map((project) => (
          <div key={project.key} className="bg-card rounded-xl border p-4 text-sm">
            <div className="flex items-center gap-3">
              <span className="bg-alpha-light flex size-8 items-center justify-center rounded-lg">
                <ProjectGlyph icon={project.icon} color={project.color} />
              </span>
              <span className="min-w-0 leading-tight">
                <span className="block truncate font-medium">{project.name}</span>
                <span className="text-muted-foreground font-mono text-2xs">{project.key}</span>
              </span>
              <Star
                strokeWidth={1.5}
                className={cn("ml-auto size-4 shrink-0", project.starred ? "fill-current" : "text-muted-foreground")}
              />
            </div>
            <p className="text-muted-foreground mt-3 line-clamp-2 min-h-10">{project.description}</p>
            <div className="mt-3 flex items-center justify-between text-xs">
              <span className={cn("rounded-full px-2 py-0.5 font-medium", project.statusTone)}>{project.status}</span>
              <span className="text-muted-foreground">
                {project.done}/{project.total} done
              </span>
            </div>
            <div className="bg-alpha-medium mt-2 h-1 overflow-hidden rounded-full">
              <div
                className="bg-tone-green-ink h-full rounded-full"
                style={{ width: `${(project.done / project.total) * 100}%` }}
              />
            </div>
            <p className="text-muted-foreground mt-3 flex items-center gap-2 text-xs">
              <PersonAvatar id={project.lead} size="size-5" />
              Target {project.target}
            </p>
          </div>
        ))}
      </div>
    </div>
  );
}

const NOTICE_ICON = { mention: AtSign, assigned: UserPlus, status: CirclePlay };

function NotificationsPane() {
  return (
    <div className="flex min-h-0 flex-1 overflow-hidden text-sm">
      <div className="w-full shrink-0 overflow-hidden @3xl:w-[420px] @3xl:border-r">
        <div className="border-b px-4 py-2">
          <MockTabs tabs={["All", "Mentions", "Assigned", "Comments"]} />
        </div>
        {NOTIFICATIONS.map((group) => (
          <div key={group.day}>
            <p className="text-muted-foreground px-6 pt-4 pb-2 text-xs font-medium">{group.day}</p>
            {group.items.map((item) => {
              const Icon = NOTICE_ICON[item.kind];
              const project = PROJECTS.find((candidate) => candidate.key === item.project);
              return (
                <div
                  key={item.what}
                  className={cn("flex gap-3 border-b py-3 pr-4 pl-3", item.unread && "bg-blue-500/10")}
                >
                  <span className={cn("mt-2 size-1.5 shrink-0 rounded-full", item.unread && "bg-foreground")} />
                  <Initials className={cn("size-7 text-2xs", item.tone)}>{item.initials}</Initials>
                  <div className="min-w-0 leading-snug">
                    <p className="font-medium">
                      {item.who} {item.what}
                    </p>
                    <p className="text-muted-foreground">{item.title}</p>
                    {"quote" in item && <p className="text-muted-foreground mt-0.5 text-xs">“{item.quote}”</p>}
                    <p className="text-muted-foreground mt-1 flex items-center gap-1.5 text-xs">
                      <Icon className="size-3.5" />
                      {project && <ProjectGlyph icon={project.icon} color={project.color} className="size-3.5" />}
                      {project?.name} · {item.ago}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>
        ))}
      </div>
      <p className="text-muted-foreground hidden flex-1 items-center justify-center @3xl:flex">
        Select a notification to see its task.
      </p>
    </div>
  );
}

/* ---------------------------------------------------------------- */
/* Setup sections: "choose an assistant" picker                      */
/* ---------------------------------------------------------------- */

function SetupPane({ slug }: { slug: string }) {
  const section = PREVIEW_SETUP_SECTIONS.find((candidate) => candidate.slug === slug);
  if (!section) return null;
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center overflow-hidden px-4 pt-5 @2xl:pt-14">
      <span className="bg-muted flex size-14 shrink-0 items-center justify-center rounded-xl border">
        <PreviewIcon icon={section.icon} size={24} className="text-muted-foreground" />
      </span>
      <p className="mt-5 text-2xl font-semibold">Continue to {section.label}</p>
      <p className="text-muted-foreground mt-1 text-sm">Choose an assistant to continue</p>
      <div className="bg-background mt-8 flex h-[560px] w-full max-w-sm shrink-0 flex-col rounded-[32px] border p-4">
        <p className="flex items-center gap-2 px-2 py-2 font-medium">
          Active Assistants
          <span className="bg-muted text-muted-foreground rounded-full px-2 py-0.5 text-xs">{ASSISTANTS.length}</span>
          <Plus className="text-muted-foreground ml-auto size-4" />
        </p>
        <div className="bg-muted/40 text-muted-foreground mt-2 flex h-11 shrink-0 items-center gap-3 rounded-2xl border px-4 text-sm">
          <Search className="size-4" />
          Find Assistant…
        </div>
        <div className="mt-2 min-h-0 flex-1 overflow-hidden">
          {ASSISTANTS.slice(0, 5).map((assistant) => (
            <div key={assistant.id} className="flex items-center gap-3 border-b px-1 py-2.5 last:border-b-0">
              <Initials className="bg-muted size-11">{assistant.title[0]}</Initials>
              <div className="min-w-0 flex-1 text-sm">
                <p className="truncate font-medium">{assistant.title}</p>
                <p className="text-muted-foreground truncate">{assistant.nickname} · Updated 17 Jul</p>
              </div>
              <StatusBadge status="online" primaryText="Active" />
            </div>
          ))}
        </div>
        <div className="bg-muted mt-2 flex h-14 shrink-0 items-center gap-3 rounded-2xl border px-3 text-sm font-medium">
          <Folder strokeWidth={1.5} className="text-muted-foreground size-4" />
          Assistants Directory
          <span className="bg-background text-muted-foreground ml-auto flex items-center gap-1.5 rounded-full px-3 py-1 text-xs">
            See all {ASSISTANTS.length}
            <ChevronUp className="size-3" />
          </span>
        </div>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- */
/* Top bar actions: what each page adds at the bar's right           */
/* ---------------------------------------------------------------- */

const FILTERS = (
  <MockButton icon={<ListFilter className="size-4" />}>Filters</MockButton>
);

const ACTIONS: Partial<Record<GlobalView, ReactNode>> = {
  "Help Desks": <MockButton variant="primary">Add help desk</MockButton>,
  Contacts: <MockSearch className="w-56">Search contacts…</MockSearch>,
  Inbox: (
    <>
      <MockSearch className="w-56">Search conversations…</MockSearch>
      <MockButton icon={<CalendarDays className="size-4" />}>18 Jun 2026</MockButton>
      <MockButton icon={<CalendarDays className="size-4" />}>17 Jul 2026</MockButton>
      {FILTERS}
      <MockButton icon={<Download className="size-4" />}>Exports</MockButton>
    </>
  ),
  Teammates: (
    <>
      <span className="mr-1 flex -space-x-1.5">
        {CHAT_PEOPLE.map((person) => (
          <PersonAvatar key={person.id} id={person.id} size="size-7" className="ring-content ring-2" />
        ))}
      </span>
      <MockButton size="icon-sm" aria-label="Add" icon={<Plus className="size-4" />} />
      <MockButton size="icon-sm" aria-label="Settings" icon={<SlidersHorizontal className="size-4" />} />
    </>
  ),
  Improvements: (
    <>
      <MockSearch className="w-56">Search improvements…</MockSearch>
      {FILTERS}
      <MockButton icon={<Download className="size-4" />}>Export</MockButton>
      <span className="bg-alpha-medium flex size-8 items-center justify-center rounded-lg">
        <List className="size-4" />
      </span>
      <Columns3 className="text-muted-foreground mx-2 size-4" />
    </>
  ),
  Insights: (
    <>
      <MockButton icon={<CalendarDays className="size-4" />}>18 Jun to 17 Jul 2026</MockButton>
      <MockButton icon={<LayoutGrid className="size-4" />}>All Assistants</MockButton>
      {FILTERS}
      <MockButton icon={<Download className="size-4" />}>Export</MockButton>
    </>
  ),
  Projects: (
    <MockButton variant="primary" icon={<Plus className="size-4" />}>
      New project
    </MockButton>
  ),
  Notifications: (
    <>
      <MockTabs tabs={["All", "Unread"]} />
      <MockButton>Mark all as read</MockButton>
      <SlidersHorizontal className="text-muted-foreground mx-1.5 size-4" />
    </>
  ),
};

export function PaneActions({ view }: { view: View }) {
  return view.kind === "global" ? ACTIONS[view.label] : null;
}

/* ---------------------------------------------------------------- */
/* Pane registry                                                     */
/* ---------------------------------------------------------------- */

const GLOBAL_PANES: Record<GlobalView, () => ReactNode> = {
  Dashboard: DashboardPane,
  Assistants: AssistantsPane,
  "Help Desks": HelpDesksPane,
  Inbox: InboxPane,
  Contacts: ContactsPane,
  Teammates: TeammatesPane,
  Library: LibraryPane,
  Improvements: ImprovementsPane,
  Insights: InsightsPane,
  Eval: EvalPane,
  "My Tasks": MyTasksPane,
  Notifications: NotificationsPane,
  Projects: ProjectsPane,
  "All tasks": AllTasksPane,
};

/* Render the pane for a given view (global pane or the shared setup picker). */
export function PreviewPane({ view }: { view: View }) {
  const Pane = view.kind === "global" ? GLOBAL_PANES[view.label] : null;
  return (
    <div className="@container flex min-h-0 w-full flex-1 flex-col">
      {view.kind === "setup" ? <SetupPane slug={view.slug} /> : Pane && <Pane />}
    </div>
  );
}
