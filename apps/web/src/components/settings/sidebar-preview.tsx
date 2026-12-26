"use client";

import { LifeBuoy } from "lucide-react";
import type { SidebarPreferences } from "@agent-hub/core";
import { navItem, type NavAccess } from "@/components/shell/nav";
import { NavRow } from "@/components/shell/nav-row";
import { NavSection } from "@/components/shell/nav-tree";
import { goLetter } from "@/components/shell/shell-hotkeys";
import { visibleGroups, type SidebarItemId } from "@/components/shell/sidebar-preferences";

const SAMPLE_COUNTS: Partial<Record<SidebarItemId, number>> = { inbox: 3, "my-tasks": 2, notifications: 4, alerts: 1 };

/** The sidebar as the draft would draw it. A picture: the form beside it says the same. */
export function SidebarPreview({ prefs, access }: { prefs: SidebarPreferences; access: NavAccess }) {
  return (
    <figure className="space-y-3">
      <div inert aria-hidden data-foley-silent className="bg-shell border-alpha-medium rounded-xl border p-3">
        {visibleGroups(prefs, access).map((group, index) => (
          <NavSection key={group.id} label={group.label} collapsed={false} first={index === 0}>
            {group.items.map((item) => (
              <NavRow
                key={item.id}
                icon={item.id === "support" ? LifeBuoy : navItem(item.id).icon}
                label={item.label}
                href="#"
                active={index === 0 && item.id === group.items[0]?.id}
                collapsed={false}
                badge={prefs.showCounts === false ? 0 : (SAMPLE_COUNTS[item.id] ?? 0)}
                urgent={item.id === "alerts"}
                hint={prefs.shortcutHints && item.id !== "support" ? goLetter(item.id) : undefined}
              />
            ))}
          </NavSection>
        ))}
      </div>
      <figcaption className="text-muted-foreground text-xs">Preview. The numbers are examples.</figcaption>
    </figure>
  );
}
