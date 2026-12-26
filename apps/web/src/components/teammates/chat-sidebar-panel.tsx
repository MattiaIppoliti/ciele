"use client";

import { ThreadRow } from "@/components/thread-row";
import { ThreadListControls, useThreadListView, useThreadPreferences } from "@/components/thread-preferences";
import { EmptyState } from "@/components/ui/empty-state";

import { useMemo, useTransition, type ReactNode } from "react";
import { IntentLink } from "@/components/ui/intent-link";
import { usePathname, useSearchParams } from "next/navigation";
import type { Teammate } from "@agent-hub/core";
import { actionErrorMessage } from "@/lib/action-error";
import type { SidebarConversation } from "@/lib/chat-session";
import { Eye, MessageSquareText, Plus } from "lucide-react";
import { Button as CieleButton, Hint } from "@agent-hub/ui";
import { useRouter } from "next/navigation";
import {
  deleteTeammateAction,
  hideTeammateAction,
  unhideTeammateAction,
} from "@/app/(admin)/teammates/actions";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/motion/context-menu";
import { useConfirmDelete } from "@/components/ui/confirm-delete-modal";
import { DAY_GROUP_PREFIX, groupByDay } from "@/lib/history-groups";
import { AISidebar, type SidebarResource } from "@/components/agents/ai-sidebar";
import { RollInText } from "@/components/motion/roll-in-text";
import { RollingNumber } from "@/components/motion/rolling-number";
import { GroupAvatarCluster } from "@/components/teammates/group-avatar-cluster";
import { useGuardedLinkClick, useGuardedNavigate } from "@/components/teammates/leave-guard";
import { TeammateAvatar } from "@/components/teammates/teammate-avatar";
import { threadEntryLabel } from "@/lib/teammates/thread-label";
import { toast } from "@/lib/toast";
import { toastTrashed } from "@/lib/trash";
import { useDates } from "@/components/date-format-provider";

/** "en" so the faces sort the same on the server and in any browser. */
const byName = new Intl.Collator("en", { sensitivity: "base" });

export type { SidebarConversation };

/** The group rows the panel draws; the rail's `ChannelRow` satisfies it. */
interface PanelChannel {
  canDelete: boolean;
  id: string;
  name: string;
  memberCount: number;
  teammateCount: number;
  faces: { id: string; seed: string }[];
  unread: { count: number; mentionsYou: boolean };
}

/** Hide or restore a Teammate on this Member's own roster (#767, story 10). */
function useRosterHiding() {
  const [isPending, startTransition] = useTransition();
  function setHidden(teammate: Teammate, hide: boolean) {
    startTransition(async () => {
      try {
        await (hide ? hideTeammateAction(teammate.id) : unhideTeammateAction(teammate.id));
        // Said plainly, because "hidden" next to a delete button invites the
        // reading that something was destroyed.
        toast.success(
          hide
            ? `${teammate.name} is off your roster. It still answers everybody else.`
            : `${teammate.name} is back on your roster.`
        );
      } catch (error) {
        toast.error(actionErrorMessage(error, "Could not update your roster"));
      }
    });
  }
  return { setHidden, isPending };
}

function SectionLabel({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="text-muted-foreground flex min-h-7 items-center gap-1 px-1 text-xs font-medium">
      <span className="flex-1 truncate">{children}</span>
      {action}
    </div>
  );
}

/**
 * One Teammate's face in the sidebar, and its right-click menu: the same
 * `ContextMenu` the Assistant cards open, carrying what the old rail's hover
 * buttons did plus Copy ID and Delete.
 *
 * No ring marks the open one, only its name: a ring around a generated face
 * read as a second, heavier avatar.
 */
function TeammateFace({
  teammate,
  active,
  collapsed,
  canEdit,
  onHide,
  href = `/teammates/${teammate.id}`,
}: {
  teammate: Teammate;
  active: boolean;
  collapsed: boolean;
  canEdit: boolean;
  /** Absent for Ciele AI, which cannot be hidden or deleted. */
  onHide?: () => void;
  /** Where the face opens; Ciele AI lives at `/teammates` itself. */
  href?: string;
}) {
  const router = useRouter();
  const guardedClick = useGuardedLinkClick();
  const navigate = useGuardedNavigate();
  const { confirmDelete, confirmDeleteModal } = useConfirmDelete();

  async function copyId() {
    try {
      await navigator.clipboard.writeText(teammate.id);
      toast.success("Teammate ID copied");
    } catch {
      toast.error("Could not copy the teammate ID");
    }
  }

  function askDelete() {
    confirmDelete({
      title: `Delete ${teammate.name}?`,
      description:
        "Past conversations stay readable, but nobody can chat with it. You can restore it from Trash for 30 days.",
      confirmLabel: "Delete teammate",
      onConfirm: async () => {
        try {
          toastTrashed("Teammate", [await deleteTeammateAction(teammate.id)]);
          if (active) router.push("/teammates");
        } catch (error) {
          toast.error(actionErrorMessage(error, "Could not delete"));
        }
      },
    });
  }

  return (
    <div className="flex justify-center">
      {confirmDeleteModal}
      <ContextMenu>
        <ContextMenuTrigger>
          <div>
            <Hint
              label={teammate.title ? `${teammate.name}, ${teammate.title}` : teammate.name}
              side={collapsed ? "right" : "bottom"}
            >
              <IntentLink
                href={href}
                aria-label={teammate.name}
                aria-current={active ? "page" : undefined}
                onClick={(event) => guardedClick(event, href)}
                className="press-control flex w-16 flex-col items-center gap-1.5 rounded-lg py-1"
              >
                <TeammateAvatar
                  teammate={teammate}
                  className={collapsed ? "size-8" : "size-11"}
                />
                {!collapsed && (
                  <span
                    className={`w-full truncate text-center text-2xs transition-colors ${
                      active ? "text-foreground font-semibold" : "text-muted-foreground"
                    }`}
                  >
                    <RollInText text={teammate.name} />
                  </span>
                )}
              </IntentLink>
            </Hint>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent ariaLabel={`Actions for ${teammate.name}`} className="w-56">
          {canEdit && (
            <ContextMenuItem
              shortcut="C"
              onSelect={() => navigate(`/teammates/${teammate.id}/settings`)}
            >
              Configure
            </ContextMenuItem>
          )}
          <ContextMenuItem shortcut="I" onSelect={() => void copyId()}>
            Copy ID
          </ContextMenuItem>
          {onHide && (
            <ContextMenuItem shortcut="H" onSelect={onHide}>
              Hide from my roster
            </ContextMenuItem>
          )}
          {canEdit && onHide && (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem shortcut="Backspace" tone="destructive" onSelect={askDelete}>
                Delete
              </ContextMenuItem>
            </>
          )}
        </ContextMenuContent>
      </ContextMenu>
    </div>
  );
}

/**
 * The Chat surface's half of the sidebar (Notion's AI sidebar): the Teammates
 * as faces, the groups, then this Member's conversations newest first.
 *
 * The faces are the way in, a click opens that Teammate's chat in the page;
 * the history below is every thread with every Teammate on the roster, drawn
 * with the same list the chat's own history panel uses. On the icon rail only
 * the faces fit, so the history waits for the sidebar to be widened.
 */
export function ChatSidebarPanel({
  cieleAi,
  teammates,
  hidden,
  channels,
  conversations,
  canEdit,
  collapsed,
  onNewTeammate,
  onNewGroup,
}: {
  /** Pinned first: the Organization's default AI layer. */
  cieleAi: Teammate;
  teammates: Teammate[];
  hidden: Teammate[];
  channels: PanelChannel[];
  conversations: SidebarConversation[];
  canEdit: boolean;
  collapsed: boolean;
  onNewTeammate: () => void;
  onNewGroup: () => void;
}) {
  const dates = useDates();
  const pathname = usePathname();
  const openConversationId = useSearchParams().get("c");
  const guardedClick = useGuardedLinkClick();
  const navigate = useGuardedNavigate();
  const { setHidden, isPending } = useRosterHiding();
  const preferences = useThreadPreferences();
  const [view, setView] = useThreadListView();
  const visibleConversations = conversations.filter(row => preferences.visible({ kind: "conversation", id: row.id }, view));
  const visibleChannels = channels.filter(row => preferences.visible({ kind: "channel", id: row.id }, view));

  const teammateById = useMemo(
    () => new Map([cieleAi, ...teammates].map((teammate) => [teammate.id, teammate])),
    [cieleAi, teammates]
  );
  const conversationById = useMemo(
    () => new Map(conversations.map((conversation) => [conversation.id, conversation])),
    [conversations]
  );

  const dayGroups = useMemo(() => groupByDay(visibleConversations, dates), [visibleConversations, dates]);

  const activeTeammateId = pathname.match(/^\/teammates\/([^/]+)/)?.[1];

  // By name, not recency: there is no per-Teammate last-message time to sort
  // on without a query per face, and the history below already is recency.
  const cieleAiFace = (
    <TeammateFace
      key={cieleAi.id}
      teammate={cieleAi}
      href="/teammates"
      active={pathname === "/teammates" || activeTeammateId === cieleAi.id}
      collapsed={collapsed}
      canEdit={canEdit}
    />
  );
  const teammateFaces = [...teammates].sort((a, b) => byName.compare(a.name, b.name)).map((teammate) => (
    <TeammateFace
      key={teammate.id}
      teammate={teammate}
      active={activeTeammateId === teammate.id}
      collapsed={collapsed}
      canEdit={canEdit}
      onHide={() => setHidden(teammate, true)}
    />
  ));
  const faces = [cieleAiFace, ...teammateFaces];

  const newTeammate = canEdit ? (
    <div className="flex justify-center">
      <Hint label="New teammate" side={collapsed ? "right" : "bottom"}>
        <span className="flex w-16 flex-col items-center gap-1.5 py-1">
          <CieleButton variant="ghost" size={collapsed ? "icon-sm" : "icon"}
            aria-label="New teammate" onClick={onNewTeammate}>
            <Plus className="size-4" />
          </CieleButton>
          {!collapsed && (
            <span className="text-muted-foreground w-full truncate text-center text-2xs">
              New
            </span>
          )}
        </span>
      </Hint>
    </div>
  ) : null;

  function conversationHref(id: string) {
    const conversation = conversationById.get(id);
    if (!conversation) return undefined;
    return conversation.teammateId === cieleAi.id
      ? `/teammates?c=${conversation.id}`
      : `/teammates/${conversation.teammateId}?c=${conversation.id}`;
  }

  const groupRows = visibleChannels.map((channel) => {
    const href = `/teammates/channels/${channel.id}`;
    const active = pathname === href;
    const unread = channel.unread.mentionsYou ? (
      <span className="bg-primary text-primary-foreground ml-auto shrink-0 rounded-full px-1.5 text-2xs font-semibold">
        @
      </span>
    ) : channel.unread.count > 0 ? (
      <span className="bg-muted text-muted-foreground ml-auto shrink-0 rounded-full px-1.5 text-2xs font-medium">
        <RollingNumber value={channel.unread.count} />
        <span className="sr-only"> unread</span>
      </span>
    ) : null;
    const row = (
      <IntentLink
        key={channel.id}
        href={href}
        aria-current={active ? "page" : undefined}
        aria-label={collapsed ? channel.name : undefined}
        onClick={(event) => guardedClick(event, href)}
        className={`press relative flex h-10 items-center rounded-lg text-sm transition-colors ${
          collapsed ? "w-9 justify-center self-center" : "w-full gap-2 px-1.5"
        } ${active ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"}`}
      >
        <GroupAvatarCluster
          faces={channel.faces}
          participantCount={channel.teammateCount + channel.memberCount}
          size="sm"
        />
        {!collapsed && (
          <>
            <span className="min-w-0 flex-1 truncate leading-none">
              <RollInText text={channel.name} />
            </span>
            {unread}
          </>
        )}
      </IntentLink>
    );
    return collapsed ? (
      <Hint key={channel.id} label={channel.name} side="right">
        {row}
      </Hint>
    ) : (
      <ThreadRow key={channel.id} target={{ kind: "channel", id: channel.id }} label={channel.name} href={href} height="var(--row-group-chat)" canDelete={channel.canDelete}>{row}</ThreadRow>
    );
  });

  if (collapsed) {
    return (
      <div className="flex flex-col items-center gap-1 pt-1">
        {faces}
        {newTeammate}
        {channels.length > 0 && <div className="bg-border my-2 h-px w-6" />}
        {groupRows}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3 pt-1">
      <section aria-label="AI Teammates">
        <SectionLabel>AI Teammates</SectionLabel>
        <div className="grid grid-cols-4 gap-y-2 pt-1">
          {faces}
          {newTeammate}
        </div>
      </section>

      <ThreadListControls value={view} onChange={setView} />
      <section aria-label="Groups">
        <SectionLabel
          action={
            <Hint label="New group">
              <CieleButton variant="ghost" size="icon-sm"
                type="button"
                aria-label="New group"
                onClick={onNewGroup}
                className="press-control hover:bg-muted hover:text-foreground flex size-6 items-center justify-center rounded-md transition-colors"
              >
                <Plus className="size-3.5" />
              </CieleButton>
            </Hint>
          }
        >
          Groups
        </SectionLabel>
        {visibleChannels.length === 0 ? (
          <EmptyState size="sm" title="No groups yet"  action={<CieleButton variant="secondary" size="sm" type="button" className="press-text text-sm underline underline-offset-4" onClick={onNewGroup}>New group</CieleButton>} />
        ) : (
          <div className="flex flex-col gap-0.5">{groupRows}</div>
        )}
      </section>

      <section aria-label="Conversations">
        <SectionLabel>Conversations</SectionLabel>
        {visibleConversations.length === 0 ? (
          <EmptyState size="sm" title="No conversations yet"  />
        ) : (
          <AISidebar
            // Remounted when a new day appears, so its folder opens like the
            // others instead of arriving collapsed.
            key={dayGroups.map((group) => group.id).join("|")}
            items={dayGroups.map(
              (group): SidebarResource => ({
                id: group.id,
                label: group.label,
                kind: "folder",
                children: group.entries.map((conversation) => ({
                  id: conversation.id,
                  label: threadEntryLabel(conversation),
                  kind: "file",
                })),
              })
            )}
            defaultExpandedIds={dayGroups.map((group) => group.id)}
            activeId={openConversationId}
            onActiveChange={(id) => {
              // Day folders toggle; only conversation rows navigate.
              if (id.startsWith(DAY_GROUP_PREFIX)) return;
              const href = conversationHref(id);
              if (href) navigate(href);
            }}
            renderIcon={(item) => {
              if (item.kind !== "file") return undefined;
              // A thread with a Teammate shows its face; one with nobody in
              // particular gets the plain chat glyph the widget uses.
              const owner = teammateById.get(conversationById.get(item.id)?.teammateId ?? "");
              return owner ? (
                <TeammateAvatar teammate={owner} className="size-4" />
              ) : (
                <MessageSquareText className="size-4" />
              );
            }}
            wrapRow={(item, row) => item.kind === "file" ? (
              <ThreadRow target={{ kind: "conversation", id: item.id }} label={item.label} href={conversationHref(item.id)} height="var(--row-chat)">{row}</ThreadRow>
            ) : row}
            ariaLabel="Your conversations with teammates"
          />
        )}
      </section>

      {/* Hidden is reversible and has to look it, so the list stays in reach. */}
      {hidden.length > 0 && (
        <details className="px-1">
          <summary className="text-muted-foreground cursor-pointer text-xs hover:underline">
            Hidden from your roster (<RollingNumber value={hidden.length} />)
          </summary>
          <ul className="mt-2 space-y-1.5">
            {hidden.map((teammate) => (
              <li key={teammate.id} className="flex items-center gap-2">
                <TeammateAvatar teammate={teammate} className="size-6" />
                <span className="min-w-0 flex-1 truncate text-xs font-medium">
                  <RollInText text={teammate.name} />
                </span>
                <CieleButton variant="ghost" size="icon-sm"
                  type="button"
                  disabled={isPending}
                  title="Show again"
                  aria-label={`Show ${teammate.name} again`}
                  onClick={() => setHidden(teammate, false)}
                  className="press-control text-muted-foreground hover:bg-muted hover:text-foreground flex size-6 items-center justify-center rounded-md"
                >
                  <Eye className="size-3.5" />
                </CieleButton>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
