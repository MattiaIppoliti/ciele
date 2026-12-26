"use client";

import dynamic from "next/dynamic";
import { ChevronsUpDown, LayoutGrid } from "lucide-react";
import { PreviewPane } from "@/components/home/preview-panes";
import { PreviewSidebar } from "@/components/home/preview-sidebar";
import { cn } from "@/lib/utils";
import type { FeatureShot } from "@/components/marketing/feature-catalog";
import {
  AlertsMock,
  DevelopersMock,
  AuthenticationMock,
  FlowsMock,
  KnowledgeMock,
  PublishingMock,
} from "@/components/marketing/feature-mocks";

/* The screenshot on a feature page: the admin shell drawn in real DOM rather
   than captured as an image, so it stays crisp, follows the visitor's theme,
   and cannot drift out of date the way a PNG does. Mostly static by design,
   the home page owns the fully interactive version of this mock; only the
   Knowledge mock's view tabs respond to clicks. The window is hidden from
   assistive tech, so nothing in it may take keyboard focus: every other shot is
   `inert`, and Knowledge keeps the pointer but loses its tab stops. */

function dropTabStops(node: HTMLDivElement | null) {
  node?.querySelectorAll<HTMLElement>("a, button, input").forEach((control) => {
    control.tabIndex = -1;
  });
}

/* The one animated shot: a Teammate answering a colleague. Its own chunk, it
   pulls the real chat components the rest of the marketing bundle never needs. */
const TeammateChatDemo = dynamic(
  () => import("./teammate-chat-demo").then((module) => module.TeammateChatDemo),
  { ssr: false, loading: () => <div className="bg-muted/40 h-full" /> }
);

const MOCKS = {
  knowledge: KnowledgeMock,
  flows: FlowsMock,
  publishing: PublishingMock,
  authentication: AuthenticationMock,
  alerts: AlertsMock,
  developers: DevelopersMock,
} as const;

export function FeatureWindow({ shot, label }: { shot: FeatureShot; label: string }) {
  // Which sidebar row reads as current: an org-wide screen, or the editor
  // section this feature lives in.
  // The Teammates shot is animated, so it is not one of the mock's panes and
  // names its row directly; so does Alerts, which has no pane there.
  const activeGlobal: string | null =
    shot.kind === "pane" ? shot.view : shot.kind === "teammates" ? "Teammates" : shot.mock === "alerts" ? "Alerts" : null;
  const activeSetup =
    shot.kind === "mock"
      ? { knowledge: "knowledge", flows: "flows", publishing: "publish", authentication: "authentication", alerts: null, developers: "flows" }[
          shot.mock
        ]
      : null;

  const Mock = shot.kind === "mock" ? MOCKS[shot.mock] : null;

  // The animated chat keeps more of itself: its lower third is where the
  // answer streams, so the dissolve starts later than on the static shots.
  const animated = shot.kind === "teammates";
  const flows = shot.kind === "mock" && shot.mock === "flows";
  const clickable = shot.kind === "mock" && shot.mock === "knowledge";
  const maskStop = animated ? "80%" : flows ? "76%" : "62%";

  return (
    <div
      aria-hidden
      inert={!clickable}
      ref={clickable ? dropTabStops : undefined}
      data-foley-silent=""
      /* Masked at the foot rather than cut: the screen is a window onto a
         product that keeps going, so it dissolves into the page instead of
         ending on a border. The mask takes the border and shadow with it,
         which is the whole point, any hard edge would read as the bottom. */
      style={{
        maskImage: `linear-gradient(to bottom, black ${maskStop}, transparent 100%)`,
        WebkitMaskImage: `linear-gradient(to bottom, black ${maskStop}, transparent 100%)`,
      }}
      className={cn(
        "console-mock bg-shell text-foreground flex overflow-hidden rounded-2xl border",
        flows ? "h-[500px] sm:h-[640px]" : "h-[420px] sm:h-[520px]"
      )}
    >
      {/* Sidebar, hidden on phones, where it would leave no room for the pane. */}
      <PreviewSidebar current={activeGlobal} setup={activeSetup} compact className="hidden w-52 md:flex" />

      <div className="bg-content flex min-w-0 flex-1 flex-col md:my-(--shell-gap,0px) md:rounded-l-(--shell-radius,0px) md:border md:border-r-0">
        <header className="flex h-12 shrink-0 items-center gap-3 border-b px-4 text-sm font-medium">
          <LayoutGrid strokeWidth={1.5} className="text-muted-foreground size-4" />
          <span className="hidden sm:inline">All Assistants</span>
          <ChevronsUpDown strokeWidth={1.5} className="text-muted-foreground size-3.5" />
          <span className="text-muted-foreground/50 text-lg font-light">/</span>
          <span>{label}</span>
        </header>
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {shot.kind === "teammates" ? (
            <TeammateChatDemo />
          ) : Mock ? (
            <Mock />
          ) : shot.kind === "pane" ? (
            <PreviewPane view={{ kind: "global", label: shot.view }} />
          ) : null}
        </div>
      </div>
    </div>
  );
}
