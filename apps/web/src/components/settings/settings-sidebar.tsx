"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { ArrowLeft, LogOut, Search } from "lucide-react";
import { signOutAction } from "@/app/actions";
import { searchSettings } from "@/components/settings/settings-index";
import { settingsGroups, settingsTabFromPath } from "@/components/settings/settings-nav";
import { SETTINGS_SEARCH_EVENT } from "@/components/shell/shell-hotkeys";
import { forgetReturnPath, readReturnPath } from "@/components/shell/return-path";
import { firstPageFor } from "@/components/shell/nav";
import { ROW_IDLE } from "@/components/shell/sidebar-row";
import { NavIcon } from "@/components/ui/nav-icon";
import { HoverHighlight } from "@/components/ui/hover-highlight";
import { IntentLink } from "@/components/ui/intent-link";
import { guardNavigation } from "@/components/ui/use-unsaved-changes";
import type { Access } from "@/lib/rbac";

const ROW = "press relative flex min-h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-sm font-medium transition-colors";
const ROW_ACTIVE = "bg-muted text-foreground";

/** Leaves Settings for the page it was opened from, or the first one the Role has. */
export function useBackToApp(access: Access): () => void {
  const router = useRouter();
  return () => {
    const target = readReturnPath() ?? firstPageFor(access);
    guardNavigation(target, () => router.push(target));
  };
}

/**
 * The Settings list: the way back, Quick search, the groups this Member may
 * open and Log out. On a desktop it takes the app sidebar's place; on a phone
 * the same list fills the menu (`settings-phone-menu.tsx`), which passes
 * `onNavigate` to close itself.
 */
export function SettingsNavList({
  access,
  demo,
  onNavigate,
}: {
  access: Access;
  demo: boolean;
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const backToApp = useBackToApp(access);
  const active = settingsTabFromPath(pathname);
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const searching = query.trim() !== "";
  const results = searching ? searchSettings(query, access) : [];
  const current = Math.min(cursor, results.length - 1);

  useEffect(() => {
    const focus = (event: Event) => {
      // Hidden copies (the sidebar on a phone) leave the event to the one on screen.
      if (!input.current?.offsetParent) return;
      event.preventDefault();
      input.current.focus();
      input.current.select();
    };
    window.addEventListener(SETTINGS_SEARCH_EVENT, focus);
    return () => window.removeEventListener(SETTINGS_SEARCH_EVENT, focus);
  }, []);

  const opened = () => {
    setQuery("");
    setCursor(0);
    onNavigate?.();
  };

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      // The first press clears, the next leaves the box (or closes the menu).
      if (!searching) return input.current?.blur();
      event.preventDefault();
      event.stopPropagation();
      setQuery("");
      return;
    }
    if (results.length === 0) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setCursor((current + step + results.length) % results.length);
    } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      const { href } = results[current]!;
      guardNavigation(href, () => {
        router.push(href);
        opened();
      });
    }
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-col">
      <div className="shrink-0 px-3 pt-3">
        <button type="button" onClick={backToApp} className={`${ROW} ${ROW_IDLE} hover:bg-muted`}>
          <NavIcon icon={ArrowLeft} />
          Back to app
        </button>
        <p className="text-foreground px-2.5 pt-4 pb-3 text-sm font-semibold">All settings</p>
        <div className="border-alpha-medium bg-alpha-lighter has-[:focus-visible]:ring-ring/50 flex h-8 items-center gap-2 rounded-lg border px-2.5 has-[:focus-visible]:ring-3">
          <NavIcon icon={Search} className="text-muted-foreground" />
          <input
            ref={input}
            type="search"
            role="combobox"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setCursor(0);
            }}
            onKeyDown={onKeyDown}
            placeholder="Quick search"
            aria-label="Search settings"
            aria-keyshortcuts="/"
            aria-autocomplete="list"
            aria-expanded={searching}
            aria-controls="settings-results"
            aria-activedescendant={searching && results.length > 0 ? `settings-result-${current}` : undefined}
            autoComplete="off"
            spellCheck={false}
            data-text-completion="off"
            className="placeholder:text-muted-foreground min-w-0 flex-1 bg-transparent text-sm outline-none [&::-webkit-search-cancel-button]:hidden"
          />
          <kbd aria-hidden className="border-alpha-medium text-muted-foreground rounded-sm border px-1.5 font-sans text-2xs">/</kbd>
        </div>
      </div>

      <div data-foley-scroll="" className="no-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3">
        {searching ? (
          <div id="settings-results" role="listbox" aria-label="Settings found">
            {results.map((result, index) => (
              <IntentLink
                key={result.key}
                id={`settings-result-${index}`}
                role="option"
                aria-selected={index === current}
                tabIndex={-1}
                prefetch={false}
                href={result.href}
                onClick={opened}
                onPointerMove={() => setCursor(index)}
                className={`${ROW} py-1.5 ${index === current ? ROW_ACTIVE : ROW_IDLE}`}
              >
                <span className="min-w-0">
                  <span className="block truncate">{result.label}</span>
                  {result.tab && <span className="text-muted-foreground block truncate text-xs font-normal">{result.tab}</span>}
                </span>
              </IntentLink>
            ))}
            {results.length === 0 && (
              <p role="status" className="text-muted-foreground px-2.5 py-2 text-sm break-words">
                No settings match &quot;{query.trim()}&quot;.
              </p>
            )}
          </div>
        ) : (
          <nav aria-label="Settings">
            <HoverHighlight>
              {settingsGroups(access).map((group) => (
                <div key={group.id} role="group" aria-labelledby={`settings-group-${group.id}`} className="pb-4">
                  <p id={`settings-group-${group.id}`} className="text-muted-foreground px-2.5 pb-1.5 text-xs font-medium">
                    {group.label}
                  </p>
                  <div className="flex flex-col gap-0.5">
                    {group.tabs.map((tab) => (
                      <IntentLink
                        key={tab.slug}
                        prefetch={false}
                        href={tab.href}
                        onClick={onNavigate}
                        aria-current={active === tab.slug ? "page" : undefined}
                        data-highlight-row
                        className={`${ROW} ${active === tab.slug ? ROW_ACTIVE : ROW_IDLE}`}
                      >
                        <NavIcon icon={tab.icon} size={16} />
                        <span className="min-w-0 truncate">{tab.label}</span>
                      </IntentLink>
                    ))}
                  </div>
                </div>
              ))}
            </HoverHighlight>
          </nav>
        )}
      </div>

      <div className="border-alpha-medium shrink-0 border-t px-3 py-2">
        <button
          type="button"
          disabled={demo}
          title={demo ? "No active session in demo mode" : undefined}
          onClick={() =>
            guardNavigation("/login", () => {
              forgetReturnPath();
              void signOutAction();
            })
          }
          className={`${ROW} ${ROW_IDLE} enabled:hover:bg-muted disabled:opacity-50`}
        >
          <NavIcon icon={LogOut} />
          Log out
        </button>
      </div>
    </div>
  );
}
