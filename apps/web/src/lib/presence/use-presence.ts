import { useCallback, useSyncExternalStore } from "react";
import type { PresentMember } from "@agent-hub/core";
import { NOBODY, presentOthers, subscribePresence, type PresenceTarget } from "@/lib/presence/presence";

/** The colleagues who have the same thing open now. Reading it also shows this Member to them. */
export function usePresence(kind: PresenceTarget["kind"], id: string): readonly PresentMember[] {
  return useSyncExternalStore(
    useCallback((reader) => subscribePresence({ kind, id }, reader), [kind, id]),
    () => presentOthers({ kind, id }),
    () => NOBODY
  );
}
