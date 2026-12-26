import { randomId } from "@/lib/random-id";

const KEY = "ciele-visitor";

/** The id of this page load, for a frame whose browser refuses storage. */
let unstored: string | null = null;

/**
 * The anonymous Visitor's id: minted once per browser and kept in
 * localStorage, so the widget's history and escalations stay tied together
 * across page loads. Where the browser refuses storage to the frame, the id
 * lasts as long as the page: the chat must still send.
 */
export function visitorId(): string {
  try {
    const stored = localStorage.getItem(KEY);
    if (stored) return stored;
    const id = randomId();
    localStorage.setItem(KEY, id);
    return id;
  } catch {
    return (unstored ??= randomId());
  }
}
