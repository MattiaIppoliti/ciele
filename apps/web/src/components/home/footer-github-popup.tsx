"use client";

import { RollingNumber } from "@/components/motion/rolling-number";

import { RollInText } from "@/components/motion/roll-in-text";


// Adapted from Saurabh Sharma's Great UI Github Card.
// https://great-ui.com/components/github-card — Great UI Custom License Agreement.
import { useEffect, useState, type PointerEvent } from "react";
import { AnimatePresence, motion, useMotionValue, useSpring } from "motion/react";
import { useReducedMotion } from "@agent-hub/ui/reduced-motion";
import styles from "./footer-github-card.module.css";
import type { FooterGithubProfile } from "@/lib/marketing/github-profile";


type Day = { date: string; count: number; level: number };

const isCount = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;

/** The answer's days, or an error when any of them is not one. Written out: a
 *  schema library here is larger than the rest of this file many times over. */
export function parseActivity(data: unknown): Day[] {
  const days = (data as { contributions?: unknown } | null)?.contributions;
  if (!Array.isArray(days)) throw new Error("GitHub activity unavailable");
  return days.map((entry: unknown) => {
    const { date, count, level } = (entry ?? {}) as Record<string, unknown>;
    if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !isCount(count) || !isCount(level) || level > 4) {
      throw new Error("GitHub activity unavailable");
    }
    return { date, count, level };
  });
}

let activityRequest: Promise<Day[]> | undefined;

function loadActivity(username: string) {
  activityRequest ??= fetch(`https://github-contributions-api.jogruber.de/v4/${encodeURIComponent(username)}?y=last`, {
    signal: AbortSignal.timeout(10_000),
  }).then(async (response) => {
    if (!response.ok) throw new Error("GitHub activity unavailable");
    const contributions = parseActivity(await response.json());
    const today = new Date().toISOString().slice(0, 10);
    const days = contributions.filter((day) => day.date <= today)
      .sort((a, b) => a.date.localeCompare(b.date)).slice(-119);
    if (!days.length) throw new Error("GitHub activity unavailable");
    return days;
  });
  return activityRequest;
}

/** The card itself. It stays mounted while closed so that it can fade out. */
export function FooterGithubPopup({ profile, open }: { profile: FooterGithubProfile; open: boolean }) {
  const PROFILE = `https://github.com/${profile.username}`;
  const [activity, setActivity] = useState<Day[] | null>(null);
  const [failed, setFailed] = useState(false);
  const reducedMotion = useReducedMotion();
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const rotateX = useSpring(x, { stiffness: 300, damping: 20 });
  const rotateY = useSpring(y, { stiffness: 300, damping: 20 });

  useEffect(() => {
    if (!open) {
      x.set(0);
      y.set(0);
      return;
    }
    let active = true;
    void loadActivity(profile.username).then(
      (days) => { if (active) setActivity(days); },
      () => { if (active) setFailed(true); },
    );
    return () => { active = false; };
  }, [open, profile.username, x, y]);

  function tilt(event: PointerEvent<HTMLElement>) {
    if (reducedMotion || event.pointerType !== "mouse") return;
    const rect = event.currentTarget.getBoundingClientRect();
    x.set(-((event.clientY - rect.top) / rect.height - 0.5) * 10);
    y.set(((event.clientX - rect.left) / rect.width - 0.5) * 10);
  }

  return (
      <AnimatePresence>
        {open && (
          <motion.div className={styles.card} aria-label={`${profile.name} on GitHub`} role="region"
            initial={{ opacity: 0, y: reducedMotion ? 0 : 6, scale: reducedMotion ? 1 : 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0 }}
            transition={{ duration: reducedMotion ? 0 : 0.2 }}
            style={{ rotateX, rotateY }} onPointerMove={tilt}
            onPointerLeave={() => { x.set(0); y.set(0); }}
          >
            <div className="mb-4 flex items-center gap-4">
              {/* External public profile image, loaded only when the preview opens. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`${PROFILE}.png?size=96`} alt="" width={48} height={48}
                className="border-border size-12 rounded-full border object-cover" />
              <div className="min-w-0">
                <p className="text-foreground text-base font-semibold"><RollInText text={profile.name} /></p>
                <a href={PROFILE} target="_blank" rel="noopener noreferrer"
                  className="press-text text-sm hover:text-foreground">@{profile.username}</a>
              </div>
            </div>
            {activity ? (
              <>
                <div className={styles.grid} aria-label="GitHub contribution activity for the last 119 days">
                  {activity.map((day) => (
                    <span key={day.date} className={styles.cell} data-level={day.level}
                      title={`${day.count} contributions on ${day.date}`} />
                  ))}
                </div>
                <p className="mt-3 font-mono text-xs">
                  <RollInText text={activity.reduce((total, day) => total + day.count, 0).toLocaleString("en-US")} /> contributions in the last <RollingNumber value={activity.length} /> days
                </p>
              </>
            ) : (
              <p className="text-xs" role="status"><RollInText text={failed ? "Contribution activity unavailable." : "Loading contribution activity…"} /></p>
            )}
          </motion.div>
        )}
      </AnimatePresence>
  );
}
