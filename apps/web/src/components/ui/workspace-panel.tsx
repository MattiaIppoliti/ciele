"use client";

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { motion } from "motion/react";
import { useReducedMotion } from "@agent-hub/ui/reduced-motion";
import { Maximize2, Minimize2, X } from "lucide-react";
import { Button, Hint } from "@agent-hub/ui";
import {
  ResizeHandle,
  useResizableWidth,
} from "@/components/ui/resizable-panel";
import { useRightRail } from "@/components/shell/right-rail";
import { useModalFocus } from "@/components/motion/use-modal-focus";
import { useTableOrder } from "@/components/ui/table-preferences";
import { SPRING_REFOLD, SPRING_UNFOLD } from "@/lib/ease";

/**
 * The docked split, for a list that draws its own width handle. While the
 * detail is docked beside it, the list fills what is left and moves the
 * detail's edge instead of its own, so the two sides are one divider: drag
 * either and both resize. Null when nothing is docked.
 */
export type WorkspaceSplit = {
  /** The detail's docked width, in px. */
  detailWidth: number;
  minDetailWidth: number;
  maxDetailWidth: number;
  resizeDetail: (width: number) => void;
  /** The list's own drag: the detail follows the pointer, not a spring. */
  setDragging: (dragging: boolean) => void;
  /** Ends a drag that moved the detail, so its width is remembered. */
  commitDetail: () => void;
};

const WorkspaceSplitContext = createContext<WorkspaceSplit | null>(null);

export function useWorkspaceSplit(): WorkspaceSplit | null {
  return useContext(WorkspaceSplitContext);
}

/**
 * A detail that shares space with its list (#1054), using the chat preview's
 * resize and spring: docked and resizable beside the list, full screen on a
 * narrow container or on request, non-modal while docked. Generalised from the
 * Improvements board's panel; the Task drawer is its second consumer.
 */
export function WorkspacePanel({
  open,
  onClose,
  detail,
  children,
  label,
  slot,
  headerActions,
  flush = false,
  header = true,
  widthKey,
}: {
  open: boolean;
  onClose: () => void;
  detail: ReactNode;
  children: ReactNode;
  /** What the panel is, for its dialog name and its buttons ("Improvement", "Task"). */
  label: string;
  /** `data-slot` prefix, so each consumer keeps its own hooks. */
  slot: string;
  /** Extra header buttons, left of full screen and close. */
  headerActions?: ReactNode;
  /**
   * Edge to edge: no page padding, and the panel docks as a ruled column
   * rather than a floating card, for a view that is itself full-bleed.
   */
  flush?: boolean;
  /**
   * False when the detail draws its own close (and full page) on its first
   * row, so the panel spends no row of its own on two buttons. Escape still closes.
   */
  header?: boolean;
  /**
   * Remembers the docked width per Member in this browser (#1054), under this
   * key of the table preference store. Unset, every open starts at 640px.
   */
  widthKey?: string;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(0);
  // What lies between the workspace and the viewport's right edge (the page
  // padding, an open Developer Panel), or null when the workspace is inside a
  // dialog, where the notification stack is behind the backdrop anyway.
  const [rightGap, setRightGap] = useState<number | null>(0);
  const [fullScreen, setFullScreen] = useState(false);
  const [listDragging, setListDragging] = useState(false);
  const reduceMotion = useReducedMotion();
  const compact = available > 0 && available < 800;
  const expanded = fullScreen || compact;
  const maxWidth = Math.max(360, available - 336);
  const { width, resizing, beginResize, resizeTo, containerRef } =
    useResizableWidth({
      defaultWidth: 640,
      minWidth: 360,
      maxWidth,
    });
  const panelWidth = expanded ? available : Math.min(width, maxWidth);
  // Published to the right rail while docked, so the notification stack moves
  // aside instead of sitting on the detail's lower right corner (where a Task's
  // comment box and its button are). The width on screen, not the remembered
  // one: a narrow window docks the panel narrower than that. Measured from the
  // viewport's edge, as the rail is, so a Developer Panel open beside the
  // detail is counted too. Expanded, the panel is the page.
  useRightRail(
    open && !expanded && rightGap !== null
      ? { width: panelWidth + rightGap, animated: !resizing && !listDragging }
      : null,
  );

  // The remembered width lands after hydration (browser storage), so it is
  // applied then, and written back when a drag ends.
  const [storedWidth, saveWidth] = useTableOrder(widthKey ?? "workspace-panel.unkeyed");
  const remembered = widthKey ? Number(storedWidth[0]) : NaN;
  useEffect(() => {
    if (Number.isFinite(remembered) && remembered > 0) resizeTo(remembered);
    // `resizeTo` is stable enough; re-running on it would fight a drag.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remembered]);
  const wasResizing = useRef(false);
  useEffect(() => {
    if (wasResizing.current && !resizing && widthKey) saveWidth([String(Math.round(width))]);
    wasResizing.current = resizing;
  }, [resizing, width, widthKey, saveWidth]);
  useModalFocus(open && expanded, containerRef);

  const docked = open && !expanded;
  const split: WorkspaceSplit | null = docked
    ? {
        detailWidth: Math.min(width, maxWidth),
        minDetailWidth: 360,
        maxDetailWidth: maxWidth,
        resizeDetail: resizeTo,
        setDragging: setListDragging,
        commitDetail: () => {
          if (widthKey) saveWidth([String(Math.round(width))]);
        },
      }
    : null;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const inDialog = host.closest('[role="dialog"]') !== null;
    const measure = () => {
      setAvailable(host.clientWidth);
      setRightGap(
        inDialog
          ? null
          : Math.max(0, Math.round(window.innerWidth - host.getBoundingClientRect().right)),
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  // A docked task is non-modal: keyboard users can still reach the list.
  // Closing returns to the row that opened it, including after full screen.
  useEffect(() => {
    if (!open) return;
    const opener =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    containerRef.current?.focus({ preventScroll: true });
    return () => {
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [open, containerRef]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      setFullScreen(false);
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const fullScreenLabel = fullScreen ? "Exit full screen" : "Open full screen";
  return (
    <div className={flush ? "h-full min-h-0 flex-1 overflow-hidden" : "min-h-0 flex-1 overflow-hidden px-4 py-4 @xl:px-6"}>
      <div
        ref={hostRef}
        data-slot={`${slot}-workspace`}
        className="relative flex h-full min-h-0"
      >
        <div
          data-slot={`${slot}-list-pane`}
          inert={open && expanded}
          aria-hidden={open && expanded}
          className="min-h-0 min-w-0 flex-1 overflow-hidden"
        >
          <WorkspaceSplitContext.Provider value={split}>
            {children}
          </WorkspaceSplitContext.Provider>
        </div>
        <motion.aside
          ref={containerRef}
          tabIndex={-1}
          role={open ? "dialog" : undefined}
          aria-label={open ? label : undefined}
          aria-modal={open && expanded ? true : undefined}
          inert={!open}
          aria-hidden={!open}
          data-slot={`${slot}-task-panel`}
          initial={false}
          // Width only, both ways: opening is the generous unfold, closing the
          // quicker refold, and nothing fades (DESIGN.md §2.9).
          animate={{
            width: open ? panelWidth : 0,
            marginLeft: open && !expanded && !flush ? 16 : 0,
          }}
          transition={
            reduceMotion || resizing || listDragging ? { duration: 0 } : open ? SPRING_UNFOLD : SPRING_REFOLD
          }
          className={`relative flex min-h-0 shrink-0 flex-col outline-none ${open ? "" : "overflow-hidden"}`}
        >
          {open && !expanded && (
            <ResizeHandle
              resizing={resizing}
              onPointerDown={beginResize}
              label={`Resize ${label.toLowerCase()} panel`}
              value={Math.min(width, maxWidth)}
              minValue={360}
              maxValue={maxWidth}
              onValueChange={resizeTo}
              cornered="right"
            />
          )}
          <div
            data-slot={`${slot}-task-card`}
            className={
              flush
                ? "bg-content border-alpha-medium flex h-full min-h-0 w-full flex-col overflow-hidden border-l"
                : "squircle-card bg-card shadow-light flex h-full min-h-0 w-full flex-col overflow-hidden rounded-2xl border"
            }
          >
            {open && (
              <>
                {header && (
                  <header className="flex shrink-0 items-center justify-end gap-1 px-3 py-2">
                    {headerActions}
                    <Hint label={fullScreenLabel}>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={fullScreenLabel}
                        onClick={() => setFullScreen(!fullScreen)}
                      >
                        {fullScreen ? (
                          <Minimize2 className="size-4" />
                        ) : (
                          <Maximize2 className="size-4" />
                        )}
                      </Button>
                    </Hint>
                    <Hint label="Close">
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Close ${label} panel`}
                        onClick={() => {
                          setFullScreen(false);
                          onClose();
                        }}
                      >
                        <X className="size-5" />
                      </Button>
                    </Hint>
                  </header>
                )}
                <div className="min-h-0 flex-1 overflow-y-auto">{detail}</div>
              </>
            )}
          </div>
        </motion.aside>
      </div>
    </div>
  );
}
