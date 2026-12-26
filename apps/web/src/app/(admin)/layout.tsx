import { can } from "@/lib/rbac";
import { ConsoleGate } from "@/components/shell/console-gate";
import { TablePreferenceScope } from "@/components/ui/table-preferences";
import { sidebarWork } from "@/lib/work/sidebar-work";
import { Suspense } from "react";
import { devKey } from "@/lib/dev-key";
import { AppSidebar } from "@/components/app-sidebar";
import { NotificationDock } from "@/components/notifications/notification-dock";
import { ShellProvider } from "@/components/shell/shell-provider";
import { findScopeKey } from "@/lib/find-index";
import { ThreadPreferencesProvider } from "@/components/thread-preferences";
import { DateFormatProvider } from "@/components/date-format-provider";
import { StartPageProvider } from "@/components/start-page-provider";
import { readDateFormat } from "@/lib/server-dates";
import { readStartPage } from "@/lib/server-start-page";
import { ThemeProvider } from "@/components/theme-provider";
import { PendingActivationBanner } from "@/components/shell/pending-activation-banner";
import { OfflineBanner } from "@/components/shell/offline-banner";
import { RememberPage } from "@/components/shell/remember-page";
import { isPublicDemo } from "@/lib/demo/mode";
import { DemoBanner } from "@/components/demo/demo-banner";
import { TopBar } from "@/components/shell/top-bar";
import { DeveloperPanelLauncher } from "@/components/developer-panel/developer-panel-launcher";
import { PortalSlot, RIGHT_RAIL_SLOT } from "@/components/shell/slot-portal";
import { StaticIcons } from "@/components/ui/animated-icon";
import { TooltipProvider } from "@agent-hub/ui";
import { FeedbackProvider } from "@agent-hub/ui/feedback";
import { requirePageMember } from "@/lib/authz";
import { runOperation } from "@/lib/operations";
import { getOperatorStatusOp, notificationTriageOp } from "@ciele/ops";
import { channelMentions, readSidebarCounts, waitingConversations } from "@/lib/sidebar-counts";
import type { AssistantSummary } from "@/components/shell/nav";
// The charts' own stylesheets, loaded with the shell. Left to the pages that
// draw charts, they are fetched during the navigation there, and React keeps
// the page behind its skeleton until they apply, even when it was prefetched.
import "@/components/charts/arc/theme.css";
import "@/components/insights/analytics-card.module.css";
import "./interface-fonts.css";

/**
 * A shell read kicked off by the layout (not awaited) and resolved lazily by
 * the client via use(). A redirecting render (no session/org) rejects it, and
 * the redirect itself surfaces through the loaders below, so the client just
 * gets `fallback`. A genuine read failure degrades the same way, but logged:
 * the shell should not take the whole route down over one of these.
 */
function shellRead<T>(
  what: string,
  read: (ctx: Awaited<ReturnType<typeof requirePageMember>>) => T | PromiseLike<T>,
  fallback: T
): Promise<T> {
  return requirePageMember()
    .then(read)
    .catch((error: unknown) => {
      const digest = (error as { digest?: string } | null)?.digest;
      if (typeof digest !== "string" || !digest.startsWith("NEXT_")) {
        console.error(`Admin shell: ${what} read failed`, error);
      }
      return fallback;
    });
}

/**
 * The admin shell. It awaits two cookies and nothing else, because
 * those are already in the request: awaiting session + shell reads here would hold the entire response (page included) hostage to the slowest
 * bootstrap query, since a layout's own awaits sit above every Suspense
 * boundary — the per-route loading.tsx skeletons can only appear once the
 * layout has resolved. Instead the static frame renders immediately and each
 * region below awaits what it needs inside its own boundary; requirePageMember
 * is React-cache()-memoized, so the loaders and the page share one bootstrap.
 */
export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // The Find palette and scope switcher need the org's assistants.
  const assistants: Promise<AssistantSummary[]> = shellRead(
    "assistants",
    (ctx) => ctx.reads.assistantShellSummaries(),
    []
  );

  // Who the Find palette is answering for. Its browser store is kept for the
  // life of the tab, so when this changes (another Organization, another
  // Member, a new Role) what it holds belongs to someone else and is dropped.
  const findScope: Promise<string> = shellRead(
    "Find scope",
    ({ organizationId, session }) =>
      findScopeKey({ organizationId, userId: session.userId, role: session.role ?? null }),
    ""
  );

  const access = shellRead(
    "Capabilities",
    ({ session }) => ({ role: session.role ?? null, capabilities: session.capabilities }),
    { role: null, capabilities: [] as string[] }
  );

  const tableScope = shellRead("Table preferences", ({ organizationId, session }) => `${organizationId}:${session.userId}`, "");

  return (
    <TablePreferenceScope scope={tableScope}>
    <DateFormatProvider initial={await readDateFormat()}>
    <StartPageProvider initial={await readStartPage()}>
    <ThemeProvider scope="admin">
      {/* Interface sounds + haptics (#817). Here and in the marketing
          layout, never in the root layout: the widget inherits only the
          root, and that placement is what keeps it silent. */}
      <FeedbackProvider soundSet="bencho">
      <TooltipProvider delay={300}>
        <ShellProvider assistants={assistants} findScope={findScope}>
        <ThreadPreferencesProvider scope={findScope}>
          {/* The siblings below are keyed in development only, for the root
              layout's reason (lib/dev-key.ts). */}
          <div className="bg-shell text-foreground flex h-full">
            <a
              key={devKey("skip-link")}
              href="#main-content"
              className="bg-foreground text-background focus-visible:ring-ring sr-only rounded-md px-3 py-2 text-sm font-medium shadow-strong focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[100] focus-visible:ring-2 focus-visible:ring-offset-2"
            >
              Skip to main content
            </a>
            <Suspense
              key={devKey("sidebar")}
              fallback={
                <div className="desktop-sidebar shell-edge hidden w-60 shrink-0 md:block" />
              }
            >
              <SidebarLoader />
            </Suspense>
            {/* The top bar, the page and the right rail all live inside this
                one panel. The layout style lifts it off the frame, rounded,
                or draws it flat beside the sidebar; phones are always flat. */}
            <div
              key={devKey("workspace")}
              className="admin-workspace"
            >
              <div className="admin-panel">
                <Suspense key={devKey("top-bar")} fallback={<div className="h-14 shrink-0 border-b" />}>
                  <TopBarLoader />
                </Suspense>
                {/* Managed edition only: inert on a self-host (#444). */}
                <Suspense key={devKey("activation-banner")} fallback={null}>
                  <ActivationBannerLoader />
                </Suspense>
                <DemoBanner />
                <OfflineBanner />
                {/* The workspace. The right rail has one occupant at a time
                    (#754): the Developer Panel, docked outside this panel on
                    the frame, or the Assistant editor's live Preview, which
                    docks inside `main` from the assistant layout. */}
                <div key={devKey("content")} className="flex min-h-0 min-w-0 flex-1">
                  <main
                    key={devKey("main")}
                    id="main-content"
                    tabIndex={-1}
                    className="bg-content @container min-h-0 min-w-0 flex-1 overflow-hidden focus:outline-none"
                  >
                    <StaticIcons>
                      <Suspense fallback={null}>
                        <ConsoleGate access={access}>{children}</ConsoleGate>
                      </Suspense>
                    </StaticIcons>
                  </main>
                </div>
              </div>
            </div>
            <Suspense key={devKey("remember-page")} fallback={null}>
              <RememberPage />
            </Suspense>
            {/* The left sidebar's mirror, on the frame beside the workspace
                panel rather than inside it (#754). */}
            <DeveloperPanelLauncher key={devKey("developer-panel")} />
            <PortalSlot id={RIGHT_RAIL_SLOT} className="contents" />
            {/* Not in the public demo: a stack over the composer is the first
                thing a visitor would see, and nobody there can clear it. */}
            {!isPublicDemo() && (
              <Suspense key={devKey("notification-dock")} fallback={null}>
                <NotificationDockLoader />
              </Suspense>
            )}
          </div>
        </ThreadPreferencesProvider>
        </ShellProvider>
      </TooltipProvider>
      </FeedbackProvider>
    </ThemeProvider>
    </StartPageProvider>
    </DateFormatProvider>
    </TablePreferenceScope>
  );
}

async function SidebarLoader() {
  const { session, organizationId, reads } = await requirePageMember();
  const [alertCount, mentions, work, waiting] = await Promise.all([
    reads.activeAlertCount(),
    channelMentions(),
    sidebarWork(),
    // Best effort, like the work counts: a shell must render one migration
    // behind (#1083's columns not applied yet reads as nobody waiting).
    waitingConversations().catch(() => []),
  ]);
  return (
    <AppSidebar
      orgId={organizationId}
      orgName={session.organization.name}
      orgLogoUrl={session.organization.logoUrl}
      organizations={session.organizations}
      email={session.email}
      role={session.role}
      capabilities={session.capabilities}
      demo={session.demo}
      profile={session.profile}
      alertCount={alertCount}
      mentionCount={mentions.length}
      waitingCount={waiting.length}
      work={work}
    />
  );
}

async function TopBarLoader() {
  const { session, reads } = await requirePageMember();
  const operatorId = can(session, "inbox:operate") ? session.userId : null;
  // The operator's Available/Away status, read here with the shell rather
  // than by a Server Action the client fires on mount: an action's response is
  // applied by the router, and one landing while a page was still streaming a
  // notFound() or a redirect() crashed that page. Best effort, like the other
  // shell reads: a failed read hides the switch, as it did before.
  const operatorStatus = operatorId
    ? await runOperation(getOperatorStatusOp, {}).then(
        ({ status }) => status,
        () => null
      )
    : null;
  // The counts the sidebar beside this bar is showing, for the operator's
  // heartbeat to compare with. Not awaited: a badge must not hold the bar.
  const sidebarCounts = operatorId ? readSidebarCounts(reads.activeAlertCount) : null;
  return (
    <TopBar
      demo={session.demo}
      operatorId={operatorId}
      operatorStatus={operatorStatus}
      sidebarCounts={sidebarCounts}
    />
  );
}

async function ActivationBannerLoader() {
  const { organizationId } = await requirePageMember();
  return <PendingActivationBanner organizationId={organizationId} />;
}

async function NotificationDockLoader() {
  const { reads, session } = await requirePageMember();
  const [mentions, ingestionActive, work] = await Promise.all([
    channelMentions(),
    reads.ingestionInFlight(),
    // Best effort: the shell must not fall over in the deploy window before
    // the work migration lands, or for a session that has no Member row.
    runOperation(notificationTriageOp, { unreadOnly: true, limit: 20 }).catch(() => []),
  ]);
  return (
    <NotificationDock
      mentions={mentions}
      work={work}
      viewerId={session.userId}
      ingestionActive={ingestionActive}
    />
  );
}
