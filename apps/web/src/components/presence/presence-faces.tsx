"use client";

import { conversationPresenceSentence } from "@agent-hub/core";
import { Hint } from "@agent-hub/ui";
import { AvatarStack } from "@/components/work/work-ui";
import { usePresence } from "@/lib/presence/use-presence";

/** The faces of the colleagues who have this Conversation open. Nothing while there are none. */
export function PresenceFaces({ conversationId }: { conversationId: string }) {
  const others = usePresence("conversation", conversationId);
  const sentence = conversationPresenceSentence(others);
  if (!sentence) return null;
  return (
    <Hint label={sentence}>
      <span role="img" aria-label={sentence} className="inline-flex shrink-0">
        <AvatarStack people={[...others]} max={3} />
      </span>
    </Hint>
  );
}
