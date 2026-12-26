import { presenceDelay, type PresentMember } from "@agent-hub/core";
import { startPolling } from "@/lib/poll-loop";

/**
 * This tab's presence on one target: the beats it sends, and who they answered.
 *
 * Every reader of one target shares one session, so the faces in the header and
 * the line above the reply box cost one request and not two. The first reader
 * starts it and the last one to go ends it. It lives outside React, so a beat
 * renders only the parts that read it and never the page around them.
 */

export const PRESENCE_PATH = "/api/presence";
/** While somebody types, one writing beat in this time is enough. */
const WRITING_BEAT_MS = 10_000;

export interface PresenceTarget {
  kind: "conversation";
  id: string;
}
type Writing = "reply" | "note";

/** Stable, because React compares snapshots by identity. */
export const NOBODY: readonly PresentMember[] = [];

function sameOthers(a: readonly PresentMember[], b: readonly PresentMember[]): boolean {
  return (
    a.length === b.length &&
    a.every((one, i) => one.userId === b[i]!.userId && one.name === b[i]!.name && one.writing === b[i]!.writing)
  );
}

class PresenceSession {
  others = NOBODY;
  readonly readers = new Set<() => void>();
  private stopLoop: (() => void) | null = null;
  private leaving: Promise<unknown> = Promise.resolve();
  private held = false;
  private lastWriting: { what: Writing; at: number } | null = null;

  constructor(private readonly target: PresenceTarget) {}

  open() {
    document.addEventListener("visibilitychange", this.onVisibility);
    window.addEventListener("pagehide", this.leave);
    window.addEventListener("pageshow", this.onPageShow);
    this.onVisibility();
  }

  close() {
    document.removeEventListener("visibilitychange", this.onVisibility);
    window.removeEventListener("pagehide", this.leave);
    window.removeEventListener("pageshow", this.onPageShow);
    this.leave();
  }

  writing(what: Writing) {
    const now = Date.now();
    if (this.lastWriting?.what === what && now - this.lastWriting.at < WRITING_BEAT_MS) return;
    this.lastWriting = { what, at: now };
    this.beat(what);
  }

  hold(held: boolean) {
    this.held = held;
    if (!held && document.visibilityState === "hidden") this.leave();
  }

  /** Beats now, and then for as long as this tab counts as here. */
  private beat(writing?: Writing) {
    this.stopLoop?.();
    let what = writing;
    this.stopLoop = startPolling(async (signal) => {
      // A leave that is still on its way would delete what this beat writes.
      await this.leaving;
      if (signal.aborted) return null;
      const answer = await this.send(what ? { writing: what } : {}, signal);
      if (signal.aborted) return null;
      what = undefined;
      this.show(answer.others);
      // Refused: the target is gone, or not this Member's to open. Coming back
      // to the tab asks again.
      return answer.refused ? null : presenceDelay(answer.others.length);
    });
  }

  private readonly leave = () => {
    if (!this.stopLoop) return;
    this.stopLoop();
    this.stopLoop = null;
    this.lastWriting = null;
    this.show(NOBODY);
    // Survives the page it is sent from.
    this.leaving = this.send({ leave: true });
  };

  private readonly onVisibility = () => {
    if (document.visibilityState !== "hidden") this.beat();
    else if (!this.held) this.leave();
  };

  /** Back from the browser's page cache, where `pagehide` ended the beats. */
  private readonly onPageShow = (event: PageTransitionEvent) => {
    if (event.persisted) this.beat();
  };

  private show(others: readonly PresentMember[]) {
    if (sameOthers(this.others, others)) return;
    this.others = others;
    for (const reader of this.readers) reader();
  }

  /** A beat that fails shows nobody and says nothing. */
  private async send(
    extra: { writing?: Writing; leave?: true },
    signal?: AbortSignal
  ): Promise<{ others: readonly PresentMember[]; refused: boolean }> {
    try {
      const response = await fetch(PRESENCE_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...this.target, ...extra }),
        cache: "no-store",
        redirect: "manual",
        keepalive: extra.leave,
        signal,
      });
      if (!response.ok) return { others: NOBODY, refused: response.status >= 400 && response.status < 500 };
      const body = (await response.json()) as { others?: PresentMember[] };
      return { others: Array.isArray(body.others) ? body.others : NOBODY, refused: false };
    } catch {
      return { others: NOBODY, refused: false };
    }
  }
}

const sessions = new Map<string, PresenceSession>();
const keyOf = (target: PresenceTarget) => `${target.kind}:${target.id}`;

/** Reads a target's presence, and sends this tab's own for as long as anybody reads it. */
export function subscribePresence(target: PresenceTarget, reader: () => void): () => void {
  const key = keyOf(target);
  let session = sessions.get(key);
  if (!session) {
    session = new PresenceSession(target);
    sessions.set(key, session);
    session.open();
  }
  const current = session;
  current.readers.add(reader);
  return () => {
    current.readers.delete(reader);
    // Not at once: React may remount a reader in the same breath, and a leave
    // between two beats would make this Member blink on every other screen.
    setTimeout(() => {
      if (current.readers.size > 0 || sessions.get(key) !== current) return;
      sessions.delete(key);
      current.close();
    }, 0);
  };
}

export const presentOthers = (target: PresenceTarget): readonly PresentMember[] =>
  sessions.get(keyOf(target))?.others ?? NOBODY;

/** The person typed. It says that they write, and never what. */
export const markWriting = (target: PresenceTarget, what: Writing) => sessions.get(keyOf(target))?.writing(what);

/** Whether this tab holds unsent work, which keeps it present while it is hidden. */
export const holdPresence = (target: PresenceTarget, held: boolean) => sessions.get(keyOf(target))?.hold(held);
