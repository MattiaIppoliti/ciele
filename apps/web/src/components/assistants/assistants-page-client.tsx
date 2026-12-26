"use client";

import { useEffect, useMemo, useState } from "react";
import type { Assistant } from "@agent-hub/core";
import { RollRow } from "@/components/motion/roll-in-text";
import { Clock, GalleryVerticalEnd, LayoutGrid } from "lucide-react";
import { ArrowDownAZ, ListFilter } from "lucide-react";
import { Button } from "@agent-hub/ui";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { AnimatedIcon } from "@/components/ui/animated-icon";
import { EmptyState } from "@/components/ui/empty-state";
import { AssistantCard } from "./assistant-card";
import { CreateAssistantDialog } from "./create-assistant-dialog";
import { replaceFilterParams } from "@/lib/url-state";
import { formatCount } from "@/lib/format";
import {
  DEFAULT_ASSISTANTS_URL_STATE,
  type AssistantsUrlState,
} from "./assistants-url-state";
import { SearchField } from "@/components/ui/search-field";
import { ViewToggle } from "@/components/ui/view-toggle";

type SortKey = AssistantsUrlState["sort"];
type ViewMode = AssistantsUrlState["view"];

/**
 * Vercel-style Projects view: one wide search box, sort filter, grid/list
 * toggle and the Add New action, over a card grid of assistants.
 */
export function AssistantsPageClient({
  assistants,
  canCreate,
  canDelete,
  initialUrlState = DEFAULT_ASSISTANTS_URL_STATE,
}: {
  assistants: Assistant[];
  canCreate: boolean;
  canDelete: boolean;
  /** Parsed on the server, so the first render is already filtered. */
  initialUrlState?: AssistantsUrlState;
}) {
  const [query, setQuery] = useState(initialUrlState.q);
  const [sort, setSort] = useState<SortKey>(initialUrlState.sort);
  const [view, setView] = useState<ViewMode>(initialUrlState.view);
  // A reload or a copied link keeps the same search, order and layout.
  useEffect(() => {
    replaceFilterParams({ q: query, sort, view }, DEFAULT_ASSISTANTS_URL_STATE);
  }, [query, sort, view]);

  const filtered = useMemo(() => {
    const list = assistants.filter((a) =>
      `${a.title} ${a.nickname} ${a.description}`
        .toLowerCase()
        .includes(query.toLowerCase())
    );
    return [...list].sort((a, b) =>
      sort === "name"
        ? a.title.localeCompare(b.title)
        : b.updatedAt.localeCompare(a.updatedAt)
    );
  }, [assistants, query, sort]);

  return (
    <div className="touch-scroll-clearance h-full overflow-y-auto">
      <div className="px-4 py-5 sm:px-6">
        <h1 className="sr-only">Assistants</h1>
        <div className="flex flex-wrap items-center gap-2">
          <SearchField
            size="md"
            className="min-w-64 flex-1"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            name="q"
            placeholder="Search Assistants…"
            aria-label="Search assistants"
            data-testid="assistants-search"
          />

          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  variant="outline"
                  size="icon"
                  aria-label="Sort assistants"
                />
              }
            >
              <ListFilter className="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              <DropdownMenuItem onClick={() => setSort("updated")}>
                <AnimatedIcon icon={Clock} size={16} /> Recent activity
                {sort === "updated" && (
                  <span className="text-muted-foreground ml-auto text-xs">
                    <span aria-hidden>✓</span>
                    <span className="sr-only">(selected)</span>
                  </span>
                )}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setSort("name")}>
                <ArrowDownAZ className="size-4" /> Name
                {sort === "name" && (
                  <span className="text-muted-foreground ml-auto text-xs">
                    <span aria-hidden>✓</span>
                    <span className="sr-only">(selected)</span>
                  </span>
                )}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <ViewToggle
            value={view}
            onChange={setView}
            options={[
              { value: "grid", icon: LayoutGrid, label: "Grid view" },
              { value: "list", icon: GalleryVerticalEnd, label: "List view" },
            ]}
          />

          {canCreate && <CreateAssistantDialog triggerLabel="New assistant" />}
        </div>

        {/* What a sighted reader sees change as they type. */}
        <p className="sr-only" aria-live="polite">
          {query
            ? `${formatCount(filtered.length)} of ${formatCount(assistants.length)} assistants`
            : ""}
        </p>

        {view === "grid" ? (
          <div className="mt-6 grid grid-cols-1 gap-3 md:grid-cols-3">
            {filtered.map((assistant, index) => (
              <RollRow key={assistant.id} index={index}>
              <div
                // Bento rhythm: every 6th card spans two columns → rows of
                // [2+1] then [1+1+1].
                className={index % 6 === 0 ? "md:col-span-2" : "col-span-1"}
              >
                <AssistantCard
                  assistant={assistant}
                  canEdit={canCreate}
                  canDelete={canDelete}
                  view="grid"
                  hasPersistentHover={index === 0}
                />
              </div>
              </RollRow>
            ))}
          </div>
        ) : (
          <div className="bg-card mt-6 divide-y rounded-xl border shadow-xs">
            {filtered.map((assistant, index) => (
              <RollRow key={assistant.id} index={index}>
              <AssistantCard
                assistant={assistant}
                canEdit={canCreate}
                canDelete={canDelete}
                view="list"
                hasPersistentHover={index === 0}
              />
              </RollRow>
            ))}
          </div>
        )}

        {filtered.length === 0 && (
          <EmptyState
            title={assistants.length === 0 ? "No assistants yet" : "No matching assistants"}

            action={assistants.length > 0 ? <Button variant="outline" onClick={() => setQuery("")}>Clear search</Button> : canCreate ? <CreateAssistantDialog triggerLabel="Create assistant" /> : undefined}
          />
        )}
      </div>
    </div>
  );
}
