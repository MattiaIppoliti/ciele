"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppSquircleFilter } from "@/components/v1/skiper63";
import { CookieConsent } from "@/components/cookie-consent/cookie-consent";
import { TOAST_EVENT, type ToastNote } from "@/lib/toast-events";
import { nothing } from "@/lib/optional-part";

/* Both are drawn with `motion/react`, and this component is in the root layout:
   imported here they put that library in the first load of every page, the
   public site and the embedded widget included, before anyone could see either. */
const loadToasts = () => import("@/components/notifications/toasts").then((m) => m.Toasts);
const Toasts = dynamic(() => loadToasts().catch(nothing), { ssr: false });
const TextFieldMotion = dynamic(
  () => import("@/components/motion/text-field-motion").then((m) => m.TextFieldMotion).catch(nothing),
  { ssr: false },
);

/** Holds the toasts sent before the stack has loaded, then hands them over in order. */
function LazyToasts() {
  const [wanted, setWanted] = useState(false);
  const held = useRef<ToastNote[]>([]);
  const stop = useRef<(() => void) | null>(null);

  useEffect(() => {
    const hold = (event: Event) => {
      held.current.push((event as CustomEvent<ToastNote>).detail);
      setWanted(true);
    };
    window.addEventListener(TOAST_EVENT, hold);
    stop.current = () => window.removeEventListener(TOAST_EVENT, hold);
    // In the console a toast can be the news that the connection is gone, when
    // it is too late to fetch the stack: have it ready once the page is.
    const early = document.documentElement.dataset.appSurface === "admin"
      ? window.setTimeout(() => void loadToasts().catch(nothing), 3000)
      : undefined;
    return () => {
      window.clearTimeout(early);
      stop.current?.();
    };
  }, []);

  const handOver = useCallback(() => {
    stop.current?.();
    for (const detail of held.current.splice(0)) {
      window.dispatchEvent(new CustomEvent(TOAST_EVENT, { detail }));
    }
  }, []);

  return wanted ? <Toasts onListening={handOver} /> : null;
}

/** Mounts with the first field that takes the focus; it reads the focused field on mount. */
function LazyTextFieldMotion() {
  const [wanted, setWanted] = useState(false);

  useEffect(() => {
    if (wanted) return;
    const check = () => {
      if (document.activeElement?.matches("input, textarea")) setWanted(true);
    };
    // A field can hold the focus already: `autoFocus`, or a visitor faster than the script.
    check();
    document.addEventListener("focusin", check);
    return () => document.removeEventListener("focusin", check);
  }, [wanted]);

  return wanted ? <TextFieldMotion /> : null;
}

/** One client boundary for ambient interactions shared by every route. */
export function AppInteractions() {
  return <><LazyToasts /><LazyTextFieldMotion /><AppSquircleFilter /><CookieConsent /></>;
}
