"use client";

import { useLinkStatus } from "next/link";
import type { LucideIcon } from "lucide-react";
import { Hint } from "@agent-hub/ui";
import { NavIcon } from "@/components/ui/nav-icon";
import { IntentLink } from "@/components/ui/intent-link";
import { RollingNumber } from "@/components/motion/rolling-number";
import { ROW_IDLE } from "@/components/shell/sidebar-row";
import { formatCount } from "@/lib/format";

const ROW_ACTIVE = "bg-muted text-foreground";

export function rowClass(collapsed: boolean) {
  return `press relative flex h-(--row-nav) items-center rounded-md text-sm font-medium transition-[color,background-color,opacity] has-[[data-pending]]:opacity-60 ${
    collapsed ? "w-9 justify-center self-center" : "w-full gap-2.5 px-2.5"
  }`;
}

/**
 * Pending state for the row the user just clicked.
 *
 * Server navigation in this app can take a beat, and `loading.tsx` only
 * appears once the router commits, so without this the click is
 * unacknowledged: the dead-click case response feedback exists to prevent.
 *
 * It used to be a white bar down the row's left edge, which read as a second
 * active marker beside the one `bg-muted` already draws, on the wrong row.
 * The row dims instead: the same thing every other pending control in the
 * console does, and it says "working" without claiming to be selected.
 *
 * `useLinkStatus` has to be called from inside the <IntentLink>, which is why this
 * is its own component rather than a flag on NavRow.
 */
function NavRowPending() {
  const { pending } = useLinkStatus();
  if (!pending) return null;
  return <span aria-hidden data-pending="" className="hidden" />;
}

export function NavRow({
  icon: Icon,
  label,
  href,
  active,
  badge = 0,
  urgent = false,
  hint,
  collapsed,
}: {
  icon?: LucideIcon;
  label: string;
  href: string;
  active: boolean;
  /** Numeric badge (e.g. active alert count), a dot when collapsed. */
  badge?: number;
  /** The count is a problem to fix (Alerts), not work waiting: drawn in red. */
  urgent?: boolean;
  /** The key after G that opens the page, for a Member who asked to see it. */
  hint?: string;
  collapsed: boolean;
}) {
  const row = (
    <IntentLink
      href={href}
      // The label overrides the row's text, so the count has to be in it too.
      aria-label={badge > 0 ? `${label} (${formatCount(badge)})` : label}
      aria-current={active ? "page" : undefined}
      data-highlight-row
      className={`${rowClass(collapsed)} ${active ? ROW_ACTIVE : ROW_IDLE}`}
    >
      {/* `data-nav-target`: inside a fold group, a click here opens the
          row's page and a click on the rest of the row folds the group. */}
      {/* `flex items-center`, not `block`: a block span takes the row's line
          height, not the icon's, and left every glyph ~2px above its label. */}
      <span
        data-nav-target
        // PixilUI's "new" state: the bell rings and the tray fills.
        data-state={badge > 0 ? "new" : undefined}
        className="relative flex shrink-0 items-center justify-center"
      >
        {Icon && <NavIcon icon={Icon} size={16} />}
        {badge > 0 && collapsed && (
          <span aria-hidden className={`absolute -top-1 -right-1 size-2 rounded-full ${urgent ? "bg-destructive" : "bg-muted-foreground"}`} />
        )}
      </span>
      {!collapsed && (
        <span data-nav-target className="truncate">
          {label}
        </span>
      )}
      {badge > 0 && !collapsed && (
        <span
          aria-hidden
          className={`ml-auto shrink-0 text-xs ${urgent ? "bg-tone-red text-tone-red-ink rounded-full px-1.5 font-semibold" : "px-1.5 font-medium"}`}
        >
          <RollingNumber value={badge} />
        </span>
      )}
      {hint && !collapsed && (
        <kbd aria-hidden className={`text-muted-foreground shrink-0 font-sans text-xs ${badge > 0 ? "" : "ml-auto"}`}>
          G {hint}
        </kbd>
      )}
      <NavRowPending />
    </IntentLink>
  );
  if (!collapsed) return row;
  return (
    <Hint label={label} side="right">
      {row}
    </Hint>
  );
}
