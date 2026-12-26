"use client";

import { useMemo, type ComponentProps } from "react";
import { Button } from "@agent-hub/ui";
import { useI18n } from "fumadocs-ui/contexts/i18n";
import type { DefaultSearchDialogProps } from "fumadocs-ui/components/dialog/search-default";
import {
  SearchDialog,
  SearchDialogContent,
  SearchDialogFooter,
  SearchDialogHeader,
  SearchDialogIcon,
  SearchDialogInput,
  SearchDialogList,
  SearchDialogOverlay,
} from "fumadocs-ui/components/dialog/search";
import { useFetchSearch } from "fumadocs-core/search/client";

/** Preserve the docs search engine and keyboard navigation inside Ciele's tray. */
export function DocsSearchDialog({
  open,
  onOpenChange,
  links = [],
  api,
  delayMs,
  footer,
}: DefaultSearchDialogProps) {
  const { locale } = useI18n();
  // Spread whole into the dialog: it also carries the failed state, which the
  // list shows as "Search failed" instead of an empty result.
  const search = useFetchSearch({ api, locale, delayMs });
  const defaults = useMemo<ComponentProps<typeof SearchDialogList>["defaultItems"]>(
    () =>
      links.length
        ? links.map(([content, url]) => ({
            type: "page",
            id: content,
            content,
            url,
          }))
        : null,
    [links],
  );

  return (
    <SearchDialog
      {...search}
      open={open}
      onOpenChange={onOpenChange}
    >
      <SearchDialogOverlay className="ui-modal-overlay ui-modal-instant" />
      <SearchDialogContent
        className="ui-modal ui-modal-search"
        data-modal-motion="instant"
      >
        <SearchDialogHeader className="ui-modal-header">
          <SearchDialogIcon />
          <SearchDialogInput />
          <Button
            variant="secondary"
            size="sm"
            aria-label="Close search"
            onClick={() => onOpenChange(false)}
          >
            Esc
          </Button>
        </SearchDialogHeader>
        <div className="ui-modal-body" data-modal-padding="none">
          <SearchDialogList defaultItems={defaults} />
        </div>
        {footer && (
          <SearchDialogFooter className="ui-modal-footer">
            {footer}
          </SearchDialogFooter>
        )}
      </SearchDialogContent>
    </SearchDialog>
  );
}
