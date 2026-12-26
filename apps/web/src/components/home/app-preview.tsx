"use client";

import { useEffect, useState } from "react";
import { ChevronsUpDown, Code2, LayoutGrid } from "lucide-react";
import { loadAnimatedIcons } from "@/components/home/animated-icons";
import { PREVIEW_SETUP_SECTIONS } from "@/components/home/preview-nav";
import { ASSISTANTS, nextView, type View } from "@/components/home/preview-model";
import { PaneActions, PreviewPane } from "@/components/home/preview-panes";
import { PreviewSidebar } from "@/components/home/preview-sidebar";
import { MockButton, PreviewIcon, keepFocusOut } from "@/components/home/preview-ui";
import { useAmbientActive } from "@/components/home/use-in-viewport";
import { cn } from "@/lib/utils";

/* Live replica of the console for the marketing hero's tilted plane, real DOM
   instead of a scaled screenshot (crisp at any angle), with the app's own
   icons. It is a pure visual mock: nothing links into the app. The sidebar
   swaps the main pane between faked views so visitors can poke around a
   believable product without touching real routes or data. SETUP sections all
   land on the same "choose an assistant" picker, mirroring /setup/<section>.

   `console-mock` (globals.css) dresses it in the console's own dark tokens,
   which the marketing pages do not carry.

   The mock's data and idle view-cycling reducer live in preview-model.ts
   (pure, node-tested), the sidebar in preview-sidebar.tsx, the panes in
   preview-panes.tsx. This file owns only the interactive shell. */

/** What the console's breadcrumb reads on a view, parent first. */
function crumbs(view: View): string[] {
  if (view.kind === "setup") {
    return [PREVIEW_SETUP_SECTIONS.find((section) => section.slug === view.slug)?.label ?? "Setup"];
  }
  if (view.label === "Library") return ["Library", "Websites"];
  if (view.label === "Teammates") return ["Teammates", "Launch week"];
  return [view.label];
}

export function HomeAppPreview({ compact = false }: { compact?: boolean }) {
  const [view, setView] = useState<View>({ kind: "global", label: "Assistants" });
  // Scope switcher ("All Assistants" ⌄): null means org-wide scope.
  const [scope, setScope] = useState<string | null>(null);
  const [scopeOpen, setScopeOpen] = useState(false);
  // Idle showcase: while the cursor is outside the mock it cycles through
  // every global view every 1.5s; hovering pauses it so visitors can
  // explore on their own. Wherever they left off, cycling resumes from
  // the next global view.
  const [hovered, setHovered] = useState(false);

  // Idle cycling runs only while this instance is on screen and motion is
  // allowed. The enclosing PreviewStage / MobileAppPreview computes that from
  // a non-transformed ancestor (IntersectionObserver can't read this mock's
  // own visibility through the hero's 3D transform) and passes it down here;
  // the CSS-hidden instance the hero mounts for the other breakpoint reports
  // not-visible, so it stays paused. Null = no stage → treat as active.
  const active = useAmbientActive();

  useEffect(() => {
    if (hovered || !active) return;
    const id = setInterval(() => {
      setScopeOpen(false);
      setView((current) => nextView(current));
    }, 1500);
    return () => clearInterval(id);
  }, [hovered, active]);

  // The console's glyphs are not lucide's, so the desktop mock does not wait for
  // a pointer to load them: once it is on screen and the page has settled. The
  // phone keeps the plain ones until it is touched.
  useEffect(() => {
    if (compact || !active) return;
    const id = setTimeout(loadAnimatedIcons, 1000);
    return () => clearTimeout(id);
  }, [compact, active]);

  const select = (next: View) => {
    setView(next);
    setScopeOpen(false);
  };
  const pickScope = (title: string | null) => {
    setScope(title);
    setScopeOpen(false);
  };
  const path = crumbs(view);

  return (
    <div
      // A drawing of a UI: its fake rows must not sound like real ones.
      data-foley-silent=""
      onPointerEnter={() => {
        setHovered(true);
        loadAnimatedIcons();
      }}
      onPointerLeave={() => setHovered(false)}
      className={cn(
        "console-mock bg-shell text-foreground flex overflow-hidden rounded-xl border text-base",
        compact ? "h-[480px] w-[560px]" : "h-[900px] w-[1600px]"
      )}
    >
      <PreviewSidebar
        current={view.kind === "global" ? view.label : null}
        setup={view.kind === "setup" ? view.slug : null}
        onSelect={select}
        compact={compact}
        className={compact ? "w-44" : "w-60"}
      />

      <div className={cn("min-w-0 flex-1", !compact && "p-(--shell-gap,0px) pl-0")}>
        <div
          className={cn(
            "bg-content flex h-full flex-col overflow-hidden",
            compact ? "border-l" : "rounded-(--shell-radius,0px) border"
          )}
        >
          <header className="relative z-20 flex h-14 shrink-0 items-center gap-3 border-b px-4 text-sm">
            <div className="relative shrink-0">
              <button
                type="button"
                onClick={() => setScopeOpen((open) => !open)}
                onMouseDown={keepFocusOut}
                className="hover:bg-muted flex h-8 items-center gap-2 rounded-lg px-2 font-medium transition-colors"
              >
                <PreviewIcon icon={LayoutGrid} className="text-muted-foreground" />
                {!compact && (scope ?? "All Assistants")}
                <PreviewIcon icon={ChevronsUpDown} size={14} className="text-muted-foreground" />
              </button>

              {scopeOpen && (
                <div className="bg-popover absolute top-9 left-0 w-64 rounded-xl border p-1 shadow-lg">
                  <ScopeRow title="All Assistants" selected={scope === null} onClick={() => pickScope(null)} />
                  <div className="my-1 border-t" />
                  {ASSISTANTS.map((assistant) => (
                    <ScopeRow
                      key={assistant.id}
                      title={assistant.title}
                      nickname={assistant.nickname}
                      selected={scope === assistant.title}
                      onClick={() => pickScope(assistant.title)}
                    />
                  ))}
                </div>
              )}
            </div>

            <span className="text-muted-foreground/50 text-lg font-light">/</span>
            {path.map((label, index) => (
              <span key={label} className="flex items-center gap-3 font-medium whitespace-nowrap">
                {index > 0 && <span className="text-muted-foreground/50 font-light">›</span>}
                <span className={cn(index < path.length - 1 && "text-muted-foreground")}>{label}</span>
              </span>
            ))}

            {!compact && (
              <div className="ml-auto flex items-center gap-2">
                <PaneActions view={view} />
                <MockButton icon={<span className="size-2 rounded-full bg-emerald-500" />}>Available</MockButton>
                <Code2 strokeWidth={1.5} className="text-muted-foreground mx-1.5 size-4" />
              </div>
            )}
          </header>

          {/* Keyed on the view so every swap remounts and replays the
              fade/slide-in, keeps the idle cycling from feeling choppy. */}
          <div
            key={view.kind === "global" ? view.label : view.slug}
            className="animate-in fade-in slide-in-from-bottom-2 flex min-h-0 flex-1 flex-col duration-500"
          >
            <PreviewPane view={view} />
          </div>
        </div>
      </div>
    </div>
  );
}

function ScopeRow({
  title,
  nickname,
  selected,
  onClick,
}: {
  title: string;
  nickname?: string;
  selected: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      onMouseDown={keepFocusOut}
      className={cn(
        "hover:bg-muted flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm",
        selected && "bg-muted"
      )}
    >
      {nickname ? (
        <span className="bg-primary/80 size-3.5 shrink-0 rounded-full" />
      ) : (
        <PreviewIcon icon={LayoutGrid} size={14} />
      )}
      <span className="min-w-0">
        <span className="block truncate font-medium">{title}</span>
        {nickname && <span className="text-muted-foreground block truncate text-xs">{nickname}</span>}
      </span>
    </button>
  );
}
