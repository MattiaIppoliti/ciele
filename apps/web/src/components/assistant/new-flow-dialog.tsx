"use client";

import { useEffect, useState } from "react";
import type { Flow, FlowAction, FlowTrigger } from "@agent-hub/core";
import {
  Badge,
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogSection,
  DialogTitle,
} from "@agent-hub/ui";
import { listFlowsToCopyAction } from "@/app/(admin)/assistants/[id]/flows/flows-agent-actions";
import { ActionChips } from "@/components/assistant/flow-action-chips";
import { RollInText } from "@/components/motion/roll-in-text";
import { EmptyState } from "@/components/ui/empty-state";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { TemplateGrid, TemplateTile } from "@/components/ui/template-tile";
import { FLOW_TRIGGER_LABELS } from "@/lib/flow-actions";
import { FLOW_TEMPLATES } from "@/lib/flow-templates";

/** What a Flow does, on its tile. */
function FlowMeta({ trigger, actions }: { trigger?: FlowTrigger; actions?: readonly FlowAction[] }) {
  return (
    <>
      {trigger && (
        <Badge variant="outline" className="text-muted-foreground mt-2 rounded-full">
          {FLOW_TRIGGER_LABELS[trigger]}
        </Badge>
      )}
      {actions && <ActionChips actions={actions} />}
    </>
  );
}

type CopyResult = {
  /** The request this answers: an answer to an earlier one is not shown. */
  request: string;
  flows: Pick<Flow, "id" | "name" | "trigger" | "actions">[] | null;
};

function CopySection({
  newFlowHref,
  assistantId,
  assistants,
}: {
  newFlowHref: string;
  assistantId: string;
  assistants: { id: string; title: string }[];
}) {
  const [sourceId, setSourceId] = useState(assistantId);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<CopyResult | null>(null);
  const request = `${sourceId}:${attempt}`;

  useEffect(() => {
    let cancelled = false;
    listFlowsToCopyAction(sourceId)
      .then((flows) => {
        if (!cancelled) setResult({ request, flows });
      })
      .catch(() => {
        if (!cancelled) setResult({ request, flows: null });
      });
    return () => {
      cancelled = true;
    };
  }, [sourceId, request]);

  const current = result?.request === request ? result : null;

  return (
    <DialogSection>
      <h3 className="text-sm font-medium">Copy one of your flows</h3>
      <Select value={sourceId} onValueChange={(value) => value && setSourceId(String(value))}>
        <SelectTrigger aria-label="Assistant to copy from">
          <RollInText
            text={assistants.find((assistant) => assistant.id === sourceId)?.title ?? "Select an assistant"}
          />
        </SelectTrigger>
        <SelectContent>
          {assistants.map((assistant) => (
            <SelectItem key={assistant.id} value={assistant.id}>
              {assistant.title}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {!current ? (
        <p role="status" className="text-muted-foreground py-4 text-sm">
          Loading flows…
        </p>
      ) : !current.flows ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 py-2">
          <p className="text-muted-foreground text-sm">Could not load the flows.</p>
          <Button type="button" variant="outline" size="sm" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </Button>
        </div>
      ) : current.flows.length === 0 ? (
        <EmptyState size="sm" title="This Assistant has no flows to copy." />
      ) : (
        <TemplateGrid label="Your flows">
          {current.flows.map((flow) => (
            <TemplateTile
              key={flow.id}
              href={`${newFlowHref}?from=${encodeURIComponent(flow.id)}`}
              name={flow.name}
              meta={<FlowMeta trigger={flow.trigger ?? "message"} actions={flow.actions} />}
            />
          ))}
        </TemplateGrid>
      )}
    </DialogSection>
  );
}

/**
 * Where a new Flow starts: empty, from a shipped template, or as a copy of a
 * Flow the Member can read. It writes nothing, every tile only opens the
 * builder. Loaded on first open, so the list page does not carry the catalogue.
 */
export function NewFlowDialog({
  open,
  onOpenChange,
  assistantId,
  assistants,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  assistantId: string;
  assistants: { id: string; title: string }[];
}) {
  const newFlowHref = `/assistants/${assistantId}/flows/new`;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>New flow</DialogTitle>
          <DialogDescription>
            Start from a template or from an empty flow. Nothing is saved until you select Create flow.
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <DialogSection>
            {/* The first control in the dialog, so it opens focused and Enter
                keeps the old path. */}
            <TemplateTile
              href={newFlowHref}
              name="Empty flow"
              summary="Choose the trigger and every step yourself."
            />
            <TemplateGrid label="Flow templates">
              {FLOW_TEMPLATES.map((template) => (
                <TemplateTile
                  key={template.id}
                  href={`${newFlowHref}?template=${template.id}`}
                  name={template.name}
                  summary={template.summary}
                  meta={<FlowMeta trigger={template.flow.trigger} actions={template.flow.actions} />}
                />
              ))}
            </TemplateGrid>
          </DialogSection>
          <CopySection newFlowHref={newFlowHref} assistantId={assistantId} assistants={assistants} />
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
