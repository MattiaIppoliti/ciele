"use client";

import { Button as CieleButton } from "@agent-hub/ui";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { SiteLink as Link } from "@/components/marketing/site-link";
import { prefersReducedMotion } from "@agent-hub/ui/reduced-motion";
import { ArrowRight, X } from "lucide-react";
import { EASE_OUT_CSS } from "@/lib/ease";
import styles from "./release-announcement.module.css";

// A new campaign key makes the next release visible even after this one was dismissed.
const STORAGE_KEY = "arc-announcement:ciele-release-2026-09-23";
const CHANGE_EVENT = "ciele-release-announcement-change";
function subscribe(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}
function wasDismissed() {
  try { return window.localStorage.getItem(STORAGE_KEY) === "dismissed"; }
  catch { return false; }
}

/** Single-release variant of Arc's announcement bar, with its layout and dismiss motion. */
export function ReleaseAnnouncement({ onHeightChange }: { onHeightChange: (height: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const storedDismissal = useSyncExternalStore(subscribe, wasDismissed, () => false);
  const barRef = useRef<HTMLElement>(null);
  // "closing" outlasts the stored dismissal, which would otherwise take the bar
  // away before it has folded.
  const [phase, setPhase] = useState<"open" | "closing" | "closed">("open");
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = new ResizeObserver(() => onHeightChange(node.getBoundingClientRect().height));
    observer.observe(node);
    return () => observer.disconnect();
  }, [onHeightChange]);

  const dismiss = () => {
    const bar = barRef.current;
    setPhase("closing");
    try { window.localStorage.setItem(STORAGE_KEY,"dismissed"); } catch { /* Dismiss still works when storage is blocked. */ }
    window.dispatchEvent(new Event(CHANGE_EVENT));
    if (!bar || prefersReducedMotion()) return setPhase("closed");
    // The browser's own animation: `motion/react` here put that library in the
    // first load of every public page.
    const fold = bar.animate(
      [{ height: `${bar.offsetHeight}px` }, { height: "0px" }],
      { duration: 300, easing: EASE_OUT_CSS, fill: "forwards" },
    );
    fold.onfinish = () => setPhase("closed");
  };

  return <div ref={ref} className={styles.collapse}>
    {(phase === "closing" || (phase === "open" && !storedDismissal)) && <section ref={barRef} aria-label="New Ciele release" className={styles.section}>
        <div className={styles.bar}>
          <div aria-hidden="true" />
          <p className={styles.message}>
            <span>Ciele’s latest release is here.</span>
            <Link href="/change-log" className={`${styles.cta} press-text`}>See what’s new <ArrowRight className="size-3.5" aria-hidden="true" /></Link>
          </p>
          <CieleButton variant="ghost" size="icon-sm" type="button" aria-label="Dismiss release announcement" className={`${styles.icon} press-control`} onClick={dismiss}><X className="size-4" aria-hidden="true" /></CieleButton>
        </div>
      </section>}
  </div>;
}
