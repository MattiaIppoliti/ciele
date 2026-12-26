"use client";

import { Suspense, use, useState } from "react";
import { usePathname } from "next/navigation";
import { ArrowLeft, ChevronDown } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@agent-hub/ui";
import { SettingsNavList, useBackToApp } from "@/components/settings/settings-sidebar";
import { settingsTabLabel } from "@/components/settings/settings-nav";
import type { SettingsSessionData } from "@/components/settings/settings-session";

/**
 * Getting around Settings where there is no sidebar (phones and touch
 * tablets): the way back and the open tab's name, which opens the same list
 * the desktop sidebar shows.
 */
export function SettingsPhoneMenu({ session }: { session: Promise<SettingsSessionData | null> }) {
  return (
    <div className="touch-navigation bg-content border-alpha-medium sticky top-0 z-20 h-13 items-center gap-1 border-b px-2">
      <Suspense fallback={null}>
        <PhoneMenu session={session} />
      </Suspense>
    </div>
  );
}

function PhoneMenu({ session }: { session: Promise<SettingsSessionData | null> }) {
  const data = use(session);
  const access = data?.access ?? { role: null, capabilities: [] };
  const pathname = usePathname();
  const backToApp = useBackToApp(access);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        aria-label="Back to app"
        onClick={backToApp}
        className="press-control text-muted-foreground flex size-11 shrink-0 items-center justify-center rounded-lg"
      >
        <ArrowLeft aria-hidden className="size-5" />
      </button>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        className="press-control flex min-h-11 min-w-0 items-center gap-1.5 rounded-lg px-2 text-sm font-semibold"
      >
        <span className="truncate">{settingsTabLabel(pathname) ?? "Settings"}</span>
        <ChevronDown aria-hidden className="text-muted-foreground size-4 shrink-0" />
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          data-settings
          className="bg-background top-0 left-0 flex h-dvh max-h-none w-screen max-w-none translate-x-0 translate-y-0 flex-col gap-0 rounded-none border-0 p-0 pt-[env(safe-area-inset-top)] pb-[calc(5.5rem+env(safe-area-inset-bottom))] sm:max-w-none"
        >
          <DialogTitle className="sr-only">All settings</DialogTitle>
          <SettingsNavList access={access} demo={data?.demo ?? false} onNavigate={() => setOpen(false)} />
        </DialogContent>
      </Dialog>
    </>
  );
}
