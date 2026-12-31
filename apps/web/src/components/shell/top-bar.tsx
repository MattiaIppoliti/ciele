"use client";

import type { OperatorStatus } from "@agent-hub/core";
import { isPublicDemo } from "@/lib/demo/mode";
import { OperatorStatusToggle } from "@/components/shell/operator-status";
import type { SidebarCounts } from "@/lib/operator-presence";
import { prefetchFind } from "@/lib/find-client";
import { useEffect, useSyncExternalStore } from "react";
import { PanelLeftOpen, Search } from "lucide-react";
import { Badge } from "@agent-hub/ui";
import { Button as CieleButton, Hint } from "@agent-hub/ui";
import { NavIcon } from "@/components/ui/nav-icon";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/motion/breadcrumb";
import { ScopeSwitcher } from "@/components/shell/scope-switcher";
import { DeveloperPanelButton } from "@/components/developer-panel/developer-panel-button";
import { useShell, useShellAssistants } from "@/components/shell/shell-provider";
import { PortalSlot, TOP_BAR_SLOT } from "@/components/shell/slot-portal";
import { DEFAULT_WIDTH, isRailWidth } from "@/components/shell/sidebar-drag";
import { breadcrumbTrail, documentTitle } from "@/components/shell/breadcrumb-trail";
import { assistantIdFromPath } from "@/components/shell/nav";
import { useTopBarContent } from "@/components/shell/top-bar-slots";
import { isSettingsPath } from "@/components/settings/settings-nav";
import { usePathname } from "next/navigation";

const subscribeNoop = () => () => {};

/** True on the machine's own loopback host. The server snapshot says "local"
 * too, so the demo badge never flashes in before hydration decides. */
function useIsLocalhost(): boolean {
  return useSyncExternalStore(
    subscribeNoop,
    () => ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname),
    () => true
  );
}

/** Global top bar: scope switcher on the left, page title centered. */
export function TopBar({
  demo,
  operatorId = null,
  operatorStatus = null,
  sidebarCounts = null,
}: {
  demo: boolean;
  /** The signed-in Member, when their Role lets them answer Visitors. */
  operatorId?: string | null;
  /** Their Available/Away status as the layout read it, null when it could not. */
  operatorStatus?: OperatorStatus | null;
  /** What the sidebar shows, for the operator heartbeat to compare with. */
  sidebarCounts?: Promise<SidebarCounts> | null;
}) {
  const {
    sidebarDocked,
    setSidebarDocked,
    sidebarWidth,
    setSidebarWidth,
    navDrawerOpen,
    setNavDrawerOpen,
    openFind,
  } = useShell();
  const pathname = usePathname();
  const { title, actions, form, crumbLabel } = useTopBarContent();
  const trail = breadcrumbTrail(pathname, crumbLabel);
  // The trail is the page's name, so it is also the tab's (#1073). Next's
  // metadata writes the root title into <head> after hydration on a hard load,
  // so the title is held rather than set once.
  // An Assistant's sections share labels, so the title names the Assistant.
  // The bar already waits for this list (the scope switcher reads it), so
  // reading it here adds no wait.
  const assistants = useShellAssistants();
  const scopedId = assistantIdFromPath(pathname);
  const assistantName = scopedId ? assistants.find((a) => a.id === scopedId)?.title : null;
  const tabTitle = documentTitle(trail, pathname, assistantName, crumbLabel !== null);
  useEffect(() => {
    const apply = () => {
      if (document.title !== tabTitle) document.title = tabTitle;
    };
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, [tabTitle]);
  const isLocalhost = useIsLocalhost();
  // Desktop layouts put Find and the sidebar control in the bar when the
  // sidebar is hidden or reduced to its icon rail. Touch layouts always show
  // Find here and use the bottom dock for navigation.
  const onRail = sidebarDocked && isRailWidth(sidebarWidth);
  const navInBar = !sidebarDocked || onRail;

  return (
    <header className="relative flex min-h-14 shrink-0 items-center gap-2 border-b pr-[max(0.5rem,env(safe-area-inset-right))] pl-[max(0.5rem,env(safe-area-inset-left))] sm:gap-3 sm:pr-[max(1rem,env(safe-area-inset-right))] sm:pl-[max(1rem,env(safe-area-inset-left))]">
      {/* The controls share one group. Touch styles hide the sidebar toggles
          and keep Find visible with a 44 px target on phones and tablets. */}
      <div className="flex shrink-0 items-center gap-0.5">
        <CieleButton variant="ghost" size="icon-sm"
          type="button"
          aria-label="Open navigation"
          data-desktop-nav-toggle
          aria-expanded={navDrawerOpen}
          onClick={() => setNavDrawerOpen(true)}
          className="press-control text-muted-foreground hover:bg-muted hover:text-foreground z-10 flex size-9 shrink-0 items-center justify-center rounded-lg transition-colors md:hidden"
        >
          <NavIcon icon={PanelLeftOpen} size={16} />
        </CieleButton>
        {navInBar && (
          <Hint label={onRail ? "Expand sidebar" : "Show sidebar"}>
            <CieleButton variant="ghost" size="icon-sm"
              type="button"
              aria-label={onRail ? "Expand sidebar" : "Show sidebar"}
              data-desktop-nav-toggle
              aria-expanded={false}
              onClick={() =>
                onRail ? setSidebarWidth(DEFAULT_WIDTH) : setSidebarDocked(true)
              }
              className="press-control text-muted-foreground hover:bg-muted hover:text-foreground z-10 hidden size-8 shrink-0 items-center justify-center rounded-lg transition-colors md:flex"
            >
              <NavIcon icon={PanelLeftOpen} size={16} />
            </CieleButton>
          </Hint>
        )}
        <Hint label="Find… (F)">
          <CieleButton variant="ghost" size="icon-sm"
            type="button"
            aria-label="Find"
            aria-keyshortcuts="F Meta+K"
            onClick={openFind}
            onPointerEnter={prefetchFind}
            onFocus={prefetchFind}
            className={`shell-find-trigger press-control text-muted-foreground hover:bg-muted hover:text-foreground z-10 size-9 shrink-0 items-center justify-center rounded-lg transition-colors md:size-8 ${
              navInBar ? "flex" : "flex md:hidden"
            }`}
          >
            <NavIcon icon={Search} size={16} />
          </CieleButton>
        </Hint>
      </div>
      {navInBar && (
        <div className="bg-border hidden h-5 w-px shrink-0 md:block" />
      )}
      {/* One shrinkable group: on a phone the switcher and the page title share
          whatever Find and the actions leave, each truncating in
          place rather than pushing the row wider than the screen. */}
      <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
        {/* Settings belongs to the Member and the Organization, not to an Assistant. */}
        {!isSettingsPath(pathname) && <ScopeSwitcher />}
        {/* A page may supply its own trail (Teammate Configure, whose links
            ask about unsaved edits first); every other page gets the one the
            route derives. */}
        {title ? (
          <>
            <span
              aria-hidden
              className="text-muted-foreground/50 shrink-0 text-lg font-light select-none"
            >
              /
            </span>
            <div className="min-w-0 truncate text-sm font-medium">{title}</div>
          </>
        ) : (
          // The trail starts at the second level: the scope switcher is the
          // first, and the page is the rest of it. The bar outlives navigation,
          // so keying each item on its place animates a page in or out as you
          // open or leave a detail. When a page's own controls leave little
          // room, the ancestors give way first and the page keeps its name.
          <Breadcrumb className="@container/trail min-w-0 flex-1 overflow-hidden md:min-w-28">
            <BreadcrumbList className="flex-nowrap">
              {trail.map((crumb, index) => (
                <BreadcrumbItem
                  key={crumb.key}
                  className={index < trail.length - 1 ? "shrink-[4] @max-[13rem]/trail:hidden" : undefined}
                >
                  {index === 0 ? isSettingsPath(pathname) ? null : (
                    <span
                      aria-hidden
                      className="text-muted-foreground/50 shrink-0 text-lg font-light select-none"
                    >
                      /
                    </span>
                  ) : (
                    <BreadcrumbSeparator />
                  )}
                  {crumb.href ? (
                    <BreadcrumbLink href={crumb.href}>
                      <span className="truncate">{crumb.label}</span>
                    </BreadcrumbLink>
                  ) : (
                    <BreadcrumbPage>
                      <span className="truncate">{crumb.label}</span>
                    </BreadcrumbPage>
                  )}
                </BreadcrumbItem>
              ))}
            </BreadcrumbList>
          </Breadcrumb>
        )}
      </div>
      {/* Pages mount their search, filters and export here through
          `SlotPortal`, so the breadcrumb is the title and the controls share
          its row instead of sitting under it. */}
      <div data-top-bar-controls className="flex min-w-0 shrink-0 items-center gap-2">
        <PortalSlot
          id={TOP_BAR_SLOT}
          className="z-10 flex min-w-0 shrink-0 items-center gap-2"
        />
        <div className="z-10 flex shrink-0 items-center gap-1 sm:gap-2">
          {actions}
          {form}
          {operatorId && <OperatorStatusToggle key={operatorId} memberId={operatorId} initialStatus={operatorStatus} sidebarCounts={sidebarCounts} />}
          <DeveloperPanelButton />
          {demo && !isLocalhost && !isPublicDemo() && (
            <Badge variant="secondary" className="text-muted-foreground">
              {/* The full sentence needs room the phone header doesn't have. */}
              <span className="hidden lg:inline">
                Demo data, Supabase not configured
              </span>
              <span className="lg:hidden">Demo</span>
            </Badge>
          )}
        </div>
      </div>
    </header>
  );
}
