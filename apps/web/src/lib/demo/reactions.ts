import type { MessageReaction } from "@agent-hub/core";

/**
 * Emoji reactions in the public demo. The server keeps nothing, so a reaction
 * lives in this tab, behind the same request shape as `/api/chat/reactions`.
 */
const PREFIX = "ciele-demo-reaction:";
const VISITOR = { actorId: "demo-visitor", actorName: "You" };

export async function demoReactionRequest(url: string, init?: RequestInit): Promise<Response> {
  const params = new URLSearchParams(url.split("?")[1]);
  const messageId = params.get("messageId") ?? "";
  const channelMessageId = params.has("channelId") ? messageId : null;
  const key = PREFIX + messageId;
  let emoji = read(key);
  if (init?.method === "POST") {
    const change = JSON.parse(String(init.body)) as { emoji: string; selected: boolean };
    // One reaction per person: another emoji replaces it, the same one removes it.
    emoji = change.selected ? change.emoji : null;
    write(key, emoji);
  }
  const reactions: MessageReaction[] = emoji
    ? [{ organizationId: "demo-org", messageId, channelMessageId, ...VISITOR, emoji }]
    : [];
  return Response.json({ reactions, actorId: VISITOR.actorId });
}

function read(key: string): string | null {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, emoji: string | null): void {
  try {
    if (emoji) window.sessionStorage.setItem(key, emoji);
    else window.sessionStorage.removeItem(key);
  } catch {
    // Private mode: the reaction shows until the page closes.
  }
}
