"use client";

import { useState, type CSSProperties } from "react";
import {
  ChevronsUpDown,
  Folder,
  House,
  MessageCircle,
  PanelLeftClose,
  Plus,
  Search,
  Settings,
  UserRoundCog,
  type LucideIcon,
} from "lucide-react";
import { CieleAiLogo, CieleAiPeek } from "@/components/teammates/ciele-ai-logo";
import { PREVIEW_NAV_GROUPS, PREVIEW_SETUP_SECTIONS } from "@/components/home/preview-nav";
import {
  CHAT_GROUPS,
  CHAT_HISTORY,
  CHAT_PEOPLE,
  type GlobalView,
  type View,
} from "@/components/home/preview-model";
import { MockButton, PersonAvatar, PreviewIcon, keepFocusOut } from "@/components/home/preview-ui";
import { NAV_TREE_PITCH, navTreeGeometry } from "@/lib/nav-tree";
import { cn } from "@/lib/utils";

/* The console's sidebar, as components/app-sidebar.tsx draws it: the
   Organization, the Home / Chat / Settings pills, the four nav groups, and New
   chat at the foot. On Teammates it turns into the chat list, as there. */

const TEAMMATES = CHAT_PEOPLE.filter((person) => person.ai);

export function PreviewSidebar({
  current,
  setup = null,
  onSelect,
  compact = false,
  className,
}: {
  /** The nav row that reads as open. */
  current: string | null;
  /** The slug of the open SETUP section. */
  setup?: string | null;
  onSelect?: (view: View) => void;
  compact?: boolean;
  className?: string;
}) {
  const chat = current === "Teammates";
  const gutter = compact ? "px-2" : "px-3";

  return (
    <aside className={cn("flex shrink-0 flex-col", className)}>
      <div className="flex h-[calc(3.5rem+var(--shell-gap,0px))] shrink-0 items-center gap-2 px-4 pt-(--shell-gap,0px)">
        <span className="bg-primary text-primary-foreground flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold">
          A
        </span>
        <span className="truncate text-sm font-semibold">Acme</span>
        {!compact && (
          <span className="bg-secondary text-secondary-foreground flex h-5 items-center rounded-full px-2 text-xs font-medium">
            Demo
          </span>
        )}
        <PreviewIcon icon={ChevronsUpDown} size={14} className="text-muted-foreground" />
        {!compact && (
          <span className="text-muted-foreground ml-auto flex items-center gap-3">
            <PreviewIcon icon={Search} size={16} />
            <PreviewIcon icon={PanelLeftClose} size={16} />
          </span>
        )}
      </div>

      <div className={cn("flex items-center gap-1 pb-2", gutter)}>
        <QuickLink
          icon={House}
          label="Home"
          active={!chat}
          onClick={() => onSelect?.({ kind: "global", label: "Assistants" })}
        />
        <QuickLink
          icon={MessageCircle}
          label="Chat"
          active={chat}
          onClick={() => onSelect?.({ kind: "global", label: "Teammates" })}
        />
        <QuickLink icon={Settings} label="Settings" />
      </div>

      <div className={cn("no-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain pt-3 pb-3", gutter)}>
        {chat ? <ChatList compact={compact} /> : <NavGroups current={current} setup={setup} onSelect={onSelect} />}
      </div>

      <div className={cn("flex items-center gap-2 pt-1 pb-3", gutter)}>
        <MockButton
          className="min-w-0 flex-1"
          // The console's own trick (shell/sidebar-chat-controls.tsx): a larger
          // icon slot, and the button clips the ghost at its lower edge.
          style={{ "--icon": "1.7rem" } as CSSProperties}
          icon={
            <span className="relative block size-full">
              <CieleAiPeek className="absolute top-[13%] left-1/2 w-[164%] max-w-none -translate-x-1/2" />
            </span>
          }
        >
          <span className="flex items-center gap-2 whitespace-nowrap">
            New chat
            {!compact && (
              <kbd className="border-alpha-medium text-muted-foreground rounded-md border px-1.5 text-2xs font-medium">
                Ctrl O
              </kbd>
            )}
          </span>
        </MockButton>
        <span className="border-foreground/10 bg-foreground/[0.07] text-muted-foreground flex size-9 shrink-0 items-center justify-center rounded-full border">
          <PreviewIcon icon={UserRoundCog} size={16} />
        </span>
      </div>
    </aside>
  );
}

function QuickLink({
  icon,
  label,
  active = false,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  active?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      onMouseDown={keepFocusOut}
      className={cn(
        "flex h-8 items-center justify-center gap-2 rounded-full text-sm font-medium transition-colors",
        active
          ? "bg-foreground/15 ring-foreground/10 text-foreground px-3 ring-1"
          : "text-muted-foreground hover:bg-muted hover:text-foreground w-9"
      )}
    >
      <PreviewIcon icon={icon} />
      {active && label}
    </button>
  );
}

function Caption({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <p className="text-muted-foreground mb-0.5 flex h-7 items-center justify-between px-3 text-xs font-medium">
      {children}
      {action}
    </p>
  );
}

/** The console's filled triangle: right when folded, down when open. */
function Triangle({ open }: { open: boolean }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 10 10"
      className={cn("size-2.5 transition-transform duration-200", !open && "-rotate-90")}
    >
      <path d="M2 3.2h6L5 7.4Z" fill="currentColor" />
    </svg>
  );
}

function NavGroups({
  current,
  setup,
  onSelect,
}: {
  current: string | null;
  setup: string | null;
  onSelect?: (view: View) => void;
}) {
  const [unfolded, setUnfolded] = useState(false);
  // A section that is open is always in sight, whatever the chevron says.
  const showSetup = unfolded || setup !== null;

  return PREVIEW_NAV_GROUPS.map((group, index) => (
    <div key={group.label} className={cn(index > 0 && "mt-4")}>
      <Caption>{group.label}</Caption>
      <div className="flex flex-col gap-0.5">
        {group.items.map((item) => (
          <div key={item.label} className="relative">
            <button
              type="button"
              onClick={
                item.decorative
                  ? undefined
                  : () => onSelect?.({ kind: "global", label: item.label as GlobalView })
              }
              onMouseDown={keepFocusOut}
              className={cn(
                "flex h-(--row-nav) w-full items-center gap-2.5 rounded-md px-2.5 text-sm font-medium transition-colors",
                item.label === current
                  ? "bg-muted text-foreground"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground"
              )}
            >
              <PreviewIcon icon={item.icon} />
              <span className="truncate">{item.label}</span>
              {item.badge && (
                <span
                  className={cn(
                    "ml-auto px-1.5 text-xs",
                    item.urgent ? "bg-tone-red text-tone-red-ink rounded-full font-semibold" : "font-medium"
                  )}
                >
                  {item.badge}
                </span>
              )}
            </button>
            {item.label === "Assistants" && (
              <button
                type="button"
                aria-label="Assistant sections"
                aria-expanded={showSetup}
                onClick={() => setUnfolded(!showSetup)}
                onMouseDown={keepFocusOut}
                className="text-muted-foreground hover:text-foreground absolute top-1 right-1 flex size-6 items-center justify-center rounded-md transition-colors"
              >
                <Triangle open={showSetup} />
              </button>
            )}
            {item.label === "Assistants" && showSetup && <SetupTree setup={setup} onSelect={onSelect} />}
          </div>
        ))}
      </div>
    </div>
  ));
}

function SetupTree({ setup, onSelect }: { setup: string | null; onSelect?: (view: View) => void }) {
  const tree = navTreeGeometry({
    count: PREVIEW_SETUP_SECTIONS.length,
    activeIndex: PREVIEW_SETUP_SECTIONS.findIndex((section) => section.slug === setup),
  });
  return (
    <div className="pl-[18px]">
      <div className="relative">
        <svg
          aria-hidden
          className="pointer-events-none absolute top-0 left-0"
          width={tree.width}
          height={tree.height}
          fill="none"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d={tree.trunk} className="stroke-border" />
          {tree.branch && <path d={tree.branch} className="stroke-foreground/70" />}
        </svg>
        {PREVIEW_SETUP_SECTIONS.map((section) => (
          <button
            key={section.slug}
            type="button"
            onClick={() => onSelect?.({ kind: "setup", slug: section.slug })}
            onMouseDown={keepFocusOut}
            style={{ height: NAV_TREE_PITCH }}
            className={cn(
              "flex w-full items-center gap-2 pr-2 pl-5 text-sm transition-colors",
              section.slug === setup ? "text-foreground font-medium" : "text-muted-foreground hover:text-foreground"
            )}
          >
            <PreviewIcon icon={section.icon} size={14} />
            <span className="truncate">{section.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function ChatList({ compact }: { compact: boolean }) {
  return (
    <>
      <Caption>AI Teammates</Caption>
      <div className={cn("grid gap-y-3 pb-3 text-center", compact ? "grid-cols-3" : "grid-cols-4")}>
        <span className="text-muted-foreground flex flex-col items-center gap-1 text-2xs">
          <span className="flex size-11 items-center justify-center">
            <CieleAiLogo className="size-9" />
          </span>
          Ciele AI
        </span>
        {TEAMMATES.map((person) => (
          <span key={person.id} className="text-muted-foreground flex flex-col items-center gap-1 text-2xs">
            <PersonAvatar id={person.id} size="size-11" />
            {person.name}
          </span>
        ))}
        <span className="text-muted-foreground flex flex-col items-center gap-1 text-2xs">
          <span className="flex size-11 items-center justify-center">
            <Plus className="size-4" />
          </span>
          New
        </span>
      </div>

      <div className="text-muted-foreground flex items-center gap-1 pb-2 text-xs font-medium">
        <span className="bg-muted text-foreground rounded-md px-2 py-1">Active</span>
        <span className="px-2 py-1">Archived</span>
        {!compact && <span className="px-2 py-1">Flagged</span>}
      </div>

      <Caption action={<Plus className="size-3.5" />}>Groups</Caption>
      {CHAT_GROUPS.map((group, index) => (
        <span
          key={group}
          className={cn(
            "flex h-10 items-center gap-2.5 rounded-md px-2 text-sm font-medium",
            index === 0 ? "bg-muted text-foreground" : "text-muted-foreground"
          )}
        >
          <span className="flex -space-x-2.5">
            {TEAMMATES.slice(index, index + 2).map((person) => (
              <PersonAvatar key={person.id} id={person.id} size="size-6" className="ring-shell ring-2" />
            ))}
          </span>
          <span className="truncate">{group}</span>
        </span>
      ))}

      <div className="mt-4">
        <Caption>Conversations</Caption>
        {CHAT_HISTORY.map((entry) => (
          <div key={entry.title} className="text-muted-foreground text-sm font-medium">
            <span className="flex h-8 items-center gap-2.5 px-2.5">
              <Folder strokeWidth={1.5} className="size-4 shrink-0" />
              {entry.day}
            </span>
            <span className="flex h-8 items-center gap-2 pr-2 pl-7">
              <PersonAvatar id={entry.with} size="size-4" />
              <span className="truncate">{entry.title}</span>
            </span>
          </div>
        ))}
      </div>
    </>
  );
}
