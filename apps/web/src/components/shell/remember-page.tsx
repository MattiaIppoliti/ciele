"use client";

import { useEffect } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { rememberReturnPath } from "@/components/shell/return-path";

/**
 * Notes the open page for Settings' "Back to app", its query included, so an
 * open Conversation is still open on return. Mount inside a Suspense boundary:
 * it reads the search params.
 */
export function RememberPage() {
  const pathname = usePathname();
  const query = useSearchParams().toString();
  useEffect(() => {
    rememberReturnPath(query ? `${pathname}?${query}` : pathname);
  }, [pathname, query]);
  return null;
}
