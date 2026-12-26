"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { SettingsPhoneMenu } from "@/components/settings/settings-phone-menu";
import { isSettingId } from "@/components/settings/settings-index";
import { revealSetting } from "@/components/settings/reveal-setting";
import { SettingsDirtyContext, type SettingsDirtyRegistry } from "@/components/settings/settings-dirty";
import { SettingsSessionContext, type SettingsSessionData } from "@/components/settings/settings-session";
import { useConfirmDelete } from "@/components/ui/confirm-delete-modal";
import { useUnsavedChanges } from "@/components/ui/use-unsaved-changes";

/**
 * The Settings area's page frame: one scroller on the workspace panel, the
 * phone's way around, and the guard every form inside it shares. The list of
 * tabs is the app sidebar's (`settings-sidebar.tsx`), which swaps its body on
 * these routes.
 */
export function SettingsShell({
  session,
  children,
}: {
  /** The signed-in person, for the tabs that need only that. A promise so the
   * layout never awaits it: an await there sits above every tab's loading.tsx. */
  session: Promise<SettingsSessionData | null>;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const { confirmDelete, confirmDeleteModal } = useConfirmDelete();

  // Forms report on every keystroke; only the first and the last dirty one
  // change what is rendered here.
  const [dirty, setDirty] = useState(false);
  const dirtyKeys = useRef(new Set<string>());
  const registry = useMemo<SettingsDirtyRegistry>(
    () => ({
      set(key, on) {
        if (on) dirtyKeys.current.add(key);
        else dirtyKeys.current.delete(key);
        setDirty(dirtyKeys.current.size > 0);
      },
    }),
    []
  );
  useUnsavedChanges({
    dirty,
    confirmDelete,
    description: "What you changed on this page is not saved yet.",
  });

  // A Quick search result names its row in the hash. `hashchange` covers a
  // result on the tab already open, where the pathname does not move.
  useEffect(() => {
    let stop = () => {};
    const reveal = () => {
      stop();
      const id = decodeURIComponent(window.location.hash.slice(1));
      stop = isSettingId(id) ? revealSetting(id) : () => {};
    };
    reveal();
    window.addEventListener("hashchange", reveal);
    return () => {
      stop();
      window.removeEventListener("hashchange", reveal);
    };
  }, [pathname]);

  return (
    <SettingsDirtyContext.Provider value={registry}>
      <SettingsSessionContext.Provider value={session}>
        <div
          data-settings
          data-foley-scroll=""
          className="touch-scroll-clearance h-full overflow-y-auto overscroll-contain"
        >
          <SettingsPhoneMenu session={session} />
          <div className="px-5 pt-8 sm:px-8 sm:pt-12">{children}</div>
        </div>
        {confirmDeleteModal}
      </SettingsSessionContext.Provider>
    </SettingsDirtyContext.Provider>
  );
}
