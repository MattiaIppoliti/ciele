"use client";

import { createContext, useContext, useEffect, useId } from "react";
import { useUnsavedChanges } from "@/components/ui/use-unsaved-changes";

/**
 * Which forms on the open Settings page hold unsaved edits. The shell owns the
 * set and asks before a link, a shortcut or Log out would unmount them.
 */
export interface SettingsDirtyRegistry {
  set(key: string, dirty: boolean): void;
}

export const SettingsDirtyContext = createContext<SettingsDirtyRegistry | null>(
  null,
);

/**
 * Report a form's dirty flag to the Settings shell, and warn on reload while
 * it is dirty. Outside Settings only the reload warning applies.
 */
export function useSettingsDirty(dirty: boolean) {
  const registry = useContext(SettingsDirtyContext);
  const key = useId();

  useEffect(() => {
    registry?.set(key, dirty);
    return () => registry?.set(key, false);
  }, [registry, key, dirty]);

  useUnsavedChanges({ dirty });
}
