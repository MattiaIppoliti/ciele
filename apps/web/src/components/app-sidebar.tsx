"use client";

import { prefetchFind } from "@/lib/find-client";
import { IntentLink } from "@/components/ui/intent-link";
import { lazy, Suspense, useState, useTransition } from "react";
import { usePathname } from "next/navigation";
import type { Organization, Profile, Role } from "@agent-hub/core";
import { Bot, ChevronsUpDown, LifeBuoy, PanelLeftClose, PanelLeftOpen, Search, Settings } from "lucide-react";
import { BookOpen, Check, Keyboard, Loader2, Map as MapIcon, MessageCircleQuestion, Ticket } from "lucide-react";
import { NavIcon } from "@/components/ui/nav-icon";
import { switchOrganizationAction } from "@/app/actions";
import { guardLeave } from "@/components/ui/use-unsaved-changes";
import { Badge } from "@agent-hub/ui";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Hint } from "@agent-hub/ui";
import { HoverHighlight } from "@/components/ui/hover-highlight";
import { Button as CieleButton, Popover, PopoverContent, PopoverTrigger } from "@agent-hub/ui";
import { MobileNavigation } from "@/components/shell/mobile-navigation";
import { SidebarFrame } from "@/components/shell/sidebar-frame";
import {
  SETUP_SECTIONS,
  assistantIdFromPath,
  assistantSectionFromPath,
  navItem,
  navItemActive,
  type NavId,
  setupHref,
} from "@/components/shell/nav";
import { NavRow, rowClass } from "@/components/shell/nav-row";
import { parseSidebarPreferences, visibleGroups, type SidebarItemId } from "@/components/shell/sidebar-preferences";
import { goLetter } from "@/components/shell/shell-hotkeys";
import { OrganizationAvatar } from "@/components/ui/organization-avatar";
import { NavFoldGroup, NavSection } from "@/components/shell/nav-tree";
import { projectIcon } from "@/components/work/work-icons";
import type { SidebarWork } from "@/lib/work/sidebar-work";
import { isSettingsPath } from "@/components/settings/settings-nav";
import {
  useShell,
} from "@/components/shell/shell-provider";
import { canManageMembers, roleLabel as displayRole } from "@/lib/rbac";
import { canAutoFocus } from "@/lib/auto-focus";
import {
  ChatSidebarSlotHost,
  NewChatButton,
  isChatPath,
  QuickLinks,
} from "@/components/shell/sidebar-chat-controls";
import { ROW_IDLE } from "@/components/shell/sidebar-row";

/** Its own chunk: the search index behind it is only needed inside Settings. */
const SettingsNavList = lazy(() =>
  import("@/components/settings/settings-sidebar").then((module) => ({ default: module.SettingsNavList }))
);

interface AppSidebarProps {
  orgId: string;
  orgName: string;
  orgLogoUrl?: string | null;
  /** Every Organization the caller can switch into, a platform superuser
   * sees every Organization, everyone else just their own. */
  organizations: Organization[];
  email: string;
  role: Role | null;
  /** The caller's Capabilities: an entry whose page they cannot open is not drawn (ADR-0028). */
  capabilities: readonly string[];
  demo: boolean;
  /** The signed-in caller's own profile, bottom account row + menu. */
  profile: Profile | null;
  /** Active operational alerts, rendered as the Alerts nav badge. */
  alertCount: number;
  /**
   * Groups where this Member was named and has not read it, as the Teammates
   * nav badge (#778). Counted per group: being named five times in one thread is
   * one place to go, and a badge that counted mentions would say "12" about a
   * single conversation.
   */
  mentionCount: number;
  /** Visitors waiting for a person (#1083), as the Inbox nav badge. */
  waitingCount?: number;
  /**
   * The Work group's extras (#1053): the My Tasks badge (open Tasks due today
   * or overdue) and the Member's starred Projects under Projects.
   */
  work?: SidebarWork;
}

/**
 * Vercel-style organization switcher: a circular org avatar that opens a
 * popover with a search box and every Organization the caller can switch
 * into (a platform superuser sees every org; everyone else just their own)
 * plus a settings gear on the active row, visible only to roles that can
 * manage members, linking straight to the org's Members page.
 */
function OrgAvatarSwitcher({
  orgId,
  orgName,
  orgLogoUrl,
  organizations,
  role,
  demo,
  collapsed,
}: {
  orgId: string;
  orgName: string;
  orgLogoUrl?: string | null;
  organizations: Organization[];
  role: Role | null;
  demo: boolean;
  collapsed: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [isPending, startTransition] = useTransition();
  /** The row that was clicked, so only it shows the wait. */
  const [pendingId, setPendingId] = useState<string | null>(null);
  const canManage = canManageMembers(role);
  const roleLabel = demo ? "Demo" : role ? displayRole(role) : "Member";

  const filtered = organizations.filter((org) =>
    org.name.toLowerCase().includes(query.toLowerCase())
  );

  function switchTo(id: string) {
    if (id === orgId) {
      setOpen(false);
      return;
    }
    // Another Organization replaces the data under every open page, so a form
    // with unsaved edits asks first, as it does for a sidebar link.
    guardLeave(() => {
      setPendingId(id);
      startTransition(async () => {
        await switchOrganizationAction(id);
        setOpen(false);
        setQuery("");
      });
    });
  }

  const trigger = (
    <PopoverTrigger
      render={
        <button
          type="button"
          aria-label="Switch organization"
          className={
            collapsed
              ? "flex items-center justify-center rounded-full transition-shadow hover:ring-2 hover:ring-black/10"
              : // A container, so what it holds can give way in order as the
                // sidebar is dragged narrower: the name truncates first, then
                // the role badge goes, then the chevron. Nothing may spill
                // into Find and the toggle beside it.
                "press hover:bg-muted @container -mx-1 flex min-w-0 flex-1 items-center gap-2 overflow-hidden rounded-lg px-1 py-1 text-left transition-colors"
          }
        />
      }
    >
      <OrganizationAvatar id={orgId} name={orgName} logoUrl={orgLogoUrl} branding={organizations.find((org) => org.id === orgId)?.branding} />
      {!collapsed && (
        <>
          <span className="min-w-0 flex-1 truncate text-sm font-semibold">
            {orgName}
          </span>
          <Badge variant="secondary" className="shrink-0 capitalize @max-[8.5rem]:hidden">
            {roleLabel}
          </Badge>
          <NavIcon
            icon={ChevronsUpDown}
            size={14}
            className="text-muted-foreground @max-[4.5rem]:hidden"
          />
        </>
      )}
    </PopoverTrigger>
  );

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
    >
      {collapsed ? (
        <Hint label="Switch organization" side="right">
          {trigger}
        </Hint>
      ) : (
        trigger
      )}
      <PopoverContent align="start" className="organization-switcher-popover w-72 p-0">
        <div className="has-[:focus-visible]:ring-ring/50 flex items-center gap-2 border-b px-3 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-inset">
          <Search aria-hidden className="text-muted-foreground size-4 shrink-0" />
          <input
            autoFocus={canAutoFocus()}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Find Organization…"
            aria-label="Find organization"
            autoComplete="off"
            spellCheck={false}
            className="placeholder:text-muted-foreground h-10 w-full bg-transparent text-sm outline-none"
          />
        </div>
        <HoverHighlight data-foley-scroll="" className="max-h-72 overflow-y-auto overscroll-contain p-1.5">
          {filtered.map((org) => {
            const active = org.id === orgId;
            return (
              <div
                key={org.id}
                data-highlight-row
                className="relative flex items-center gap-2.5 rounded-md px-2 py-1.5 text-sm"
              >
                <button
                  type="button"
                  // aria-disabled, not disabled: disabling the focused row
                  // would drop keyboard focus to the body mid-switch.
                  aria-disabled={isPending || undefined}
                  aria-current={active ? "true" : undefined}
                  onClick={() => {
                    if (!isPending) switchTo(org.id);
                  }}
                  className="flex min-w-0 flex-1 items-center gap-2.5 text-left aria-disabled:opacity-50"
                >
                  <OrganizationAvatar id={org.id} name={org.name} logoUrl={org.logoUrl} branding={org.branding} />
                  <span className="min-w-0 flex-1 truncate font-medium">
                    {org.name}
                  </span>
                  {isPending && pendingId === org.id && (
                    <Loader2 aria-label="Switching…" className="size-4 shrink-0 animate-spin motion-reduce:animate-none" />
                  )}
                </button>
                {active && (
                  <>
                    <Badge variant="secondary" className="shrink-0 capitalize">
                      {roleLabel}
                    </Badge>
                    <Check aria-hidden className="size-4 shrink-0" />
                  </>
                )}
                {active && canManage && (
                  <Hint label="Manage members">
                    <CieleButton variant="ghost" size="icon-sm" render={<IntentLink href="/settings/members" />}

                      aria-label="Manage members"
                      onClick={() => setOpen(false)}
                      className="press-control text-muted-foreground hover:bg-muted hover:text-foreground flex size-6 shrink-0 items-center justify-center rounded-md transition-colors"
                    >
                      <NavIcon icon={Settings} size={14} />
                    </CieleButton>
                  </Hint>
                )}
              </div>
            );
          })}
          {filtered.length === 0 && (
            <p className="text-muted-foreground px-2.5 py-3 text-center text-sm">
              No organizations found.
            </p>
          )}
        </HoverHighlight>
      </PopoverContent>
    </Popover>
  );
}

const SUPPORT_LINKS = [
  { label: "Help Guides", icon: BookOpen, href: "https://docs.ciele.app" },
  { label: "Support Portal", icon: Ticket },
  { label: "Product Roadmap", icon: MapIcon, href: "https://ciele.app/change-log" },
  { label: "Chat with Support", icon: MessageCircleQuestion },
] as const;

function SidebarContent({
  orgId,
  orgName,
  orgLogoUrl,
  organizations,
  email,
  role,
  capabilities,
  demo,
  profile,
  alertCount,
  mentionCount,
  waitingCount = 0,
  work,
  collapsed,
  onToggle,
  toggleLabel,
}: AppSidebarProps & {
  collapsed: boolean;
  onToggle: () => void;
  /** What the toggle does here: it hides, docks or closes depending on where
   * the sidebar is mounted, and "Toggle sidebar" said none of those. */
  toggleLabel: string;
}) {
  const pathname = usePathname();
  const { openFind, openShortcuts } = useShell();

  const prefs = parseSidebarPreferences(profile?.sidebarPreferences);
  const groups = visibleGroups(prefs, { role, capabilities });
  const showCounts = prefs.showCounts !== false;
  const counts: Partial<Record<SidebarItemId, number>> = {
    // Groups where somebody named you (#778). One per group, so the number is
    // how many rooms are waiting, not how many times you were named in them.
    teammates: mentionCount,
    // Visitors waiting for a person (#1083).
    inbox: waitingCount,
    "my-tasks": work?.myTasksDue,
    notifications: work?.unreadNotifications,
    alerts: alertCount,
  };
  const starred = work?.starredProjects ?? [];

  // Chat swaps the console's navigation for the Teammates roster and history
  // (see `ChatSidebarSlotHost`); Home, Find and the account row stay put.
  const chatMode = isChatPath(pathname);

  const scopedId = assistantIdFromPath(pathname);
  const currentSetup = scopedId
    ? assistantSectionFromPath(pathname)
    : pathname.startsWith("/setup/")
      ? pathname.slice("/setup/".length)
      : null;

  const toggleButton = (
    <Hint label={toggleLabel} side="right">
      <CieleButton variant="ghost" size="icon-sm"
        type="button"
        aria-label={toggleLabel}
        aria-expanded={!collapsed}
        onClick={onToggle}
        className="press-control text-muted-foreground hover:bg-muted hover:text-foreground flex size-7 shrink-0 items-center justify-center rounded-lg transition-colors"
      >
        <NavIcon icon={collapsed ? PanelLeftOpen : PanelLeftClose} size={16} />
      </CieleButton>
    </Hint>
  );

  // Expanded: the icon-only Find sits beside the toggle, in the org row. The
  // rail keeps its own bordered one below the avatar; a 60px column has no row
  // to share.
  const findIconButton = (
    <Hint label="Find… (F)" side="bottom">
      <CieleButton variant="ghost" size="icon-sm"
        type="button"
        aria-label="Find"
        aria-keyshortcuts="F Meta+K"
        onClick={openFind}
            onPointerEnter={prefetchFind}
            onFocus={prefetchFind}
        className="press-control text-muted-foreground hover:bg-muted hover:text-foreground flex size-7 shrink-0 items-center justify-center rounded-lg transition-colors"
      >
        <NavIcon icon={Search} size={16} />
      </CieleButton>
    </Hint>
  );

  /** A page's row, with what the person asked its rows to show. */
  const pageRow = (id: NavId, active?: boolean) => {
    const item = navItem(id);
    return (
      <NavRow
        key={id}
        icon={item.icon}
        label={item.label}
        href={item.href}
        collapsed={collapsed}
        active={active ?? navItemActive(item, pathname)}
        badge={showCounts ? (counts[id] ?? 0) : 0}
        urgent={id === "alerts"}
        hint={prefs.shortcutHints ? goLetter(id) : undefined}
      />
    );
  };

  // The SETUP sections belong to an Assistant, so they hang off the
  // row that *is* the Assistant: Overview when one is in scope, the
  // dashboard entry when none is. They used to be a group of their
  // own below a separator, which said nothing about whose sections
  // they were and left the editor rail floating between the console
  // pages and the org ones.
  // Unscoped they still lead to `/setup/<section>`, the "choose an
  // assistant to continue" picker, exactly as the flat group did.
  const assistantsRow = () => (
    <NavFoldGroup
      key="assistants"
      name="setup"
      label="assistant sections"
      collapsed={collapsed}
      row={
        scopedId ? (
          <NavRow
            key="overview"
            icon={Bot}
            label="Overview"
            href={`/assistants/${scopedId}`}
            collapsed={collapsed}
            // On the rail the sections are not drawn, so the row they
            // hang off is the one that says you are inside them.
            active={
              collapsed
                ? pathname.startsWith(`/assistants/${scopedId}`)
                : pathname === `/assistants/${scopedId}` && (!currentSetup || currentSetup === "overview")
            }
          />
        ) : (
          pageRow("assistants")
        )
      }
      items={SETUP_SECTIONS.map((section) => ({
        label: section.label,
        href: setupHref(scopedId, section.slug),
        icon: section.icon,
      }))}
      activeIndex={SETUP_SECTIONS.findIndex((section) => section.slug === currentSetup)}
    />
  );

  const projectsRow = () => (
    <NavFoldGroup
      key="projects"
      name="projects"
      label="starred projects"
      collapsed={collapsed}
      row={pageRow("projects")}
      items={starred.map((project) => ({
        label: project.name,
        href: `/projects/${project.id}/list`,
        icon: projectIcon(project.icon),
      }))}
      activeIndex={starred.findIndex((project) => pathname.startsWith(`/projects/${project.id}`))}
    />
  );

  const supportRow = () => (
      <DropdownMenu key="support">
        <DropdownMenuTrigger
          render={
            <button
              type="button"
              aria-label="Support"
              data-highlight-row
              className={`${rowClass(collapsed)} ${ROW_IDLE}`}
            />
          }
        >
          <NavIcon icon={LifeBuoy} size={16} />
          {!collapsed && <span className="truncate">Support</span>}
        </DropdownMenuTrigger>
        <DropdownMenuContent side="right" align="start" className="w-52">
          <DropdownMenuItem onClick={() => openShortcuts()}>
            <Keyboard className="size-4" /> Keyboard shortcuts
            <kbd className="text-muted-foreground ml-auto font-sans text-xs">?</kbd>
          </DropdownMenuItem>
          {SUPPORT_LINKS.map((link) =>
            "href" in link && link.href ? (
              <DropdownMenuItem
                key={link.label}
                render={
                  <a
                    href={link.href}
                    target="_blank"
                    rel="noopener noreferrer"
                  />
                }
              >
                <link.icon className="size-4" /> {link.label}
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem key={link.label} disabled>
                <link.icon className="size-4" /> {link.label}
                <span className="text-muted-foreground ml-auto text-xs">
                  Soon
                </span>
              </DropdownMenuItem>
            )
          )}
        </DropdownMenuContent>
      </DropdownMenu>
  );

  const itemRow = (id: SidebarItemId) => {
    switch (id) {
      case "assistants":
        return assistantsRow();
      case "projects":
        return starred.length > 0 ? projectsRow() : pageRow(id);
      case "support":
        return supportRow();
      case "settings":
        return pageRow(id, false);
      default:
        return pageRow(id);
    }
  };

  return (
    <div className="flex h-full min-h-0 w-full flex-col">
      {/* Org identity (Vercel's organization row). Collapsed rail leads
          with the toggle button so it's the very first control in the
          sidebar. */}
      <div
        // `items-center` matters on the rail: the column is 60px wide and
        // every row below is a 36px box centred in it, so a header whose
        // children merely start after `px-2` sat 4px to the left of the whole
        // nav. Every control in the rail now shares one vertical axis.
        // Expanded, the row sits on the frame beside the workspace panel and
        // lines up with the top bar inside it: the panel is inset by
        // `--shell-gap`, so the row is that inset taller than the bar's `h-14`.
        className={`flex items-center ${
          collapsed
            ? // The rail's header is the expanded one's height (the
              //  workspace panel's inset plus the top bar's `h-14`), so
              // the rule under it continues the top bar's bottom border.
              "h-[calc(3.5rem+var(--shell-gap))] shrink-0 flex-col justify-center px-2 pt-[var(--shell-gap)]"
            : "h-[calc(3.5rem+var(--shell-gap))] shrink-0 gap-2.5 px-4 pt-[var(--shell-gap)]"
        }`}
      >
        {/* On the icon rail the Organization's avatar is the whole header:
            Find and the widen control move into the top bar, beside the
            page they act on, exactly where they sit when the sidebar is
            hidden. */}
        {collapsed ? (
          <>
            <OrgAvatarSwitcher
              orgId={orgId}
              orgName={orgName}
              orgLogoUrl={orgLogoUrl}
              organizations={organizations}
              role={role}
              demo={demo}
              collapsed={collapsed}
            />
          </>
        ) : (
          <>
            <OrgAvatarSwitcher
              orgId={orgId}
              orgName={orgName}
              orgLogoUrl={orgLogoUrl}
              organizations={organizations}
              role={role}
              demo={demo}
              collapsed={collapsed}
            />
            {findIconButton}
            {toggleButton}
          </>
        )}
      </div>

      <QuickLinks
        pathname={pathname}
        collapsed={collapsed}
      />

      {/* On the icon rail Find lives in the top bar with the expand control;
          expanded, it is the icon beside the toggle above. */}
      {chatMode ? (
        <ChatSidebarSlotHost collapsed={collapsed} />
      ) : (
      <nav
        aria-label="Main navigation"
        data-foley-scroll=""
        className={`no-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain pb-3 ${
          collapsed ? "px-2" : "px-3 pt-3"
        }`}
      >
        <HoverHighlight>

        {groups.map((group, index) => (
          <NavSection key={group.id} label={group.label} collapsed={collapsed} first={index === 0}>
            {group.items.map((item) => itemRow(item.id))}
          </NavSection>
        ))}
        </HoverHighlight>
      </nav>
      )}

      <NewChatButton collapsed={collapsed} account={{ profile, email, role: role ?? null, demo }} />

    </div>
  );
}

/** The platform and component library share the sidebar's interaction frame. */
export function AppSidebar(props: AppSidebarProps) {
  const {
    sidebarDocked, setSidebarDocked, sidebarWidth, setSidebarWidth,
    navDrawerOpen, setNavDrawerOpen,
  } = useShell();
  const inSettings = isSettingsPath(usePathname());

  return (
    <SidebarFrame
      desktopClassName="desktop-sidebar"
      mobileNavigation={<MobileNavigation access={props} sidebar={parseSidebarPreferences(props.profile?.sidebarPreferences)} />}
      docked={sidebarDocked}
      setDocked={setSidebarDocked}
      width={sidebarWidth}
      setWidth={setSidebarWidth}
      drawerOpen={navDrawerOpen}
      setDrawerOpen={setNavDrawerOpen}
      renderContent={(options) =>
        // Settings swaps the whole sidebar for its own list, Home row included.
        inSettings ? (
          <Suspense fallback={null}>
            <SettingsNavList access={{ role: props.role, capabilities: props.capabilities }} demo={props.demo} />
          </Suspense>
        ) : (
          <SidebarContent {...props} {...options} />
        )
      }
    />
  );
}
