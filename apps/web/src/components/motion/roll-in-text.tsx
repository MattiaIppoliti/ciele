"use client";

import type { Scritto } from "@scritto/core";
import { prefersReducedMotion, useReducedMotion } from "@agent-hub/ui/reduced-motion";
import { createContext, createElement, useContext, useLayoutEffect, useRef, useState } from "react";
import { isInitialCommit } from "./page-reveal";
import { fitRollingText } from "./fit-rolling-text";

/**
 * Titles and the first rows of a list cannot be read until their letters have
 * arrived, on every navigation, so this is as short as still reads as a roll.
 * A caller whose value changes often (a count that follows typing) passes a
 * shorter one.
 */
const TITLE_ROLL_MS = 250;

/**
 * Scritto is loaded on demand, never imported statically. A static import put
 * its chunk in the chunk list of every client reference row of every document,
 * and across the prerendered pages that alone pushed the RSC payload over the
 * `measure-document` budget. One import per visit, shared by every title.
 */
let loading: Promise<unknown> | null = null;
function loadScritto(): Promise<unknown> {
  return (loading ??= import("@scritto/core"));
}

/**
 * A short line of text (a page title, a label) that rolls in glyph by glyph
 * when it mounts, and rolls between values when it changes: renaming an
 * Assistant rolls its title instead of swapping it.
 *
 * The server renders the text inside `<scritto-text>` as a plain child, which
 * is what crawlers and the first paint get. Once Scritto defines the element,
 * it draws the value in its shadow root and that child stops showing. Keep it
 * to a line: every glyph becomes its own span, so kerning and ligatures are
 * off inside it and it only wraps between words.
 */
/**
 * How many rows of a table, list or card grid roll their text in when it
 * appears. Past this the rows are below the fold or late enough in the cascade
 * that nobody watches them build, and a few hundred cells each rolling from
 * blank is work for no one; they still roll whenever a value changes.
 */
export const ROLL_ENTRANCE_ROWS = 10;

/** Whether the row at `index` rolls its text in when the list appears. */
export function rollsInAt(index: number): boolean {
  return index < ROLL_ENTRANCE_ROWS;
}

const RollEntrance = createContext(true);

/**
 * Wrap each row of a list so every `RollInText` inside it knows whether it may
 * roll in: the first `ROLL_ENTRANCE_ROWS` do, later ones appear as plain text
 * and roll only on change. Cells then need no index of their own.
 */
export function RollRow({ index, children }: { index: number; children: React.ReactNode }) {
  return (
    <RollEntrance.Provider value={rollsInAt(index)}>{children}</RollEntrance.Provider>
  );
}

interface RollInTextProps {
  text: string;
  className?: string;
  /** Roll length in ms; read once, when the element takes over. */
  duration?: number;
  /**
   * Whether it rolls in from blank on mount. Defaults to the enclosing
   * `RollRow`'s answer, or yes outside one. A change of `text` rolls either way.
   */
  entrance?: boolean;
  /** Pass the current mode when a responsive label switches truncation on/off. */
  truncate?: boolean;
}

/**
 * Text that does not roll in is plain until its value changes: Scritto costs a
 * span, a measurement and a shadow root per label, and a board of 80 rows spent
 * over half a second on labels nobody saw move. The change itself still rolls,
 * from the value that was showing.
 */
export function RollInText({ entrance, ...props }: RollInTextProps) {
  const inherited = useContext(RollEntrance);
  const [first] = useState({ text: props.text, enters: entrance ?? inherited });
  const [rolling, setRolling] = useState(first.enters);
  if (!rolling && props.text !== first.text) setRolling(true);
  if (!rolling) return <span className={props.className}>{props.text}</span>;
  return <RollingText {...props} from={first.enters ? undefined : first.text} />;
}

/**
 * The width `value` really gets in its truncating container: the browser lays
 * it out once as plain text, in the element's place, and the box is read back.
 * Guessing it from the display values around the label (a chip in a block of
 * names, a label over a button, a switcher between two icons) collapsed the
 * layouts the guess had not met to no text at all.
 */
function roomFor(value: string, span: HTMLElement, el: HTMLElement, container: HTMLElement): number {
  const probe = document.createElement("span");
  probe.setAttribute("aria-hidden", "true");
  // Scritto draws separate glyphs, so the probe must not kern or join them.
  probe.style.cssText = "display:inline-block;white-space:nowrap;font-kerning:none;font-variant-ligatures:none";
  probe.textContent = value;
  // Out of the flow, not hidden: hiding it would cancel a roll in progress.
  const position = el.style.position;
  el.style.position = "absolute";
  span.append(probe);
  const natural = parseFloat(getComputedStyle(probe).width) || 0;
  // An inline box is never clipped by its own `truncate`, only by its parent.
  const inline = getComputedStyle(container).display === "inline";
  const box = inline ? container.parentElement ?? container : container;
  const style = getComputedStyle(box);
  // The used width, to the fraction and before any transform. It must not be
  // rounded up: an element a hair wider than its box is replaced whole by the
  // browser's own ellipsis.
  let width = parseFloat(style.width) || 0;
  if (style.boxSizing === "border-box") {
    width -= (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0) +
      (parseFloat(style.borderLeftWidth) || 0) + (parseFloat(style.borderRightWidth) || 0);
  }
  probe.remove();
  el.style.position = position;
  // A shrink-wrapped box is exactly as wide as the value; the canvas may round
  // the same glyphs a little wider.
  return natural <= width + 0.05 ? Infinity : width - 0.5;
}

function RollingText({
  text,
  className,
  duration = TITLE_ROLL_MS,
  truncate,
  from,
}: Omit<RollInTextProps, "entrance"> & {
  /** The value to roll away from. Absent, it rolls in from blank on mount. */
  from?: string;
}) {
  const host = useRef<HTMLSpanElement>(null);
  const latest = useRef(text);
  const reduce = useReducedMotion() ?? false;
  /** Whether the element has taken over drawing the text. */
  const live = useRef(false);
  const initialized = useRef(false);
  const displayText = useRef((value: string) => value);

  // Declared first so it runs first: the load below reads the newest text.
  useLayoutEffect(() => {
    latest.current = text;
  });

  useLayoutEffect(() => {
    const span = host.current;
    if (!span) return;
    // On the first page of a visit the server already painted this text, and
    // rolling it in would flash. The exception is a page still hidden by a
    // pending PageReveal: nobody has seen the title yet.
    const entrance =
      from === undefined &&
      !initialized.current &&
      // Not `reduce`: the hook is still false on the hydrating render.
      !prefersReducedMotion() &&
      !(isInitialCommit() && !span.closest('[data-page-reveal="pending"]'));
    // An entrance starts from nothing, so the title waits unseen for the
    // element instead of showing and then vanishing when it takes over.
    if (entrance) span.style.opacity = "0";
    let cancelled = false;
    let frame = 0;
    let observer: ResizeObserver | undefined;
    loadScritto().then(
      () => {
        if (cancelled) return;
        const el = span.querySelector<Scritto>("scritto-text");
        span.style.opacity = "";
        if (!el) return;
        el.setOptions({ transition: { duration } });
        // A custom element is an atomic inline box, so its shadow-root glyphs
        // cannot receive the parent's native text-overflow ellipsis. Fit the
        // displayed value to a truncating container; aria-label keeps the full
        // value. Observe only constrained labels, never every table cell.
        const container = truncate === false ? null : span.closest<HTMLElement>(".truncate");
        if (container) {
          const context = document.createElement("canvas").getContext("2d");
          if (context) {
            displayText.current = (value) => {
              if (!container.matches(".truncate")) return value;
              const style = getComputedStyle(span);
              context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
              context.fontKerning = "none";
              const spacing = parseFloat(style.letterSpacing) || 0;
              return fitRollingText(value, roomFor(value, span, el, container), (glyph) => context.measureText(glyph).width + spacing);
            };
            // A shrink-wrapped label is only as wide as what it shows, so its
            // own box never reports that more room opened up. Its slot does,
            // and so does the slot's own parent.
            let shown: string | undefined;
            observer = new ResizeObserver(() => {
              const next = displayText.current(latest.current);
              if (next === shown) return;
              shown = next;
              el.update(next, false);
            });
            let slot: HTMLElement | null = container;
            for (let level = 0; slot && level < 3; slot = slot.parentElement) {
              if (getComputedStyle(slot).display === "contents") continue;
              observer.observe(slot);
              level += 1;
            }
            if (document.fonts.status === "loading") void document.fonts.ready.then(() => {
              if (!cancelled) el.update(displayText.current(latest.current), false);
            });
          }
        }
        const start = entrance ? "" : initialized.current || reduce ? undefined : from;
        live.current = true;
        initialized.current = true;
        if (start === undefined) {
          el.update(displayText.current(latest.current), false);
          return;
        }
        el.update(displayText.current(start), false);
        frame = requestAnimationFrame(() => el.update(displayText.current(latest.current), true));
      },
      // Offline or blocked: the plain text child is still there to read.
      () => {
        span.style.opacity = "";
      },
    );
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      observer?.disconnect();
      live.current = false;
      displayText.current = (value) => value;
      span.style.opacity = "";
    };
    // Rebind only when a responsive caller switches truncation modes.
    // Later changes of `text` roll through the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [truncate]);

  useLayoutEffect(() => {
    if (!live.current) return;
    host.current?.querySelector<Scritto>("scritto-text")?.update(displayText.current(text), !reduce);
  }, [text, reduce]);

  return (
    <span ref={host} className={className}>
      {createElement("scritto-text", { role: "img", "aria-label": text }, text)}
    </span>
  );
}
