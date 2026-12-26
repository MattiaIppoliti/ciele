import type { SharedChatMessage, StoredMessage } from "@agent-hub/core";

export type SharedChatRow = { kind: "message"; message: StoredMessage } | { kind: "omitted"; id: string };

/**
 * A Shared Chat's messages as transcript rows. A reply that lost every part has
 * no bubble, and one that lost a card says so on a line under it.
 */
export function sharedChatRows(messages: readonly SharedChatMessage[]): SharedChatRow[] {
  return messages.flatMap(({ id, role, createdAt, content, omitted }): SharedChatRow[] => [
    ...(content.length > 0
      ? [
          {
            kind: "message" as const,
            message: { id, conversationId: "", role, content, createdAt, flowId: null, flowName: null, feedback: 0 as const, trace: null },
          },
        ]
      : []),
    ...(omitted ? [{ kind: "omitted" as const, id: `${id}-omitted` }] : []),
  ]);
}
