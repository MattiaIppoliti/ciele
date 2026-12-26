"use client";

import dynamic from "next/dynamic";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { DashboardPreferences } from "@agent-hub/core";
import { Button } from "@agent-hub/ui";
import type { NavAccess } from "@/components/shell/nav";
import { SlotPortal, TOP_BAR_SLOT } from "@/components/shell/slot-portal";
import { EmptyState } from "@/components/ui/empty-state";
import { allowedCards, parseDashboard, resolveDashboard } from "./dashboard-cards";

const CustomizeDialog = dynamic(() => import("./customize-dialog").then((module) => module.CustomizeDialog));

const STALE_MS = 60_000;

/** The Customize button, the empty page, and a fresh read when somebody comes back to the tab. */
export function DashboardShell({
  saved,
  access,
  children,
}: {
  saved: DashboardPreferences | null;
  access: NavAccess;
  /** The cards, drawn on the server. */
  children: ReactNode;
}) {
  const router = useRouter();
  const [customizing, setCustomizing] = useState(false);
  const loadedAt = useRef(0);

  // `children` is a new tree after every read of the page, a save included.
  useEffect(() => {
    loadedAt.current = Date.now();
  }, [children]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== "visible" || Date.now() - loadedAt.current < STALE_MS) return;
      loadedAt.current = Date.now();
      router.refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [router]);

  const prefs = useMemo(() => parseDashboard(saved), [saved]);
  const customize = () => setCustomizing(true);

  if (allowedCards(access).length === 0) {
    return <EmptyState className="flex-1" title="Your role has no cards to show." />;
  }
  return (
    <>
      <SlotPortal id={TOP_BAR_SLOT}>
        <Button size="sm" variant="outline" onClick={customize}>
          Customize
        </Button>
      </SlotPortal>
      {resolveDashboard(prefs, access).length === 0 ? (
        <EmptyState className="flex-1" title="Your dashboard is empty" description="Choose the cards you want to see.">
          <Button onClick={customize}>Customize</Button>
        </EmptyState>
      ) : (
        children
      )}
      {customizing && <CustomizeDialog saved={prefs} access={access} onClose={() => setCustomizing(false)} />}
    </>
  );
}
