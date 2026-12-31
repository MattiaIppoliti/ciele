"use client";

import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  activeSectionId,
  scrollParent,
} from "@/components/settings/section-timeline-active";

type RailContext = {
  activeId: string | null;
  register: (id: string, el: HTMLElement) => () => void;
};

const SectionRailContext = createContext<RailContext | null>(null);

/**
 * Vertical settings rail: a faded line runs down the left gutter with one dot
 * per section. While scrolling, the section whose heading sits closest under
 * the top of the viewport gets the emphasized dot; the others stay faded.
 *
 * Which section that is lives in `section-timeline-active.ts`, because the
 * interesting half is the end of the page: the reading line has to drop to the
 * bottom as the scroll runs out, or the closing sections are dimmed forever.
 */
export function SectionTimeline({ children }: { children: ReactNode }) {
  // Geometry matches the console `SectionHeading` above it: a 1.5rem icon and
  // a 0.75rem gap, so each dot centres under the icon (left 0.375rem + half of
  // its 0.75rem) and each section title starts where the page title does.
  const [activeId, setActiveId] = useState<string | null>(null);
  const sectionsRef = useRef(new Map<string, HTMLElement>());
  const frameRef = useRef(0);
  const railRef = useRef<HTMLDivElement>(null);
  const scrollBoxRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const pickActive = () => {
      frameRef.current = 0;
      const rail = railRef.current;
      if (!rail) return;
      const entries = [...sectionsRef.current.entries()];
      if (entries.length === 0) return;
      // Re-found rather than cached once: the shell swaps the scrolling column
      // when the right rail opens, and a detached node reports no scroll.
      if (!scrollBoxRef.current?.isConnected) {
        scrollBoxRef.current = scrollParent(rail);
      }
      const box = scrollBoxRef.current;
      const page = document.documentElement;
      const scrolled = box
        ? {
            bottom: box.getBoundingClientRect().bottom,
            travel: box.scrollHeight - box.clientHeight,
            remaining: box.scrollHeight - box.scrollTop - box.clientHeight,
          }
        : {
            bottom: window.innerHeight,
            travel: page.scrollHeight - window.innerHeight,
            remaining: page.scrollHeight - window.scrollY - window.innerHeight,
          };
      setActiveId(
        activeSectionId(
          entries.map(([id, el]) => ({
            id,
            top: el.getBoundingClientRect().top,
          })),
          {
            // A band below the top of the viewport, where reading happens.
            line: window.innerHeight * 0.3,
            bottom: scrolled.bottom,
            // Whether the box scrolls at all is `travel`, never `remaining`:
            // that one is also zero at the bottom of a box that scrolls, which
            // is the one position this whole rule exists for.
            remaining:
              scrolled.travel > 1 ? Math.max(0, scrolled.remaining) : null,
            travel: scrolled.travel > 1 ? scrolled.travel : null,
          }
        )
      );
    };
    const onScroll = () => {
      if (frameRef.current) return;
      frameRef.current = requestAnimationFrame(pickActive);
    };
    pickActive();
    // Capture phase: the admin shell scrolls a nested container, not window.
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
      if (frameRef.current) cancelAnimationFrame(frameRef.current);
    };
  }, []);

  const register = (id: string, el: HTMLElement) => {
    sectionsRef.current.set(id, el);
    return () => {
      sectionsRef.current.delete(id);
    };
  };

  return (
    <SectionRailContext.Provider value={{ activeId, register }}>
      {/* The last section has no padding of its own, so whatever closes the page
          (a save bar, a note) would sit right on its last field without this. */}
      <div ref={railRef} className="relative not-last:mb-6">
        {/* Two things made this line invisible in light mode.
            Colour: `border` is #e8e8e8 on the light theme's #f5f5f5 ground,
            under one step of separation, while the inactive dots beside it
            sit near #c8c8c8, so the dots read and the line did not.
            `alpha-strong` lands where those dot rings do in *both* themes,
            being the translucent-black scale that inverts in `.dark` rather
            than a colour picked against one background.
            Geometry: `from-transparent via-… to-transparent` puts the only
            full-strength point at 50% of the whole rail, so on a page of
            five sections every stretch between two dots was already most of
            the way to transparent. The fade belongs at the ends and nowhere
            else, which is a fixed 24px rather than a share of the height. */}
        <div
          aria-hidden
          className="absolute top-3 bottom-3 left-[calc(0.75rem-0.5px)] w-px bg-[linear-gradient(to_bottom,transparent,var(--alpha-strong)_24px,var(--alpha-strong)_calc(100%_-_24px),transparent)]"
        />
        {children}
      </div>
    </SectionRailContext.Provider>
  );
}

export function TimelineSection({
  title,
  children,
  boxed = false,
}: {
  title: string;
  children: ReactNode;
  /** Apply the shared field rhythm without adding another enclosing surface. */
  boxed?: boolean;
}) {
  const id = useId();
  const ctx = useContext(SectionRailContext);
  const ref = useRef<HTMLElement>(null);

  const register = ctx?.register;
  useEffect(() => {
    if (!register || !ref.current) return;
    return register(id, ref.current);
  }, [register, id]);

  const active = ctx?.activeId === id;

  return (
    <section ref={ref} className="relative pt-1 pb-8 pl-9 last:pb-0">
      <span
        aria-hidden
        className={`absolute top-[9px] left-1.5 size-3 rounded-full border-2 transition-[transform,border-color] duration-150 motion-reduce:transition-none ${
          active
            ? "border-foreground bg-background scale-110"
            : "border-muted-foreground/35 bg-background"
        }`}
      />
      <h2 className="text-sm font-semibold text-foreground">
        {title}
      </h2>
      {/* The rail marks the active group; headings and fields stay readable. */}
      <div
        data-layout={boxed ? "fields" : undefined}
        className={`mt-4 min-w-0 ${boxed ? "space-y-5" : ""}`}
      >
        {children}
      </div>
    </section>
  );
}
