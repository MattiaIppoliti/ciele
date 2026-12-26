"use client";

import { useEffect, useState } from "react";
import type { Icon } from "@pixilui/icons/types/react";
import { cn } from "@/lib/utils";

/** The states PixilUI draws for an icon that follows a piece of work. */
export type IconState = "waiting" | "working" | "done" | "failed";

/** How long a settling icon shows its check before it returns to rest. */
const SETTLE_MS = 2_400;

const TONE: Partial<Record<IconState, string>> = {
  done: "text-emerald-600 dark:text-emerald-400",
  failed: "text-destructive",
};

/**
 * Shows `done` only for a moment, and only when the work finished on screen. A
 * list of a hundred Sources that were ready before the page opened shows a
 * hundred plain icons, not a hundred checks.
 */
function useSettledState(state: IconState | undefined, settles: boolean) {
  const [seen, setSeen] = useState(state);
  const [justDone, setJustDone] = useState(false);
  if (state !== seen) {
    setSeen(state);
    setJustDone(state === "done" && (seen === "working" || seen === "waiting"));
  }
  useEffect(() => {
    if (!justDone) return;
    const timer = setTimeout(() => setJustDone(false), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [justDone]);
  return settles && state === "done" && !justDone ? undefined : state;
}

/**
 * A PixilUI icon that draws the state of the work beside it: a dashed outline
 * while it waits, a running one while it works, then a check or a cross. No
 * state draws the icon at rest. Use it where the icon already names the thing
 * (a file, a computer), instead of swapping in a spinner that names nothing.
 *
 * `data-state` sits on its own span because PixilUI reads the state from any
 * ancestor, and dialogs, table rows and tool cards carry a `data-state` too.
 * The icon is decoration: the text beside it must still say the state.
 */
export function StateIcon({
  icon: Glyph,
  state,
  size = 16,
  settles = false,
  tone = true,
  className,
}: {
  icon: Icon;
  state?: IconState;
  size?: number;
  /** Return to rest after the check, for an icon that stays on the page. */
  settles?: boolean;
  /** Green when done and red when failed. */
  tone?: boolean;
  className?: string;
}) {
  const shown = useSettledState(state, settles);
  return (
    <span
      aria-hidden="true"
      data-slot="state-icon"
      data-state={shown}
      className={cn("inline-flex shrink-0", className, tone && shown && TONE[shown])}
    >
      {/* Inline size, as in NavIcon: `Button` sizes the svgs inside it. */}
      <Glyph size={size} className="block" style={{ width: size, height: size }} />
    </span>
  );
}
