import type { ChatMsg } from "@/components/chat/chat-thread";

/**
 * The public demo's own conversations, kept in this tab. The server saves none
 * of them, so a reload or a click in the sidebar reads the thread from here.
 */
const PREFIX = "ciele-demo-chat:";

export function saveDemoTranscript(conversationId: string | null, messages: readonly ChatMsg[]): void {
  if (!conversationId || messages.length === 0) return;
  try {
    window.sessionStorage.setItem(PREFIX + conversationId, JSON.stringify(messages));
  } catch {
    // Private mode or a full store: the thread lives until the page closes.
  }
}

export function readDemoTranscript(conversationId: string): ChatMsg[] | null {
  try {
    const stored = window.sessionStorage.getItem(PREFIX + conversationId);
    return stored ? (JSON.parse(stored) as ChatMsg[]) : null;
  } catch {
    return null;
  }
}

/** Whether the server never knew this thread, because the demo made it up. */
export function isDemoConversation(conversationId: string): boolean {
  return conversationId.startsWith("demo-");
}
