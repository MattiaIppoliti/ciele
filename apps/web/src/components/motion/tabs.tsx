"use client";
// beui.dev/components/motion/tabs

import { IntentLink } from "@/components/ui/intent-link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { cancelFrame, frame, motion, MotionConfig, type Transition } from "motion/react";
import { useReducedMotion } from "@agent-hub/ui/reduced-motion";
import {
  Children,
  isValidElement,
  createContext,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useMemo,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { TRANSITION_TABS } from "@/lib/ease";
import { cn } from "@/lib/utils";
import { SlidingTabPanel, useSlidingDirection, type SlidingPanelDirection } from "./sliding-panel";
import { startRouteSlide } from "./route-sliding-panel";

// A link tab (`href`, outside a tablist) marks itself with aria-current, not
// aria-pressed. Leaving it out of this selector found no active control, so
// the pill's contrast label stayed clipped away and the selected tab showed
// its muted base label on the pill: grey on light grey in dark mode.
const ACTIVE_CONTROL_SELECTOR =
  '[data-tabs-value][aria-selected="true"], [data-tabs-value][aria-pressed="true"], [data-tabs-value][aria-current="page"]';

type Ctx = {
  direction: SlidingPanelDirection;
  value: string;
  setValue: (v: string) => void;
  layoutId: string;
  panelValues: Set<string>;
  registerPanel: (value: string) => void;
  unregisterPanel: (value: string) => void;
  tabId: (value: string) => string;
  panelId: (value: string) => string;
};

const TabsCtx = createContext<Ctx | null>(null);

function useTabs() {
  const ctx = useContext(TabsCtx);
  if (!ctx) throw new Error("Tabs.* must be used inside <Tabs>");
  return ctx;
}

/** Keep focus inside a real tablist and activate the tab receiving focus. */
function onTabKeyDown(
  event: ReactKeyboardEvent<HTMLElement>,
  setValue: (value: string) => void,
) {
  const tabList = event.currentTarget.closest<HTMLElement>('[role="tablist"]');
  if (!tabList) return;
  const tabs = Array.from(
    tabList.querySelectorAll<HTMLElement>('[role="tab"]:not(:disabled)'),
  );
  const currentIndex = tabs.indexOf(event.currentTarget);
  if (currentIndex < 0 || tabs.length < 2) return;

  const rtl = getComputedStyle(tabList).direction === "rtl";
  let nextIndex: number;
  if (event.key === "Home") nextIndex = 0;
  else if (event.key === "End") nextIndex = tabs.length - 1;
  else if (event.key === "ArrowRight") {
    nextIndex = (currentIndex + (rtl ? -1 : 1) + tabs.length) % tabs.length;
  } else if (event.key === "ArrowLeft") {
    nextIndex = (currentIndex + (rtl ? 1 : -1) + tabs.length) % tabs.length;
  } else return;

  event.preventDefault();
  const nextTab = tabs[nextIndex];
  if (!nextTab) return;
  nextTab.focus();
  const nextValue = nextTab.dataset.tabsValue;
  if (nextValue) setValue(nextValue);
}

// Transitions.dev tabs-sliding timing; keep the existing measured pill and keyboard navigation.
const transition = TRANSITION_TABS;

export function Tabs({
  defaultValue,
  value,
  onValueChange,
  children,
  className,
  transition: tabTransition = transition,
}: {
  defaultValue?: string;
  value?: string;
  onValueChange?: (v: string) => void;
  children: ReactNode;
  className?: string;
  transition?: Transition;
}) {
  const [internal, setInternal] = useState(defaultValue ?? "");
  const layoutId = useId();
  const [panelValues, setPanelValues] = useState<Set<string>>(() => new Set());
  const reduce = useReducedMotion();
  const controlled = value !== undefined;
  const current = controlled ? value : internal;
  const setValue = useCallback(
    (v: string) => {
      if (!controlled) setInternal(v);
      onValueChange?.(v);
    },
    [controlled, onValueChange],
  );
  const registerPanel = useCallback((panelValue: string) => {
    setPanelValues((previous) => {
      if (previous.has(panelValue)) return previous;
      const next = new Set(previous);
      next.add(panelValue);
      return next;
    });
  }, []);
  const unregisterPanel = useCallback((panelValue: string) => {
    setPanelValues((previous) => {
      if (!previous.has(panelValue)) return previous;
      const next = new Set(previous);
      next.delete(panelValue);
      return next;
    });
  }, []);
  const tabId = useCallback(
    (tabValue: string) => `${layoutId}-tab-${encodeURIComponent(tabValue)}`,
    [layoutId],
  );
  const panelId = useCallback(
    (panelValue: string) => `${layoutId}-panel-${encodeURIComponent(panelValue)}`,
    [layoutId],
  );
  const direction = useSlidingDirection(current, Array.from(panelValues));
  const items = Children.toArray(children);
  const panels = items.filter((child) => isValidElement(child) && child.type === TabsContent);
  let placedPanels = false;
  const content = panels.length ? items.map((child) => {
    if (!isValidElement(child) || child.type !== TabsContent) return child;
    if (placedPanels) return null;
    placedPanels = true;
    return <div key="tab-panels" data-slot="tab-panels" className="relative grid min-h-0 min-w-0 flex-1 overflow-hidden">{panels}</div>;
  }) : children;
  const contextValue = useMemo(
    () => ({
      direction,
      value: current,
      setValue,
      layoutId,
      panelValues,
      registerPanel,
      unregisterPanel,
      tabId,
      panelId,
    }),
    [direction, current, layoutId, setValue, panelValues, registerPanel, unregisterPanel, tabId, panelId],
  );
  return (
    <MotionConfig transition={reduce ? { duration: 0 } : tabTransition}>
      <TabsCtx.Provider value={contextValue}>
        {/* layoutRoot: the indicator's layoutId measures in page coordinates, so
            inside fixed/scrolled containers it would replay scroll offsets as
            movement. The pill only ever travels within the list, so scoping
            projection to the Tabs wrapper is always correct. */}
        <motion.div layoutRoot className={className}>
          {content}
        </motion.div>
      </TabsCtx.Provider>
    </MotionConfig>
  );
}

export function TabsList({
  children,
  className,
  wrapperClassName,
  "aria-label": ariaLabel,
}: {
  children: ReactNode;
  className?: string;
  wrapperClassName?: string;
  /** Names the tab set. It belongs on the `tablist`, not on the wrapper. */
  "aria-label"?: string;
}) {
  const { value, panelValues } = useTabs();
  const isTablist = panelValues.size > 0;
  const reduce = useReducedMotion();
  const rootRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const viewportId = useId();
  const [edges, setEdges] = useState({ overflow: false, left: false, right: false });

  const measure = useCallback(() => {
    const root = rootRef.current;
    const viewport = viewportRef.current;
    if (!root || !viewport) return;
    // Overlay controls do not reduce the viewport or change its scroll range.
    const overflow = viewport.scrollWidth > root.clientWidth + 1;
    const max = Math.max(0, viewport.scrollWidth - viewport.clientWidth);
    const rtl = getComputedStyle(viewport).direction === "rtl";
    // Modern browsers expose negative scrollLeft in RTL. Clamp rubber-banding.
    const fromLeft = Math.max(0, Math.min(max, rtl ? max + viewport.scrollLeft : viewport.scrollLeft));
    const next = { overflow, left: fromLeft > 1, right: fromLeft < max - 1 };
    setEdges((previous) =>
      previous.overflow === next.overflow && previous.left === next.left && previous.right === next.right
        ? previous
        : next,
    );
  }, []);

  const reveal = useCallback(
    (tab: HTMLElement | null) => {
      const viewport = viewportRef.current;
      if (!viewport || !tab) return;
      const viewportBox = viewport.getBoundingClientRect();
      const item = tab.getBoundingClientRect();
      const max = Math.max(0, viewport.scrollWidth - viewport.clientWidth);
      const rtl = getComputedStyle(viewport).direction === "rtl";
      const fromLeft = Math.max(0, Math.min(max, rtl ? max + viewport.scrollLeft : viewport.scrollLeft));
      // Keep the selected/focused label clear of the arrows over the faded edges.
      const left = viewportBox.left + (fromLeft > 1 ? 36 : 0);
      const right = viewportBox.right - (fromLeft < max - 1 ? 36 : 0);
      const delta = item.left < left ? item.left - left : item.right > right ? item.right - right : 0;
      // Scroll only this viewport; scrollIntoView can also move the whole page.
      if (delta) viewport.scrollBy({ left: delta, behavior: reduce ? "instant" : "smooth" });
    },
    [reduce],
  );

  useLayoutEffect(() => {
    const root = rootRef.current;
    const viewport = viewportRef.current;
    const list = listRef.current;
    if (!root || !viewport || !list) return;
    const update = () => {
      measure();
      reveal(list.querySelector<HTMLElement>(ACTIVE_CONTROL_SELECTOR));
    };
    const observer = new ResizeObserver(update);
    observer.observe(root);
    observer.observe(viewport);
    observer.observe(list);
    viewport.addEventListener("scroll", measure, { passive: true });
    update();
    return () => {
      observer.disconnect();
      viewport.removeEventListener("scroll", measure);
    };
  }, [measure, reveal]);

  useLayoutEffect(() => {
    // Children may change without a resize; controlled selection must also reveal.
    void children;
    void value;
    void edges.overflow;
    measure();
    reveal(listRef.current?.querySelector<HTMLElement>(ACTIVE_CONTROL_SELECTOR) ?? null);
  }, [children, value, edges.overflow, measure, reveal]);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    void children;
    const labels = Array.from(list.querySelectorAll<HTMLElement>("[data-tabs-label]"));
    const indicator = list.querySelector<HTMLElement>("[data-tabs-indicator]");
    const target = list.querySelector<HTMLElement>(ACTIVE_CONTROL_SELECTOR);
    if (!indicator || !target || target.dataset.tabsValue !== value) {
      for (const label of labels) label.style.clipPath = "inset(0 100% 0 0)";
      return;
    }
    let frames = 0;
    let stillFrames = 0;
    let previous: { left: number; right: number } | undefined;
    const syncClips = () => {
      const pill = (reduce ? target : indicator).getBoundingClientRect();
      // Read ALL geometry before writing ANY masks. A loop per tab interleaved
      // reads and writes, forcing the browser to flush styles repeatedly.
      const clips = labels.map((label) => {
        const bounds = label.getBoundingClientRect();
        const left = Math.max(0, Math.min(bounds.width, pill.left - bounds.left));
        const right = Math.max(0, Math.min(bounds.width, bounds.right - pill.right));
        return left + right >= bounds.width ? "inset(0 100% 0 0)" : `inset(0 ${right}px 0 ${left}px)`;
      });
      labels.forEach((label, index) => {
        if (label.style.clipPath !== clips[index]) label.style.clipPath = clips[index];
      });
      frames += 1;
      stillFrames =
        previous &&
        Math.abs(pill.left - previous.left) < 0.01 &&
        Math.abs(pill.right - previous.right) < 0.01
          ? stillFrames + 1
          : 0;
      previous = { left: pill.left, right: pill.right };
      if (reduce || (frames > 2 && stillFrames >= 2)) cancelFrame(syncClips);
    };
    // One shared pass after Motion paints the projected pill keeps every label
    // in sync, including labels crossed during a long or interrupted glide.
    frame.postRender(syncClips, true);
    return () => cancelFrame(syncClips);
  }, [value, children, reduce]);

  const scroll = (direction: number) => {
    const viewport = viewportRef.current;
    if (viewport)
      viewport.scrollBy({ left: direction * viewport.clientWidth * 0.8, behavior: reduce ? "instant" : "smooth" });
  };
  const controlClass =
    "absolute inset-y-0 z-20 inline-flex w-9 items-center justify-center text-foreground transition-opacity hover:opacity-70 focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-0";

  return (
    <div
      ref={rootRef}
      className={cn(
        "relative isolate flex w-full max-w-full min-w-0 items-center",
        edges.overflow && "rounded-lg bg-card",
        wrapperClassName,
      )}
    >
      {edges.overflow && (
        <button
          type="button"
          aria-label="Scroll tabs left"
          aria-controls={viewportId}
          disabled={!edges.left}
          onClick={() => scroll(-1)}
          className={cn(controlClass, "left-0 rounded-l-lg")}
        >
          <ChevronLeft size={20} aria-hidden="true" />
        </button>
      )}
      <motion.div
        ref={viewportRef}
        id={viewportId}
        layoutScroll
        className={cn(
          // Not `[scrollbar-width:none]`: that utility is layered, so the
          // unlayered `* { scrollbar-width: thin }` in globals.css beats it.
          "w-full min-w-0 overflow-x-auto no-scrollbar",
          edges.overflow && "[border-radius:inherit]",
        )}
        style={
          edges.overflow
            ? {
                maskImage: `linear-gradient(to right, ${edges.left ? "transparent, black 40px" : "black, black 0px"}, ${edges.right ? "black calc(100% - 40px), transparent" : "black 100%"})`,
              }
            : undefined
        }
        onFocusCapture={(event) => {
          if (event.target instanceof HTMLElement && event.target.hasAttribute("data-tabs-value"))
            reveal(event.target);
        }}
      >
        <div
          ref={listRef}
          role={isTablist ? "tablist" : "group"}
          aria-orientation={isTablist ? "horizontal" : undefined}
          aria-label={ariaLabel}
          className={cn("bg-tabs-track inline-flex w-max items-center gap-0.5 rounded-lg p-0.5", className)}
        >
          {children}
        </div>
      </motion.div>
      {edges.overflow && edges.left && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-0 z-10 w-10 rounded-l-[inherit] backdrop-blur-[2px] [mask-image:linear-gradient(to_right,black,transparent)]"
        />
      )}
      {edges.overflow && edges.right && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 right-0 z-10 w-10 rounded-r-[inherit] backdrop-blur-[2px] [mask-image:linear-gradient(to_left,black,transparent)]"
        />
      )}
      {edges.overflow && (
        <button
          type="button"
          aria-label="Scroll tabs right"
          aria-controls={viewportId}
          disabled={!edges.right}
          onClick={() => scroll(1)}
          className={cn(controlClass, "right-0 rounded-r-lg")}
        >
          <ChevronRight size={20} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

export function TabsTrigger({
  value,
  children,
  className,
  disabled = false,
  href,
}: {
  value: string;
  children: ReactNode;
  className?: string;
  disabled?: boolean;
  /**
   * When the tab is also a route: rendered as a link, so Cmd/Ctrl/middle-click
   * opens it in a new tab. A plain click still just selects it, through the
   * same onValueChange the button would have fired.
   */
  href?: string;
}) {
  const { value: current, setValue, layoutId, panelValues, tabId, panelId } = useTabs();
  const active = current === value;
  const isTablist = panelValues.size > 0;
  const controls = isTablist && panelValues.has(value) ? panelId(value) : undefined;
  const id = tabId(value);
  // React owns the initial mask only; TabsList synchronizes subsequent masks.
  const [initialClip] = useState(() => (active ? "inset(0)" : "inset(0 100% 0 0)"));

  function renderTrigger(triggerClassName: string, content: ReactNode) {
    const shared = {
      id,
      role: isTablist ? "tab" : undefined,
      "aria-selected": isTablist ? active : undefined,
      "aria-controls": controls,
      "data-tabs-value": value,
      tabIndex: isTablist ? (active ? 0 : -1) : undefined,
      "data-foley-click": "tick",
      onKeyDown: isTablist
        ? (event: ReactKeyboardEvent<HTMLElement>) => onTabKeyDown(event, setValue)
        : undefined,
      className: triggerClassName,
    } as const;
    if (href && !disabled) {
      return (
        <IntentLink
          {...shared}
          href={href}
          aria-current={!isTablist && active ? "page" : undefined}
          onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            const list = event.currentTarget.closest('[role="group"], [role="tablist"]');
            const links = list ? Array.from(list.querySelectorAll('[data-tabs-value]')) : [];
            const currentIndex = links.findIndex((link) => link.getAttribute('aria-current') === 'page');
            const nextIndex = links.indexOf(event.currentTarget);
            startRouteSlide(() => setValue(value), nextIndex < currentIndex ? -1 : 1);
          }}
        >
          {content}
        </IntentLink>
      );
    }
    return (
      <button
        {...shared}
        type="button"
        aria-pressed={!isTablist ? active : undefined}
        disabled={disabled}
        onClick={() => setValue(value)}
      >
        {content}
      </button>
    );
  }

  return (
    <div className="relative shrink-0">
      {active ? (
        <motion.span
          data-tabs-indicator=""
          layoutId={layoutId}
          layout
          style={{ borderRadius: 6 }}
          className="absolute inset-0 rounded-md bg-tabs-pill shadow-light"
        />
      ) : null}
      {renderTrigger(
        cn(
          "relative z-10 inline-flex items-center justify-center whitespace-nowrap bg-transparent px-3 py-1 text-sm font-medium outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
          "text-muted-foreground hover:text-foreground",
          "rounded-md",
          className,
        ),
        <>
          {children}
          <span
            data-tabs-label=""
            aria-hidden="true"
            inert
            className="pointer-events-none absolute inset-0 inline-flex items-center justify-center text-foreground [gap:inherit] [padding:inherit]"
            style={{ clipPath: initialClip }}
          >
            {children}
          </span>
        </>,
      )}
    </div>
  );
}

export function TabsContent({
  value,
  children,
  className,
}: {
  value: string;
  children: ReactNode;
  className?: string;
}) {
  const { value: current, direction, registerPanel, unregisterPanel, tabId, panelId } = useTabs();
  useLayoutEffect(() => {
    registerPanel(value);
    return () => unregisterPanel(value);
  }, [registerPanel, unregisterPanel, value]);
  return <SlidingTabPanel active={current === value} direction={direction}
    id={panelId(value)} role="tabpanel" aria-labelledby={tabId(value)} tabIndex={0}
    className={cn("mt-4", className)}>{children}</SlidingTabPanel>;
}
