"use client";

import { useId, useReducer, useState, useTransition } from "react";
import { GripVertical, LifeBuoy } from "lucide-react";
import { NavIcon } from "@/components/ui/nav-icon";
import type { SidebarPreferences } from "@agent-hub/core";
import { Button, Hint, Input, Label } from "@agent-hub/ui";
import { updateProfileAction } from "@/app/actions";
import { SettingsSaveBar } from "@/components/settings/form-actions";
import { useSettingsDirty } from "@/components/settings/settings-dirty";
import { SettingsCard, SettingsRow, SettingsSection, SettingsSections } from "@/components/settings/settings-rows";
import { SidebarPreview } from "@/components/settings/sidebar-preview";
import { navItem } from "@/components/shell/nav";
import {
  DEFAULT_SIDEBAR,
  GROUP_NAME_LIMIT,
  parseSidebarPreferences,
  resolveSidebar,
  sameSidebar,
  sidebarReducer,
  tidySidebar,
  type SidebarAction,
  type SidebarGroup,
} from "@/components/shell/sidebar-preferences";
import { SortableHandle, SortableItem, SortableList } from "@/components/ui/sortable-list";
import { Switch } from "@/components/ui/switch";
import type { Access } from "@/lib/rbac";
import { toast } from "@/lib/toast";

/** One group: its name, then its pages to order and hide. */
function GroupCard({ group, name, dispatch }: {
  group: SidebarGroup;
  /** The name as typed; empty means the default. */
  name: string;
  dispatch: (action: SidebarAction) => void;
}) {
  const fieldId = useId();
  const [moved, setMoved] = useState("");
  const order = group.items.map((item) => item.id);

  function move(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= order.length) return;
    const next: string[] = [...order];
    next.splice(target, 0, ...next.splice(index, 1));
    dispatch({ type: "reorder", group: group.id, order: next });
    setMoved(`${group.items[index]!.label} moved to position ${target + 1} of ${order.length}`);
  }

  if (order.length === 0) return null;
  return (
    <SettingsCard>
      <p className="sr-only" aria-live="polite">{moved}</p>
      <p id={`${fieldId}-hint`} className="sr-only">Use the up and down arrow keys to move.</p>
      <div className="flex flex-col gap-2 px-5 py-4 @md/settings:flex-row @md/settings:items-center @md/settings:justify-between">
        <Label htmlFor={fieldId}>Group name</Label>
        <Input
          id={fieldId}
          value={name}
          maxLength={GROUP_NAME_LIMIT}
          placeholder={group.defaultLabel}
          autoComplete="off"
          data-text-completion="off"
          onChange={(event) => dispatch({ type: "rename", group: group.id, label: event.target.value })}
          className="@md/settings:w-60"
        />
      </div>
      <SortableList
        values={order}
        onReorder={(next) => dispatch({ type: "reorder", group: group.id, order: next })}
        className="divide-alpha-medium divide-y"
      >
        {group.items.map((item, index) => {
          const Icon = item.id === "support" ? LifeBuoy : navItem(item.id).icon;
          return (
            <SortableItem key={item.id} value={item.id} className="bg-card last:rounded-b-xl">
              <div data-pxi="" className="flex min-h-12 items-center gap-2 py-2 pr-5 pl-3">
                <Hint label="Drag to move">
                  <SortableHandle
                    aria-label={`Move ${item.label}`}
                    aria-describedby={`${fieldId}-hint`}
                    onKeyDown={(event) => {
                      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
                      event.preventDefault();
                      move(index, event.key === "ArrowUp" ? -1 : 1);
                    }}
                    className="press-control text-muted-foreground/60 hover:text-foreground focus-visible:ring-ring flex h-8 w-7 shrink-0 touch-none items-center justify-center rounded-md transition-colors outline-none select-none focus-visible:ring-2 md:cursor-grab"
                  >
                    <GripVertical className="size-4" />
                  </SortableHandle>
                </Hint>
                <NavIcon icon={Icon} className="text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <Label htmlFor={`${fieldId}-${item.id}`} className="leading-5">{item.label}</Label>
                  {item.id === "projects" && item.hidden && (
                    <p className="text-muted-foreground text-xs">Your starred projects are hidden with it.</p>
                  )}
                </div>
                {item.locked ? (
                  <span className="text-muted-foreground text-xs">Always shown</span>
                ) : (
                  <Switch
                    id={`${fieldId}-${item.id}`}
                    checked={!item.hidden}
                    onCheckedChange={(shown) => dispatch({ type: "toggle", id: item.id, shown })}
                  />
                )}
              </div>
            </SortableItem>
          );
        })}
      </SortableList>
    </SettingsCard>
  );
}

export function SidebarSettingsClient({ saved: initial, access }: {
  saved: SidebarPreferences | null;
  access: Access;
}) {
  const [saved, setSaved] = useState(() => parseSidebarPreferences(initial));
  const [draft, dispatch] = useReducer(sidebarReducer, saved);
  const [justSaved, setJustSaved] = useState(false);
  const [saving, startTransition] = useTransition();
  const dirty = !sameSidebar(draft, saved);
  useSettingsDirty(dirty);

  function save() {
    startTransition(async () => {
      try {
        const profile = await updateProfileAction({ sidebarPreferences: tidySidebar(draft) });
        const next = parseSidebarPreferences(profile.sidebarPreferences);
        setSaved(next);
        dispatch({ type: "set", prefs: next });
        setJustSaved(true);
        toast.success("Sidebar saved");
      } catch {
        toast.error("Could not save the sidebar");
      }
    });
  }

  return (
    <div className="space-y-6">
      <div className="grid gap-10 @3xl/settings:grid-cols-[minmax(0,1fr)_16rem]">
        <SettingsSections>
          <SettingsSection
            title="Groups"
            description="Rename a group, move its pages and hide the ones you do not use. Your role decides which pages are listed."
          >
            <div id="sidebar.groups" data-setting-row className="scroll-my-24 space-y-4">
              {resolveSidebar(draft, access).map((group) => (
                <GroupCard key={group.id} group={group} name={draft.groups[group.id]?.label ?? ""} dispatch={dispatch} />
              ))}
            </div>
          </SettingsSection>
          <SettingsSection title="Display" rows>
            <SettingsRow setting="sidebar.counts" htmlFor="sidebar-counts">
              <Switch id="sidebar-counts" checked={draft.showCounts !== false} onCheckedChange={(on) => dispatch({ type: "counts", on })} />
            </SettingsRow>
            <SettingsRow setting="sidebar.hints" htmlFor="sidebar-hints">
              <Switch id="sidebar-hints" checked={draft.shortcutHints === true} onCheckedChange={(on) => dispatch({ type: "hints", on })} />
            </SettingsRow>
          </SettingsSection>
          <Button
            variant="outline"
            size="sm"
            disabled={saving || sameSidebar(draft, DEFAULT_SIDEBAR)}
            onClick={() => dispatch({ type: "set", prefs: DEFAULT_SIDEBAR })}
          >
            Reset to default
          </Button>
        </SettingsSections>
        <div className="mt-8 hidden @3xl/settings:block">
          <div className="sticky top-6">
            <SidebarPreview prefs={draft} access={access} />
          </div>
        </div>
      </div>
      <SettingsSaveBar
        dirty={dirty}
        saving={saving}
        saved={justSaved && !dirty}
        onSave={save}
        onDiscard={() => dispatch({ type: "set", prefs: saved })}
        testId="sidebar"
      />
    </div>
  );
}
