"use client";

import { Button } from "@agent-hub/ui";
import { Pause, Play } from "lucide-react";
import { motionControlLabel, motionPause } from "@/components/home/motion-pause";
import { useMotionPaused } from "@/components/home/use-in-viewport";

/**
 * The pause and play control for the public site's self-running motion (WCAG
 * 2.2.2): one press holds the looping demos, the hero's cycling mock and
 * rotating word, and the sky's moving decorations; the next lets them go again.
 *
 * Its name is the action it will take, so the name changes with the state and
 * there is no `aria-pressed` beside it saying the same thing a second way. It
 * is always there, under reduced motion too: the mascot's idle face keeps
 * moving there by design, and a control that comes and goes with a system
 * setting is harder to find than one that stays put.
 *
 * Fixed to the bottom-left corner: the cookie banner owns the bottom right, and
 * the header pill is measured to the pixel for its own buttons. On a phone that
 * corner has the page's text or the banner, so home.css puts it under the header.
 */
export function MotionToggle() {
  const paused = useMotionPaused();
  const label = motionControlLabel(paused);

  return (
    <Button
      variant="secondary"
      size="icon-sm"
      aria-label={label}
      title={label}
      className="home-motion-toggle fixed bottom-4 left-4 z-30"
      onClick={() => motionPause.setPaused(!paused)}
    >
      {paused ? (
        <Play className="size-4" aria-hidden="true" />
      ) : (
        <Pause className="size-4" aria-hidden="true" />
      )}
    </Button>
  );
}
