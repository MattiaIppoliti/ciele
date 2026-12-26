"use client";
import { useState, useSyncExternalStore, type ReactNode } from "react";
import { useRouter, usePathname, useSearchParams } from "next/navigation";
import { Flag } from "lucide-react";
import type { ThreadTarget } from "@agent-hub/core";
import { useThreadPreferences } from "@/components/thread-preferences";
import {
  ContextMenu,
  ContextMenuButton,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/motion/context-menu";
import { ConfirmDeleteModal } from "@/components/ui/confirm-delete-modal";
import { deleteThreadAction } from "@/app/thread-actions";
import { actionErrorMessage } from "@/lib/action-error";
import { chatSession } from "@/lib/chat-session";
import { cn } from "@/lib/utils";
import { toast } from "@/lib/toast";
import { useTouchNavigation } from "@/components/shell/mobile-navigation";

/**
 * One conversation or group in a list, with the console's own menu for what a
 * Member can do to it: open, flag, archive, delete. The "…" button and a
 * right-click open the same menu. The button shows on hover, on focus and
 * always where there is no hover. The row itself, the first child, keeps its
 * own look and click.
 */
export function ThreadRow({ target, label, href, height = 64, disabled = false, dimmed = disabled, canDelete = true, onDeleted, children }: {
  target: ThreadTarget; label: string;
  /** Where the row opens. Absent, the menu leaves out the two link actions. */
  href?: string; height?: number | string;
  disabled?: boolean;
  /** Draws the row as unavailable. A list in selection mode turns the menu off and keeps the look. */
  dimmed?: boolean; canDelete?: boolean; onDeleted?: () => void; children: ReactNode;
}) {
  const preferences = useThreadPreferences();
  const touch = useTouchNavigation();
  const [pending, setPending] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  // The menu stays mounted while closed, so a long list mounts each one on
  // its first open only.
  const [armed, setArmed] = useState(false);
  const router = useRouter(); const pathname = usePathname(); const search = useSearchParams();
  const session = useSyncExternalStore(chatSession.subscribe, chatSession.getSnapshot, chatSession.getSnapshot);
  const busy = disabled || pending || preferences.busy(target) || !preferences.ready || (session.busy && (target.kind === "channel" ? pathname === `/teammates/channels/${target.id}` : session.conversationId === target.id));
  const size = typeof height === "number" ? `${height}px` : height;
  const archived = preferences.archived(target); const flagged = preferences.flagged(target);
  async function archive() {
    setPending(true);
    try { await preferences.set(target, "archive", !archived); toast.success(archived ? "Restored" : "Archived for you"); }
    catch { toast.error("Could not update archive. Try again."); }
    finally { setPending(false); }
  }
  async function flag() {
    setPending(true);
    try { await preferences.set(target, "flag", !flagged); toast.success(flagged ? "Flag removed" : "Flagged for you"); }
    catch { toast.error("Could not update flag. Try again."); }
    finally { setPending(false); }
  }
  async function copyLink() {
    try { await navigator.clipboard.writeText(new URL(href!, window.location.origin).href); toast.success("Link copied"); }
    catch { toast.error("Could not copy the link."); }
  }
  async function remove() {
    setPending(true);
    try {
      await deleteThreadAction(target); preferences.removed(target);
      if (target.kind === "conversation") chatSession.forget(target.id); setDeleteOpen(false);
      if (onDeleted) onDeleted();
      else if (target.kind === "channel" && pathname === `/teammates/channels/${target.id}`) router.push("/teammates");
      else if (target.kind === "conversation" && search.get("c") === target.id) chatSession.requestNewChat();
      router.refresh(); toast.success("Deleted");
    } catch (error) { toast.error(actionErrorMessage(error, "Could not delete. Try again.")); }
    finally { setPending(false); }
  }
  return <>
    <ContextMenu open={menuOpen} onOpenChange={(open) => { setMenuOpen(open); if (open) setArmed(true); }}>
      <ContextMenuTrigger disabled={busy}>
        <div
          role="group"
          aria-label={label}
          className={cn(
            "group/thread relative flex items-center [&>:first-child]:w-full [&>:first-child]:pr-9 [&>a:first-child]:h-full",
            flagged && "[&>:first-child]:pr-14",
            dimmed && "opacity-55"
          )}
          style={{ height: touch ? `max(44px, ${size})` : size }}
        >
          {children}
          {flagged && (
            <Flag
              role="img"
              aria-label="Flagged"
              className="text-muted-foreground pointer-events-none absolute top-1/2 right-9 size-3.5 -translate-y-1/2"
            />
          )}
          <div className={cn(
            "absolute inset-y-0 right-1 flex items-center opacity-0 transition-opacity group-focus-within/thread:opacity-100 group-hover/thread:opacity-100 [@media(hover:none)]:opacity-100",
            menuOpen && "opacity-100"
          )}>
            <ContextMenuButton label={`Actions for ${label}`} disabled={busy} />
          </div>
        </div>
      </ContextMenuTrigger>
      {armed && (
        <ContextMenuContent ariaLabel={`Actions for ${label}`} className="w-56">
          {href && (
            <>
              <ContextMenuItem shortcut="O" onSelect={() => window.open(href, "_blank", "noopener")}>Open in new tab</ContextMenuItem>
              <ContextMenuItem shortcut="L" onSelect={() => void copyLink()}>Copy link</ContextMenuItem>
              <ContextMenuSeparator />
            </>
          )}
          <ContextMenuItem shortcut="F" onSelect={() => void flag()}>{flagged ? "Unflag" : "Flag"}</ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem shortcut="A" onSelect={() => void archive()}>{archived ? "Restore" : "Archive"}</ContextMenuItem>
          {canDelete && (
            <ContextMenuItem shortcut="Backspace" tone="destructive" onSelect={() => setDeleteOpen(true)}>Delete</ContextMenuItem>
          )}
        </ContextMenuContent>
      )}
    </ContextMenu>
    <ConfirmDeleteModal open={deleteOpen} pending={pending} title={`Delete ${label}?`} description={target.kind === "channel" ? "This deletes the group and its transcript for everyone. This cannot be undone." : "This permanently deletes the conversation and its transcript. This cannot be undone."} onClose={() => setDeleteOpen(false)} onConfirm={() => void remove()} />
  </>;
}
