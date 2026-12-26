"use client";

import { useReducedMotion } from "@agent-hub/ui/reduced-motion";
import { useEffect, useState } from "react";

type TextMorph = typeof import("torph/react").TextMorph;

/** One import per visit, shared by every counter. Null until it has arrived. */
let torph: TextMorph | null = null;
let loading: Promise<unknown> | null = null;
function loadTorph() {
  loading ??= import("torph/react").then(
    (module) => (torph = module.TextMorph),
    // Offline or blocked: values swap without a morph.
    () => {}
  );
}

interface MorphTextProps {
  text: string;
  className?: string;
  duration?: number;
}

/**
 * Plain text until its value changes, then Torph morphs it from the value that
 * was showing. Mounting Torph measures the layout per element, so a page full
 * of counters that never move would pay for all of them on every navigation.
 *
 * Not `lazy` and Suspense: the first change would show a fallback, which React
 * holds for 300 ms. A change before Torph has arrived swaps at once instead.
 */
export function MorphText(props: MorphTextProps) {
  const [shown, setShown] = useState<{ text: string; from: string; Morph: TextMorph | null }>({
    text: props.text,
    from: props.text,
    Morph: null,
  });
  useEffect(loadTorph, []);
  if (!shown.Morph && props.text !== shown.text) {
    setShown({ text: props.text, from: shown.text, Morph: torph });
  }
  if (!shown.Morph) return <span className={props.className}>{props.text}</span>;
  return <Morphing {...props} from={shown.from} Morph={shown.Morph} />;
}

/** Mounts on the old value and moves to the new one, which is what Torph animates. */
function Morphing({
  text,
  from,
  Morph,
  className,
  duration = 380,
}: MorphTextProps & { from: string; Morph: TextMorph }) {
  const [mounted, setMounted] = useState(false);
  const reduce = useReducedMotion();
  useEffect(() => {
    const frame = requestAnimationFrame(() => setMounted(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    <Morph className={className} duration={duration} scale={false} disabled={reduce}>
      {mounted ? text : from}
    </Morph>
  );
}
