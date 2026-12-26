"use client";

import { Button as CieleButton } from "@agent-hub/ui";
import { StatusBadge as StatusPill } from "@/components/spaceui/status-badge";

import { RollingNumber } from "@/components/motion/rolling-number";

import { RollInText } from "@/components/motion/roll-in-text";

import {
  createContext,
  createElement,
  useContext,
  useState,
} from "react";
import { Archive, ArrowUp, BookText, ChartLine, UsersRound, Copy, ExternalLink, FlaskConical, LayoutGrid, MessageCircle, Plus, Search, Trash2, type LucideIcon, BellDot } from "lucide-react";
import { ArrowLeft, ChevronDown, ChevronRight, CircleCheckBig, Ellipsis, FolderKanban, Globe, Hash, Link2, ListChecks, UserPlus } from "lucide-react";
import type { NavIcon } from "@/components/ui/nav-icon";
import { GeneratedAvatar } from "@/components/ui/generated-avatar";
import { SectionHeading } from "@/components/ui/section-heading";
import { PREVIEW_SETUP_SECTIONS } from "@/components/home/preview-nav";
import { cn } from "@/lib/utils";
import {
  ASSISTANTS,
  BARS,
  CHANNEL_PARTICIPANTS,
  CONVERSATIONS,
  channelParticipant,
  DONUT_GRADIENT,
  DONUT_SEGMENTS,
  ESCALATED_PATH,
  HELP_DESKS,
  IMPROVEMENT_COLUMNS,
  INK_AREA_SOFT,
  INK_AREA_STRONG,
  INK_SOFT,
  INK_STRONG,
  LIBRARY_TABS,
  LIBRARY_WEBSITES,
  LINE_DOTS,
  RESOLVED_PATH,
  STATS,
  TEAMMATE_CHANNEL,
  TEAMMATE_MESSAGES,
  type GlobalView,
  type View,
} from "@/components/home/preview-model";

/* The pane components for the marketing hero's live dashboard mock. Pure
   renderers over preview-model data; the shell (app-preview.tsx) owns state
   and composes these. See app-preview.tsx for the overall mock rationale. */

/* The hover-animated icons are the mock's only heavy dependency: the
   NavIcon module statically pulls every navigation drawing and its CSS,
   none of which the marketing page needs while the mock
   just idles through its views. So the icons start as plain lucide
   glyphs and the animated module is fetched on the first pointerenter,
   the earliest moment a hover animation could matter. Until it lands
   the context stays null and PreviewIcon renders the static glyph. */
type AnimatedIconRenderer = typeof NavIcon;

export const PreviewIconContext = createContext<AnimatedIconRenderer | null>(
  null,
);

/* Compact mode, the mobile hero renders the same live mock, but framed
   on the top-left corner of the app (sidebar + start of the main pane)
   and scaled to the phone's width. Panes drop to single columns and hug
   the left edge so the visible slice reads as intentional UI instead of
   a cropped desktop layout. */
export const CompactContext = createContext(false);

export function PreviewIcon({
  icon: Icon,
  size = 16,
  className,
}: {
  icon: LucideIcon;
  size?: number;
  className?: string;
}) {
  const animated = useContext(PreviewIconContext);
  // PixilUI draws at 1.5, so the swap does not change the line weight.
  if (!animated) return <Icon size={size} strokeWidth={1.5} className={className} />;
  return createElement(animated, { icon: Icon, size, className });
}

const ROW =
  "relative flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-sm font-medium transition-colors duration-300";
const ROW_IDLE = "text-muted-foreground hover:bg-muted hover:text-foreground";

function PaneHeading({
  icon,
  title,
  description,
}: {
  icon: LucideIcon;
  title: string;
  description?: string;
}) {
  return (
    <SectionHeading
      variant="mock"
      headingLevel={2}
      icon={icon}
      title={title}
      description={description}
    />
  );
}

export function NavRow({
  icon,
  label,
  active,
  badge,
  onSelect,
}: {
  icon: LucideIcon;
  label: string;
  active?: boolean;
  badge?: number;
  onSelect?: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      // Focus inside the hero's 3D-transformed, contain:strict plane makes
      // the browser scroll-to-focus jump wildly, suppress mouse focus.
      onMouseDown={(event) => event.preventDefault()}
      className={cn(ROW, active ? "bg-muted text-foreground" : ROW_IDLE)}
    >
      <PreviewIcon icon={icon} size={16} className="shrink-0" />
      <span className="truncate">{label}</span>
      {badge ? (
        <span className="bg-destructive ml-auto flex size-4 items-center justify-center rounded-full text-2xs font-semibold text-white">
          {badge}
        </span>
      ) : null}
    </button>
  );
}

/* ---------------------------------------------------------------- */
/* Assistants                                                        */
/* ---------------------------------------------------------------- */

function AssistantCard({
  title,
  nickname,
  description,
  id,
  className,
}: {
  title: string;
  nickname: string;
  description: string;
  id: string;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "bg-card hover:border-ring/40 group flex flex-col gap-3 rounded-xl border p-4 text-left shadow-xs transition-colors",
        className,
      )}
    >
      <div className="flex items-start justify-between">
        <span className="bg-muted flex size-9 items-center justify-center rounded-lg border">
          <PreviewIcon icon={MessageCircle} size={16} />
        </span>
        <span className="flex items-center gap-2">
          <StatusPill status="online" primaryText="Active" />
          <Ellipsis className="text-muted-foreground size-4" />
        </span>
      </div>
      <div>
        <span className="text-sm font-semibold">{title}</span>
        <span className="text-muted-foreground ml-2 text-xs">{nickname}</span>
        <p className="text-muted-foreground mt-1 line-clamp-2 text-sm">
          {description}
        </p>
      </div>
      <div className="mt-auto flex items-center gap-2">
        <span className="bg-muted text-muted-foreground flex items-center gap-1.5 rounded-md px-2 py-0.5 font-mono text-2xs">
          {id}
        </span>
        <span className="bg-muted text-muted-foreground rounded-md px-2 py-0.5 text-2xs">
          Updated Jul 17
        </span>
      </div>
    </div>
  );
}

function AssistantsPane() {
  const compact = useContext(CompactContext);
  return (
    <div className={cn("flex-1 overflow-hidden", compact ? "p-4" : "p-6")}>
      <PaneHeading
        icon={LayoutGrid}
        title="Assistants"

      />

      <div className="mt-4 flex items-center gap-3">
        <div className="bg-background text-muted-foreground flex h-10 flex-1 items-center gap-2 rounded-xl border px-3 text-sm">
          <PreviewIcon icon={Search} size={15} />
          Search Assistants…
        </div>
        <CieleButton variant="primary" size="sm"
          type="button"
          onMouseDown={(event) => event.preventDefault()}
          className="bg-primary text-primary-foreground flex h-10 items-center gap-1.5 rounded-xl px-4 text-sm font-medium"
        >
          <PreviewIcon icon={Plus} size={15} />
          New assistant
        </CieleButton>
      </div>

      <div
        className={cn(
          "grid gap-4",
          compact ? "mt-4 grid-cols-1 gap-3" : "mt-6 grid-cols-3",
        )}
      >
        {(compact ? ASSISTANTS.slice(0, 3) : ASSISTANTS).map(
          ({ wide, ...assistant }) => (
            <AssistantCard
              key={assistant.id}
              className={wide && !compact ? "col-span-2" : undefined}
              {...assistant}
            />
          ),
        )}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- */
/* Help Desks                                                        */
/* ---------------------------------------------------------------- */

function HelpDesksPane() {
  const compact = useContext(CompactContext);
  return (
    <div className={cn("flex-1 overflow-hidden", compact ? "p-4" : "p-6")}>
      <PaneHeading
        icon={UsersRound}
        title="Help Desks"

      />

      <div className="mt-4 flex items-center gap-3">
        <div className="bg-background text-muted-foreground flex h-10 flex-1 items-center gap-2 rounded-xl border px-3 text-sm">
          <PreviewIcon icon={Search} size={15} />
          Search Help Desks…
        </div>
        <CieleButton variant="primary" size="sm"
          type="button"
          onMouseDown={(event) => event.preventDefault()}
          className="bg-primary text-primary-foreground flex h-10 items-center gap-1.5 rounded-xl px-4 text-sm font-medium"
        >
          <PreviewIcon icon={Plus} size={15} />
          New help desk
        </CieleButton>
      </div>

      <div
        className={cn(
          "grid gap-4",
          compact ? "mt-4 grid-cols-1 gap-3" : "mt-6 grid-cols-3",
        )}
      >
        {(compact ? HELP_DESKS.slice(0, 3) : HELP_DESKS).map((desk) => (
          <div
            key={desk.name}
            className="bg-card hover:border-ring/40 flex flex-col gap-3 rounded-xl border p-4 shadow-xs transition-colors"
          >
            <div className="flex items-start justify-between">
              <span className="bg-muted flex size-9 items-center justify-center rounded-lg border text-base">
                {desk.emoji}
              </span>
              <Ellipsis className="text-muted-foreground size-4" />
            </div>
            <div>
              <span className="text-sm font-semibold"><RollInText text={desk.name} /></span>
              <p className="text-muted-foreground mt-1 line-clamp-2 text-sm">
                {desk.description}
              </p>
            </div>
            <span className="bg-muted text-muted-foreground mt-auto w-fit rounded-md px-2 py-0.5 text-2xs">
              {desk.meta}
            </span>
          </div>
        ))}
        {!compact && (
          <div className="text-muted-foreground flex min-h-36 flex-col items-center justify-center gap-2 rounded-xl border border-dashed p-4 text-sm">
            <PreviewIcon icon={Plus} size={18} />
            Create a help desk
          </div>
        )}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- */
/* Inbox                                                             */
/* ---------------------------------------------------------------- */

function InboxPane() {
  const compact = useContext(CompactContext);
  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <div className={cn("shrink-0", compact ? "p-4" : "p-6")}>
        <PaneHeading
          icon={Archive}
          title="Inbox"

        />
      </div>

      <div className="flex min-h-0 flex-1 overflow-hidden border-t">
        <div
          className={cn(
            "bg-background w-80 shrink-0 overflow-hidden border-r",
            compact && "hidden",
          )}
        >
          <div className="bg-background text-muted-foreground m-3 flex h-9 items-center gap-2 rounded-lg border px-3 text-sm">
            <PreviewIcon icon={Search} size={14} />
            Search conversations…
          </div>
          {CONVERSATIONS.map((conversation) => (
            <div
              key={conversation.who + conversation.time}
              className={cn(
                "mx-3 mb-1 flex flex-col gap-1 rounded-lg px-3 py-2.5",
                conversation.active ? "bg-muted" : "hover:bg-muted/60",
              )}
            >
              <div className="flex items-center gap-2">
                <span className="truncate text-sm font-medium">
                  <RollInText text={conversation.who} />
                </span>
                <span className="text-muted-foreground ml-auto text-xs">
                  <RollInText text={conversation.time} />
                </span>
              </div>
              <p className="text-muted-foreground line-clamp-1 text-sm">
                {conversation.snippet}
              </p>
              <div className="flex items-center gap-2">
                <span className="bg-muted text-muted-foreground rounded-full border px-2 py-px text-2xs">
                  <RollInText text={conversation.assistant} />
                </span>
                {conversation.up ? (
                  <span aria-label="Positive response" title="Positive response">🎉</span>
                ) : (
                  <span aria-label="Negative response" title="Negative response">🤬</span>
                )}
              </div>
            </div>
          ))}
        </div>

        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <div className="flex h-12 shrink-0 items-center gap-2 border-b px-5 text-sm">
            <span className="font-medium">j.miller@acme.com</span>
            <span className="bg-muted text-muted-foreground rounded-full px-2 py-0.5 text-xs">
              Acme Helpdesk
            </span>
            <span className="text-muted-foreground ml-auto text-xs">
              Today, 12:41
            </span>
          </div>
          <div className="flex-1 space-y-4 overflow-hidden p-5">
            <div className="bg-muted ml-auto w-fit max-w-[70%] rounded-2xl rounded-br-sm px-4 py-2.5 text-sm">
              How do I reset my VPN passphrase from home?
            </div>
            <div className="bg-card w-fit max-w-[75%] rounded-2xl rounded-bl-sm border px-4 py-2.5 text-sm shadow-xs">
              You can reset it yourself from the self-service portal: open{" "}
              <span className="font-medium">vpn.acme.com/reset</span>, sign in
              with SSO and follow the &ldquo;Reset passphrase&rdquo; flow. The new
              passphrase is active within 5 minutes.
              <div className="text-muted-foreground mt-2 flex items-center gap-2 text-xs">
                <span className="bg-muted rounded-md border px-1.5 py-0.5">
                  IT KB · VPN access
                </span>
                <span aria-label="Positive response" title="Positive response">🎉</span>
                <span aria-label="Neutral response" title="Neutral response">😶‍🌫️</span>
                <span aria-label="Negative response" title="Negative response">🤬</span>
              </div>
            </div>
            <div className="bg-muted ml-auto w-fit max-w-[70%] rounded-2xl rounded-br-sm px-4 py-2.5 text-sm">
              Perfect, that worked. Thanks!
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- */
/* Teammates, one group thread (the console's channel view)         */
/* ---------------------------------------------------------------- */

function TeammatesPane() {
  const compact = useContext(CompactContext);
  const { name, meta } = TEAMMATE_CHANNEL;
  const teammates = CHANNEL_PARTICIPANTS.filter((p) => p.kind === "teammate");
  // Compact keeps the first exchange only: the mock is scaled to a phone
  // width and a full eight-message thread would run off its bottom edge.
  const messages = compact ? TEAMMATE_MESSAGES.slice(0, 4) : TEAMMATE_MESSAGES;
  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      {/* Thread header: back link, channel name, roster + actions. */}
      <div
        className={cn(
          "flex h-14 shrink-0 items-center gap-3 border-b text-sm",
          compact ? "px-4" : "px-6",
        )}
      >
        <span className="text-muted-foreground flex items-center gap-1.5">
          <ArrowLeft className="size-4" />
          {!compact && "Teammates"}
        </span>
        <span className="text-muted-foreground/60 flex items-center gap-2">
          <Hash className="size-4" />
        </span>
        <span className="leading-tight">
          <span className="block font-medium">{name}</span>
          <span className="text-muted-foreground block text-xs">{meta}</span>
        </span>
        {!compact && (
          <div className="ml-auto flex items-center gap-2">
            <span className="flex -space-x-1.5">
              {CHANNEL_PARTICIPANTS.map((participant) => (
                <GeneratedAvatar
                  key={participant.id}
                  seed={participant.seed}
                  animated={participant.kind === "teammate"}
                  size="size-6"
                  className="ring-background ring-2"
                />
              ))}
            </span>
            <span className="bg-primary text-primary-foreground flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium">
              <UserPlus className="size-3.5" />
              Add
            </span>
            <span className="flex size-8 items-center justify-center rounded-lg border">
              <Ellipsis className="text-muted-foreground size-4" />
            </span>
          </div>
        )}
      </div>

      {/* Transcript */}
      <div
        className={cn(
          "flex min-h-0 flex-1 flex-col gap-3.5 overflow-hidden",
          compact ? "p-4" : "mx-auto w-full max-w-3xl p-6",
        )}
      >
        {messages.map((message, index) => {
          const author = channelParticipant(message.from);
          const mention = message.mention
            ? channelParticipant(message.mention)
            : null;

          if (author.kind === "member") {
            // The signed-in Member reads on the right, colleagues on the
            // left, the way the console lays out a group thread.
            const self = Boolean(author.self);
            return (
              <div
                key={index}
                className={cn(
                  "flex flex-col gap-1.5",
                  self ? "items-end" : "items-start",
                )}
              >
                <span
                  className={cn(
                    "flex items-center gap-2 text-sm font-medium",
                    self && "flex-row-reverse",
                  )}
                >
                  <GeneratedAvatar seed={author.seed} size="size-6" />
                  <RollInText text={author.name} />
                </span>
                <div
                  className={cn(
                    "flex max-w-[80%] items-center gap-2 rounded-2xl px-4 py-2.5 text-sm",
                    self
                      ? "bg-muted rounded-tr-sm"
                      : "bg-card rounded-tl-sm border shadow-xs",
                  )}
                >
                  {mention && (
                    <span className="bg-background flex items-center gap-1.5 rounded-full border py-0.5 pr-2.5 pl-1 text-xs font-medium">
                      <GeneratedAvatar seed={mention.seed} size="size-4" animated={mention.kind === "teammate"} />
                      {mention.name}
                    </span>
                  )}
                  {message.text}
                </div>
              </div>
            );
          }

          return (
            <div key={index} className="flex flex-col gap-1.5">
              <span className="flex items-center gap-2 text-sm">
                <GeneratedAvatar seed={author.seed} size="size-6" animated />
                <span className="font-medium"><RollInText text={author.name} /></span>
                <span className="text-muted-foreground text-xs">
                  {author.role}
                </span>
              </span>
              <div className="text-muted-foreground flex items-center gap-2 pl-8 text-xs">
                <span className="bg-muted flex items-center gap-1 rounded-full border px-2 py-0.5">
                  <Search className="size-3" />
                  <BookText className="size-3" />
                </span>
                {message.thought}
                <ChevronDown className="size-3" />
              </div>
              <p className="pl-8 text-sm leading-relaxed">{message.text}</p>
              <div className="text-muted-foreground flex items-center gap-3 pl-8 text-xs">
                <Copy className="size-3.5" />
                <span className="flex items-center gap-1.5">
                  <span className="flex -space-x-1">
                    <span className="bg-muted size-4 rounded-full border" />
                    <span className="bg-muted size-4 rounded-full border" />
                    <span className="bg-muted size-4 rounded-full border" />
                  </span>
                  {message.sources} sources
                  <ChevronDown className="size-3" />
                </span>
              </div>
            </div>
          );
        })}
      </div>

      {/* Composer */}
      {!compact && (
        <div className="mx-auto w-full max-w-3xl shrink-0 px-6 pb-5">
          <div className="bg-card relative rounded-2xl border p-4 shadow-xs">
            <span className="text-muted-foreground text-sm">
              Write @{teammates.map((t) => t.name).join(" or @")} to ask a
              teammate…
            </span>
            <span className="bg-muted absolute right-3 bottom-3 flex size-8 items-center justify-center rounded-full border">
              <ArrowUp className="text-muted-foreground size-4" />
            </span>
            <div className="h-8" />
          </div>
          <p className="text-muted-foreground mt-2 text-center text-xs">
            Teammates answer when you name them with @. One message runs at
            most 10 teammate replies.
          </p>
        </div>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------- */
/* Library, the org-level knowledge hub (Websites tab)              */
/* ---------------------------------------------------------------- */

function LibraryPane() {
  const compact = useContext(CompactContext);
  const websites = compact ? LIBRARY_WEBSITES.slice(0, 2) : LIBRARY_WEBSITES;
  return (
    <div className={cn("flex-1 overflow-hidden", compact ? "p-4" : "p-6")}>
      <PaneHeading
        icon={BookText}
        title="Websites"

      />

      <div className="bg-muted mt-4 flex w-fit items-center gap-1 rounded-full p-1 text-sm">
        {(compact ? LIBRARY_TABS.slice(0, 3) : LIBRARY_TABS).map((tab, i) => (
          <span
            key={tab.label}
            className={cn(
              "flex items-center gap-1.5 rounded-full px-3 py-1",
              i === 0
                ? "bg-primary text-primary-foreground font-medium"
                : "text-muted-foreground",
            )}
          >
            {tab.label}
            <span className="text-xs opacity-70">{tab.count}</span>
            {tab.live && (
              <StatusPill status="online" primaryText="Ready" />
            )}
          </span>
        ))}
      </div>

      <div className="mt-4 flex items-center gap-3">
        <div className="bg-background text-muted-foreground flex h-10 flex-1 items-center gap-2 rounded-xl border px-3 text-sm">
          <PreviewIcon icon={Search} size={15} />
          Search websites…
        </div>
        {!compact && (
          <>
            <span className="text-muted-foreground flex h-10 items-center gap-6 rounded-xl border px-3 text-sm">
              Status
              <ChevronDown className="size-3.5" />
            </span>
            <span className="text-muted-foreground flex h-10 items-center gap-6 rounded-xl border px-3 text-sm">
              Filter by assistant
              <ChevronDown className="size-3.5" />
            </span>
          </>
        )}
        <CieleButton variant="primary" size="sm"
          type="button"
          onMouseDown={(event) => event.preventDefault()}
          className="bg-primary text-primary-foreground flex h-10 items-center gap-1.5 rounded-xl px-4 text-sm font-medium"
        >
          <PreviewIcon icon={Plus} size={15} />
          Add
        </CieleButton>
      </div>

      <div className="bg-card mt-4 overflow-hidden rounded-xl border shadow-xs">
        <div
          className={cn(
            "text-muted-foreground grid items-center gap-3 border-b px-4 py-2.5 text-xs font-medium",
            compact
              ? "grid-cols-[1fr_auto]"
              : "grid-cols-[2fr_1fr_1.2fr_1fr_1fr_auto]",
          )}
        >
          <span>Name</span>
          <span>Content</span>
          {!compact && (
            <>
              <span>Linked assistants</span>
              <span>Created at</span>
              <span>Last updated at</span>
              <span className="w-4" />
            </>
          )}
        </div>
        {websites.map((site) => (
          <div
            key={site.url}
            className={cn(
              "hover:bg-muted/40 grid items-center gap-3 border-b px-4 py-3 text-sm transition-colors last:border-b-0",
              compact
                ? "grid-cols-[1fr_auto]"
                : "grid-cols-[2fr_1fr_1.2fr_1fr_1fr_auto]",
            )}
          >
            <span className="flex min-w-0 items-center gap-2.5">
              <Globe className="text-muted-foreground size-4 shrink-0" />
              <span className="min-w-0 leading-tight">
                <span className="block truncate font-medium"><RollInText text={site.name} /></span>
                <span className="text-muted-foreground flex items-center gap-1 truncate text-xs">
                  {site.url}
                  <ExternalLink className="size-3 shrink-0" />
                </span>
              </span>
            </span>
            <span className="text-muted-foreground">{site.content}</span>
            {!compact && (
              <>
                <span className="flex items-center gap-2">
                  <span className="bg-muted text-muted-foreground truncate rounded-full border px-2 py-px text-2xs">
                    {site.assistant}
                  </span>
                  <Link2 className="text-muted-foreground size-3.5 shrink-0" />
                </span>
                <span className="text-muted-foreground text-xs">
                  {site.created}
                </span>
                <span className="text-muted-foreground text-xs">
                  {site.updated}
                </span>
                <Trash2 className="text-muted-foreground size-4" />
              </>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- */
/* Improvements                                                      */
/* ---------------------------------------------------------------- */

function ImprovementsPane() {
  const compact = useContext(CompactContext);
  // The one live behaviour in this pane: the cards drag between lanes, the
  // way they do on the real Improvements board. Local state only, a page
  // reload puts every card back where the fixture data has it.
  const [columns, setColumns] = useState(() =>
    IMPROVEMENT_COLUMNS.map((column) => ({
      label: column.label,
      items: [...column.items],
    })),
  );
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropLane, setDropLane] = useState<string | null>(null);

  const moveTo = (label: string, title: string) => {
    setColumns((current) => {
      const item = current
        .flatMap((column) => column.items)
        .find((candidate) => candidate.title === title);
      if (!item) return current;
      const from = current.find((column) => column.items.includes(item));
      if (from?.label === label) return current;
      return current.map((column) => ({
        ...column,
        items:
          column.label === label
            ? [...column.items, item]
            : column.items.filter((candidate) => candidate !== item),
      }));
    });
  };

  return (
    <div className={cn("flex-1 overflow-hidden", compact ? "p-4" : "p-6")}>
      <PaneHeading
        icon={FlaskConical}
        title="Improvements"

      />

      <div
        className={cn(
          "mt-4 grid gap-4",
          compact ? "grid-cols-1 gap-3" : "grid-cols-3",
        )}
      >
        {(compact ? columns.slice(0, 2) : columns).map((column) => (
          <div
            key={column.label}
            onDragOver={(event) => {
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
              setDropLane(column.label);
            }}
            onDragLeave={(event) => {
              if (event.currentTarget.contains(event.relatedTarget as Node))
                return;
              setDropLane((lane) => (lane === column.label ? null : lane));
            }}
            onDrop={(event) => {
              event.preventDefault();
              moveTo(column.label, event.dataTransfer.getData("text/plain"));
              setDragging(null);
              setDropLane(null);
            }}
            className={cn(
              "bg-muted/40 rounded-xl border p-3 transition-colors",
              dropLane === column.label && dragging && "border-ring/60 bg-muted/70",
            )}
          >
            <div className="flex items-center gap-2 px-1 pb-3">
              <span className="text-sm font-semibold"><RollInText text={column.label} /></span>
              <span className="bg-muted text-muted-foreground rounded-full px-2 py-px text-xs">
                <RollingNumber value={column.items.length} />
              </span>
            </div>
            <div className="space-y-2">
              {column.items.map((item) => (
                <div
                  key={item.title}
                  draggable
                  onDragStart={(event) => {
                    event.dataTransfer.effectAllowed = "move";
                    // Firefox needs data set for the drag to start at all.
                    event.dataTransfer.setData("text/plain", item.title);
                    setDragging(item.title);
                  }}
                  onDragEnd={() => {
                    setDragging(null);
                    setDropLane(null);
                  }}
                  className={cn(
                    "bg-card hover:border-ring/40 cursor-grab rounded-lg border p-3 shadow-xs transition-colors active:cursor-grabbing",
                    dragging === item.title && "opacity-40",
                  )}
                >
                  <p className="text-sm font-medium"><RollInText text={item.title} /></p>
                  <div className="mt-2 flex items-center gap-2">
                    <span className="bg-muted text-muted-foreground rounded-full border px-2 py-px text-2xs">
                      {item.assistant}
                    </span>
                    <span className="text-muted-foreground ml-auto text-xs">
                      {item.date}
                    </span>
                  </div>
                </div>
              ))}
              {column.items.length === 0 && (
                <div className="text-muted-foreground rounded-lg border border-dashed p-3 text-center text-xs">
                  Drop an improvement here.
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- */
/* Insights                                                          */
/* ---------------------------------------------------------------- */

function InsightsPane() {
  const compact = useContext(CompactContext);
  return (
    <div className={cn("flex-1 overflow-hidden", compact ? "p-4" : "p-6")}>
      <PaneHeading
        icon={ChartLine}
        title="Insights"

      />

      <div className="mt-4 flex items-center gap-2">
        <span className="bg-muted text-muted-foreground rounded-lg border px-3 py-1.5 text-sm">
          All Assistants
        </span>
        <span className="bg-muted text-muted-foreground rounded-lg border px-3 py-1.5 text-sm">
          Last 30 days
        </span>
      </div>

      <div
        className={cn(
          "mt-4 grid gap-4",
          compact ? "grid-cols-2 gap-3" : "grid-cols-4",
        )}
      >
        {STATS.map((stat) => (
          <div
            key={stat.label}
            className="bg-card rounded-xl border p-4 shadow-xs"
          >
            <p className="text-muted-foreground text-sm">{stat.label}</p>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-2xl font-semibold">{stat.value}</span>
              <span className="text-xs font-medium text-emerald-500">
                {stat.delta}
              </span>
            </div>
          </div>
        ))}
      </div>

      <div className="bg-card mt-4 rounded-xl border p-4 shadow-xs">
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold">Conversations per day</span>
          <span className="text-muted-foreground ml-auto text-xs">
            Jun 18, Jul 17
          </span>
        </div>
        <div
          className={cn(
            "mt-4 flex items-end gap-2",
            compact ? "h-24 gap-1.5" : "h-40",
          )}
        >
          {BARS.map((height, index) => (
            <div
              key={index}
              className="bg-primary/70 hover:bg-primary flex-1 rounded-t-md transition-colors"
              style={{ height: `${height}%` }}
            />
          ))}
        </div>
        <div className="text-muted-foreground mt-2 flex justify-between text-2xs">
          <span>Jun 18</span>
          <span>Jun 27</span>
          <span>Jul 7</span>
          <span>Jul 17</span>
        </div>
      </div>

      <div
        className={cn(
          "mt-4 grid gap-4",
          compact ? "grid-cols-1 gap-3" : "grid-cols-2",
        )}
      >
        <div className="bg-card rounded-xl border p-4 shadow-xs">
          <div className="flex items-center gap-3">
            <span className="text-sm font-semibold">Resolved vs escalated</span>
            <span className="text-muted-foreground ml-auto flex items-center gap-1.5 text-2xs">
              <span
                className="size-2 rounded-full"
                style={{ background: INK_STRONG }}
              />
              Resolved
            </span>
            <span className="text-muted-foreground flex items-center gap-1.5 text-2xs">
              <span
                className="size-2 rounded-full"
                style={{ background: INK_SOFT }}
              />
              Escalated
            </span>
          </div>
          <div className="relative mt-3">
            <svg
              viewBox="0 0 320 120"
              preserveAspectRatio="none"
              className="block h-36 w-full"
            >
              {[30, 60, 90].map((y) => (
                <line
                  key={y}
                  x1="0"
                  x2="320"
                  y1={y}
                  y2={y}
                  style={{ stroke: "var(--border)" }}
                  strokeDasharray="4 4"
                  vectorEffect="non-scaling-stroke"
                />
              ))}
              <path
                d={`${RESOLVED_PATH} L320,120 L0,120 Z`}
                style={{ fill: INK_AREA_STRONG }}
              />
              <path
                d={`${ESCALATED_PATH} L320,120 L0,120 Z`}
                style={{ fill: INK_AREA_SOFT }}
              />
              <path
                d={RESOLVED_PATH}
                fill="none"
                style={{ stroke: INK_STRONG }}
                strokeWidth="2"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
              <path
                d={ESCALATED_PATH}
                fill="none"
                style={{ stroke: INK_SOFT }}
                strokeWidth="2"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            </svg>
            {LINE_DOTS.map((dot, index) => (
              <span
                key={index}
                className="absolute size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full"
                style={{ left: dot.left, top: dot.top, background: dot.ink }}
              />
            ))}
          </div>
          <div className="text-muted-foreground mt-1 flex justify-between text-2xs">
            <span>W1</span>
            <span>W4</span>
            <span>W8</span>
            <span>W12</span>
          </div>
        </div>

        <div className="bg-card rounded-xl border p-4 shadow-xs">
          <span className="text-sm font-semibold">
            Conversations by assistant
          </span>
          <div className="mt-3 flex items-center gap-5">
            <div
              className="relative size-36 shrink-0 rounded-full"
              style={{ background: DONUT_GRADIENT }}
            >
              <div className="bg-card absolute inset-4 flex flex-col items-center justify-center rounded-full">
                <span className="text-lg font-semibold">1,284</span>
                <span className="text-muted-foreground text-2xs">total</span>
              </div>
            </div>
            <div className="grid flex-1 grid-cols-2 gap-x-3 gap-y-2">
              {DONUT_SEGMENTS.map((segment) => (
                <div key={segment.label} className="flex items-center gap-1.5">
                  <span
                    className="size-2 shrink-0 rounded-full"
                    style={{ background: segment.color }}
                  />
                  <span className="text-muted-foreground truncate text-2xs">
                    {segment.label}
                  </span>
                  <span className="ml-auto text-2xs font-medium">
                    {segment.value}%
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- */
/* Setup picker, same screen for every SETUP section                */
/* ---------------------------------------------------------------- */

export function SetupPane({ slug }: { slug: string }) {
  const compact = useContext(CompactContext);
  const section = PREVIEW_SETUP_SECTIONS.find(
    (candidate) => candidate.slug === slug
  );
  if (!section) return null;
  const Icon = section.icon;

  return (
    <div className={cn("flex-1 overflow-hidden", compact ? "p-4" : "p-6")}>
      <div
        className={cn(
          "mx-auto flex max-w-md flex-col items-center",
          compact ? "pt-2" : "pt-8",
        )}
      >
        <span className="bg-muted flex size-14 items-center justify-center rounded-xl border">
          <Icon className="text-muted-foreground size-6" />
        </span>
        <h2 className="mt-5 text-xl font-semibold tracking-tight">
          Continue to {section.label}
        </h2>

        <div className="bg-background mt-8 w-full rounded-xl p-2">
          <div className="bg-background flex items-center gap-2 rounded-lg border px-3 shadow-xs">
            <Search className="text-muted-foreground size-4 shrink-0" />
            <span className="text-muted-foreground flex h-11 items-center text-sm">
              Find Assistant...
            </span>
          </div>

          <div className="mt-4 flex flex-col gap-1">
            {ASSISTANTS.map((assistant) => (
              <div
                key={assistant.id}
                className="group hover:bg-muted flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors"
              >
                <span className="bg-primary/80 size-4 shrink-0 rounded-full" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate"><RollInText text={assistant.title} /></span>
                  <span className="text-muted-foreground block truncate text-xs font-normal">
                    {assistant.nickname}
                  </span>
                </span>
                <ChevronRight className="text-muted-foreground size-4 shrink-0 opacity-0 transition-opacity group-hover:opacity-100" />
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- */
/* Animated square grid behind the main pane                         */
/* ---------------------------------------------------------------- */

/* Same square grid as AuthGrid on /contact/sales, but static and
   theme-aware via color-mix on --foreground, since the mock swaps themes
   with the page. Static on purpose: this grid sits inside the hero's 3D
   plane, so a background-position drift (or the old cursor-following
   highlight) invalidated the full 1600×900 texture every frame and the
   compositor re-rasterized the whole mock, the single biggest source of
   scroll jank on /home. Painted once, it costs nothing after first raster. */
const PREVIEW_GRID_IMAGE =
  "linear-gradient(to right, color-mix(in oklab, var(--foreground) 6%, transparent) 1px, transparent 1px), linear-gradient(to bottom, color-mix(in oklab, var(--foreground) 6%, transparent) 1px, transparent 1px)";

export function PreviewGrid() {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0">
      <div
        className="auth-grid-layer auth-grid-layer--static absolute inset-0"
        style={{ backgroundImage: PREVIEW_GRID_IMAGE }}
      />
    </div>
  );
}

/* ---------------------------------------------------------------- */
/* Eval                                                             */
/* ---------------------------------------------------------------- */

function EvalPane() {
  const compact = useContext(CompactContext);
  return (
    <div className={cn("flex-1 overflow-hidden", compact ? "p-4" : "p-6")}>
      <PaneHeading icon={FlaskConical} title="Eval"  />
      <div className="mt-5 overflow-hidden rounded-xl border bg-card">
        <div className="grid grid-cols-[1fr_1fr_1fr_80px] border-b bg-muted/40 px-4 py-3 text-xs text-muted-foreground"><span>Run</span><span>Dataset</span><span>Models</span><span>Accuracy</span></div>
        {[["Answer", "Returns policy", "3 models", "88%"], ["Classifier", "Support routing", "2 models", "94%"], ["Reranker", "Product search", "2 models", "91%"]].map((row) => (
          <div key={row[0]} className="grid grid-cols-[1fr_1fr_1fr_80px] border-b px-4 py-3 text-sm last:border-0">{row.map((value) => <span key={value}>{value}</span>)}</div>
        ))}
      </div>
    </div>
  );
}

const MOCK_TASKS: [string, string, string, string][] = [
  ["WEB-12", "Write the launch brief", "In progress", "Today"],
  ["WEB-14", "Review the pricing page", "In review", "Tomorrow"],
  ["OPS-3", "Rotate the support rota", "To do", "Fri"],
  ["WEB-9", "Collect partner logos", "Done", "Mon"],
];

function TaskRowsMock() {
  return (
    <div className="mt-5 overflow-hidden rounded-xl border bg-card">
      {MOCK_TASKS.map(([key, title, status, due]) => (
        <div key={key} className="grid grid-cols-[64px_1fr_100px_70px] items-center border-b px-4 py-3 text-sm last:border-0">
          <span className="font-mono text-xs text-muted-foreground">{key}</span>
          <span className={status === "Done" ? "text-muted-foreground line-through" : undefined}>{title}</span>
          <span className="text-xs text-muted-foreground">{status}</span>
          <span className="text-right text-xs text-muted-foreground">{due}</span>
        </div>
      ))}
    </div>
  );
}

function MyTasksPane() {
  const compact = useContext(CompactContext);
  return (
    <div className={cn("flex-1 overflow-hidden", compact ? "p-4" : "p-6")}>
      <PaneHeading icon={CircleCheckBig} title="My Tasks" />
      <TaskRowsMock />
    </div>
  );
}

function ProjectsPane() {
  const compact = useContext(CompactContext);
  return (
    <div className={cn("flex-1 overflow-hidden", compact ? "p-4" : "p-6")}>
      <PaneHeading icon={FolderKanban} title="Projects" />
      <div className="mt-5 grid grid-cols-2 gap-3">
        {[["Website relaunch", "62%"], ["Support operations", "35%"], ["Partner program", "80%"], ["Onboarding guide", "10%"]].map(([name, progress]) => (
          <div key={name} className="rounded-xl border bg-card p-4">
            <p className="text-sm font-medium">{name}</p>
            <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-muted">
              <div className="h-full rounded-full bg-foreground/60" style={{ width: progress }} />
            </div>
            <p className="mt-2 text-xs text-muted-foreground">{progress} done</p>
          </div>
        ))}
      </div>
    </div>
  );
}

function AllTasksPane() {
  const compact = useContext(CompactContext);
  return (
    <div className={cn("flex-1 overflow-hidden", compact ? "p-4" : "p-6")}>
      <PaneHeading icon={ListChecks} title="All tasks" />
      <TaskRowsMock />
    </div>
  );
}

function NotificationsPane() {
  const compact = useContext(CompactContext);
  const rows = [
    { who: "AL", text: "assigned you WEB-12", title: "Refresh the pricing table" },
    { who: "GH", text: "mentioned you on OPS-4", title: "Weekend support rota" },
    { who: "KJ", text: "commented on WEB-9", title: "Accessibility pass on forms" },
  ];
  return (
    <div className={cn("flex-1 overflow-hidden", compact ? "p-4" : "p-6")}>
      <PaneHeading icon={BellDot} title="Notifications" />
      <ul className="border-alpha-medium divide-alpha-medium divide-y overflow-hidden rounded-xl border">
        {rows.map((row) => (
          <li key={row.text} className="flex items-start gap-3 px-3 py-2.5">
            <span className="bg-tone-blue text-tone-blue-ink grid size-6 shrink-0 place-items-center rounded-full text-2xs font-semibold">{row.who}</span>
            <span className="min-w-0">
              <span className="block truncate text-sm font-medium">{row.text}</span>
              <span className="text-muted-foreground block truncate text-xs">{row.title}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ---------------------------------------------------------------- */
/* Pane registry                                                     */
/* ---------------------------------------------------------------- */

/* Typed as a Record over GlobalView so adding a view without a pane is a
   compile error here rather than an `undefined` element type at runtime. */
export const GLOBAL_PANES: Record<GlobalView, () => React.ReactNode> = {
  Assistants: AssistantsPane,
  "Help Desks": HelpDesksPane,
  Inbox: InboxPane,
  Teammates: TeammatesPane,
  Improvements: ImprovementsPane,
  Insights: InsightsPane,
  Eval: EvalPane,
  Library: LibraryPane,
  "My Tasks": MyTasksPane,
  Projects: ProjectsPane,
  "All tasks": AllTasksPane,
  Notifications: NotificationsPane,
};

/* Render the pane for a given view (global pane or the shared setup picker). */
export function PreviewPane({ view }: { view: View }) {
  if (view.kind === "global") {
    const Pane = GLOBAL_PANES[view.label];
    return <Pane />;
  }
  return <SetupPane slug={view.slug} />;
}
