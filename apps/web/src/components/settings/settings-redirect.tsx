"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * Sends the Member to another Settings tab from the browser.
 *
 * What a Settings page answers with in place of `redirect()` when the Member
 * may not open it. These pages stream behind their `loading.tsx`, and a
 * redirect that arrives in the stream is applied by the router after the
 * skeleton is already on screen: that is the path that replaced Settings with
 * "This page couldn't load". The server
 * has already refused by the time this renders: it sends this component and
 * none of the tab's data. The General tab has always answered this way.
 */
export function SettingsRedirect({ to }: { to: string }) {
  const router = useRouter();
  useEffect(() => {
    router.replace(to);
  }, [router, to]);
  return null;
}
