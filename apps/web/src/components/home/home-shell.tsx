"use client";

import React from "react";
import { usePathname } from "next/navigation";
import { HomeCursorMount } from "@/components/home/home-cursor-mount";
import { ReleaseAnnouncement } from "@/components/home/release-announcement";
import { HomeHeader } from "@/components/home/home-header";
import { MarketingScene } from "@/components/home/marketing-scene";
import { MotionToggle } from "@/components/home/motion-toggle";
import { useMotionPaused } from "@/components/home/use-in-viewport";
import { createScrollMemory, restoreScroll } from "@/components/home/marketing-scroll";

/* Both outside the component, because Back from a page without this shell, such
   as /login, fires popstate before the shell mounts again. */
const scrollMemory = createScrollMemory();
if (typeof window !== "undefined") {
  window.addEventListener("popstate", () => scrollMemory.markPopped(window.location.pathname));
}

/* The root layout pins <body> to h-screen/overflow-hidden (app shell), so
   the marketing page scrolls inside its own container, window scroll never
   fires here, hence the onScroll listener lives on this div. */
export function HomeShell({ children }: { children: React.ReactNode }) {
  const [scrolled, setScrolled] = React.useState(false);
  const pathname = usePathname();
  const isHome = pathname === "/" || pathname === "/home";
  const [announcementHeight, setAnnouncementHeight] = React.useState(44);
  const [menuOpen, setMenuOpen] = React.useState(false);
  const topOffset = isHome ? announcementHeight : 0;
  const sceneRef = React.useRef<HTMLDivElement>(null);
  const motionPaused = useMotionPaused();

  React.useLayoutEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    if (document.activeElement === document.body) scene.focus({ preventScroll: true });
    const top = scrollMemory.take(pathname);
    if (top === null) return;
    const cancel = restoreScroll(scene, top);
    const events = ["wheel", "touchstart", "keydown"] as const;
    for (const name of events) scene.addEventListener(name, cancel, { once: true, passive: true });
    return () => {
      cancel();
      for (const name of events) scene.removeEventListener(name, cancel);
    };
  }, [pathname]);

  return (
    <MarketingScene
      ref={sceneRef}
      className="bg-background text-foreground"
      onScroll={(event) => {
        const { scrollTop } = event.currentTarget;
        setScrolled(scrollTop > 50);
        scrollMemory.save(pathname, scrollTop);
      }}
      showClouds={!isHome}
      motionPaused={motionPaused}
      compactClouds={pathname.startsWith("/features/")}
    >
      {/* The open mobile menu covers the page, so everything behind it is inert:
          focus must not move under the card. The release bar pushes the header
          down, and home.css moves the pause control with it. */}
      <div
        className="contents"
        style={{ "--release-bar": `${topOffset}px` } as React.CSSProperties}
        inert={menuOpen}
      >
        <a
          href="#main-content"
          className="sr-only rounded-lg bg-background focus:not-sr-only focus:p-3! focus:fixed focus:left-2 focus:top-2 focus:z-50"
        >
          Skip to content
        </a>
        {/* Second in the tab order on every public page, ahead of anything
            that moves: all of them carry the drifting clouds, and the home and
            feature pages the looping demos. */}
        <MotionToggle />
        {isHome && <ReleaseAnnouncement onHeightChange={setAnnouncementHeight} />}
      </div>
      <HomeHeader
        scrolled={scrolled}
        topOffset={topOffset}
        menuOpen={menuOpen}
        onMenuOpenChange={setMenuOpen}
      />
      <div id="main-content" tabIndex={-1} inert={menuOpen} className="outline-none">
        {children}
      </div>
      <HomeCursorMount />
    </MarketingScene>
  );
}
