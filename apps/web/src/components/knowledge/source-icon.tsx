import type { Source, SourceStatus } from "@agent-hub/core";
import type { Icon } from "@pixilui/icons/types/react";
import { IconBrowse } from "@pixilui/icons/react/browse";
import { IconConnector } from "@pixilui/icons/react/connector";
import { IconFile } from "@pixilui/icons/react/file";
import { IconQuestion } from "@pixilui/icons/react/question";
import { cn } from "@/lib/utils";
import { StateIcon, type IconState } from "@/components/ui/state-icon";

const KIND_ICON: Record<Source["kind"], Icon> = {
  website: IconBrowse,
  url: IconBrowse,
  file: IconFile,
  text: IconFile,
  faq: IconQuestion,
  application: IconConnector,
};

const STATE: Record<SourceStatus, IconState> = {
  processing: "working",
  ready: "done",
  error: "failed",
};

/** A Source's icon, following its ingestion. It shows a check when ingestion finishes. */
export function SourceIcon({
  kind,
  status,
  className,
}: {
  kind: Source["kind"];
  status: SourceStatus;
  className?: string;
}) {
  return (
    <StateIcon icon={KIND_ICON[kind]} state={STATE[status]} settles className={cn("text-muted-foreground", className)} />
  );
}
