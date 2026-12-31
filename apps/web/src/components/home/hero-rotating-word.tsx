"use client";

import React from "react";
import type { HeroRollingWordProps } from "./hero-rolling-word";

/* The headline's rotating word is the public site's only above-the-fold use of
   `motion/react`, and that library was the heaviest single thing every
   marketing page downloaded before it could show anything. So the word is
   server-rendered in its resting state, exactly where and how the animation
   leaves it, and the animated version is fetched after hydration and swapped in.

   Nothing moves in the swap: the fallback is the same inline-grid, sized by the
   same invisible copies of every word, so the headline's line breaks and the
   ghost beside it are settled before any JavaScript arrives. The swap waits for
   the module itself: `next/dynamic` rendered nothing while it downloaded, and on
   a phone the noun left the headline for a second or two. What a visitor loses
   if the module is slow (or never arrives) is the roll, not the sentence. */
let HeroRollingWord: React.ComponentType<HeroRollingWordProps> | null = null;
let loading = false;
const listeners = new Set<() => void>();

/* One store for the page: a module-scope one keeps the swap out of an effect's
   setState, which this repo's lint rules refuse (see nav-panel for the same
   pattern). */
function load() {
  if (loading) return;
  loading = true;
  import("./hero-rolling-word").then(
    (m) => {
      HeroRollingWord = m.HeroRollingWord;
      for (const notify of listeners) notify();
    },
    () => {
      loading = false;
    },
  );
}

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
  };
}

function useRollingWord() {
  React.useEffect(load, []);
  return React.useSyncExternalStore(
    subscribe,
    () => HeroRollingWord,
    // The server renders the resting word, never the animation.
    () => null
  );
}

/** The headline noun, server-rendered first and then rolled by Scritto. */
export function HeroRotatingWord(props: HeroRollingWordProps) {
  const rolling = useRollingWord();
  const { words, suffix = "", className, foregroundColor } = props;

  if (rolling) return React.createElement(rolling, props);

  return (
    <span className={`relative inline-grid ${className ?? ""}`}>
      {Array.from(new Set(words)).map((word, index) =>
        index === 0 ? (
          <span
            key={word}
            className="col-start-1 row-start-1 whitespace-nowrap"
            style={foregroundColor ? { color: foregroundColor } : undefined}
          >
            {word}
            {suffix}
          </span>
        ) : (
          /* Same generated-content sizers as hero-rolling-word.tsx. */
          <span
            key={word}
            aria-hidden
            data-word={`${word}${suffix}`}
            className="invisible col-start-1 row-start-1 whitespace-nowrap before:content-[attr(data-word)]"
          />
        )
      )}
    </span>
  );
}
