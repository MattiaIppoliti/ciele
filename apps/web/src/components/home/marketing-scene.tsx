"use client";

import type { ReactNode, Ref, UIEventHandler } from "react";
import { cn, ProgressiveBlur } from "@agent-hub/ui";
import { HeroClouds } from "@/components/home/hero-clouds";

/** Shared scroll surface and opening cloud pair for public marketing pages. */
export function MarketingScene({
  children,
  className,
  onScroll,
  showClouds = true,
  compactClouds = false,
  motionPaused = false,
  ref,
}: {
  children: ReactNode;
  className?: string;
  onScroll?: UIEventHandler<HTMLDivElement>;
  showClouds?: boolean;
  compactClouds?: boolean;
  /** The Visitor pressed the pause control: home.css holds every CSS loop
   *  under this surface where it is (see motion-pause.ts). */
  motionPaused?: boolean;
  ref?: Ref<HTMLDivElement>;
}) {
  return (
    // Focusable from script, so the shell can hand it the keyboard: <body> never
    // scrolls, and Space or PageDown pressed there would do nothing.
    <div
      ref={ref}
      tabIndex={-1}
      data-motion-paused={motionPaused ? "" : undefined}
      className={cn("home-scene relative h-full overflow-y-auto outline-none", className)}
      onScroll={onScroll}
    >
      {showClouds && (
        <div className="pointer-events-none absolute inset-x-0 top-0 h-[34rem] overflow-hidden">
          <HeroClouds compact={compactClouds} />
        </div>
      )}
      {children}
      {/* Content melts out of focus as it leaves the viewport's bottom edge.
          Fixed positioning is safe here: the header is `fixed z-20` in the
          same tree, so no transformed ancestor re-anchors it. */}
      <ProgressiveBlur tint="var(--background)" />
    </div>
  );
}
