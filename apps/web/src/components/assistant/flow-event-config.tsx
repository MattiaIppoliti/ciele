"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useState } from "react";
import type { FlowActionStepSettings, FlowEventType, HttpFlowMethod, TaskPriority } from "@agent-hub/core";
import {
  DEFAULT_HTTP_FLOW_METHODS,
  DEFAULT_MAX_SCORE,
  DEFAULT_TASK_TITLE,
  FLOW_EVENT_LABELS,
  FLOW_EVENT_TYPES,
  HTTP_FLOW_METHODS,
  TASK_PRIORITIES,
  TASK_PRIORITY_LABELS,
  eventFlowVariables,
  exampleFlowEvent,
} from "@agent-hub/core";
import { Button, CopyFeedbackIcon, Input, Label, useCopyFeedback } from "@agent-hub/ui";

import { listFlowTaskProjectsAction } from "@/app/flow-task-actions";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { FlowDraft } from "@/lib/flow-editor";
import { toast } from "@/lib/toast";

/**
 * The panels of the two triggers no Visitor causes, and of the action only they run. Loaded when a Flow holds
 * one of them: the editor's own bundle has a budget.
 */

/** The builder's own URL, so the panels need no Assistant id of their own. */
function RunsLink() {
  return (
    <Link href={`${usePathname()}/runs`} className="press-text text-sm font-medium underline underline-offset-4">
      See all runs
    </Link>
  );
}

const EVENT_HINTS: Record<FlowEventType, string> = {
  "conversation.escalated": "Runs once, when a Visitor first asks for a person.",
  "conversation.rated": "Runs once per conversation, a few minutes after the rating.",
  "feedback.negative": "Can run several times in one conversation.",
  "conversation.closed": "Runs again if it is reopened and closed again.",
  "conversation.assigned": "Also runs when a person takes a conversation over.",
  "response_target.missed": "Runs once for each missed target.",
  "improvement.created": "Only improvements that belong to this assistant.",
  "knowledge.sync_failed": "Runs once per outage, for knowledge this assistant uses.",
};

const MAX_SCORES = [1, 2, 3, 4] as const;

type InternalEvent = NonNullable<FlowDraft["internalEvent"]>;

/** "When an event happens": which event, and the values its steps can use. */
export function EventTriggerConfig({
  value,
  flowId,
  onChange,
}: {
  value: InternalEvent;
  flowId: string | null;
  onChange: (next: InternalEvent) => void;
}) {
  const fieldId = useId();
  const { type } = value;
  return (
    <div className="space-y-4 rounded-md border p-3">
      <p className="text-muted-foreground text-sm">
        Runs in the background when something happens in Ciele. No Visitor sees it.
      </p>
      <div className="space-y-1.5">
        <Label htmlFor={`${fieldId}-event`}>Event</Label>
        <Select value={type ?? ""} onValueChange={(next) => next && onChange({ ...value, type: next as FlowEventType })}>
          <SelectTrigger id={`${fieldId}-event`} className="bg-background">
            <SelectValue>{type ? FLOW_EVENT_LABELS[type] : "Choose an event"}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {FLOW_EVENT_TYPES.map((option) => (
              <SelectItem key={option} value={option}>
                {FLOW_EVENT_LABELS[option]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {type && <p className="text-muted-foreground text-xs">{EVENT_HINTS[type]}</p>}
      </div>
      {type === "conversation.rated" && (
        <div className="space-y-1.5">
          <Label htmlFor={`${fieldId}-score`}>Rating is at most</Label>
          <Select
            value={String(value.maxScore ?? DEFAULT_MAX_SCORE)}
            onValueChange={(next) => {
              const maxScore = MAX_SCORES.find((score) => String(score) === next);
              if (maxScore) onChange({ ...value, maxScore });
            }}
          >
            <SelectTrigger id={`${fieldId}-score`} className="bg-background w-24">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {MAX_SCORES.map((score) => (
                <SelectItem key={score} value={String(score)}>
                  {score}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      {type && <EventValues type={type} />}
      <p className="text-muted-foreground text-xs">
        Publish the assistant to start it. Turning the flow off stops it at once.
      </p>
      {flowId && <RunsLink />}
    </div>
  );
}

function EventValues({ type }: { type: FlowEventType }) {
  const { copyText, isCopied } = useCopyFeedback<string>();
  const tokens = [
    ...Object.keys(eventFlowVariables(exampleFlowEvent(type, "", new Date(0)), "")),
    "workflow.name",
    "workflow.message",
  ].map((name) => `{{${name}}}`);
  return (
    <div className="space-y-1.5">
      <p className="text-sm font-medium">Values you can use</p>
      <ul className="divide-y rounded-md border">
        {tokens.map((token) => (
          <li key={token} className="flex items-center justify-between gap-2 py-0.5 pr-1 pl-3">
            <code translate="no" className="min-w-0 text-xs break-all">
              {token}
            </code>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={`Copy ${token}`}
              onClick={async () => {
                if (!(await copyText(token, token))) toast.error("Could not copy the value");
              }}
            >
              <CopyFeedbackIcon copied={isCopied(token)} className="size-4" />
            </Button>
          </li>
        ))}
      </ul>
      <p className="text-muted-foreground text-xs">
        <code className="text-xs">{"{{workflow.message}}"}</code> is a ready sentence about the event, with a link.
      </p>
    </div>
  );
}

/**
 * The inbound-HTTP trigger's own settings (#843): which methods the endpoint
 * answers, and the endpoint itself.
 *
 * The URL is shown rather than configured, because it is not a choice: it is
 * derived from the Flow's id, and the Flow has to exist before it has one. An
 * unsaved Flow says so instead of showing a URL that will not work.
 */
export function HttpTriggerConfig({
  methods,
  flowId,
  onChange,
}: {
  methods: HttpFlowMethod[];
  flowId: string | null;
  onChange: (next: HttpFlowMethod[]) => void;
}) {
  const selected = methods.length > 0 ? methods : DEFAULT_HTTP_FLOW_METHODS;
  const endpoint = flowId ? `/api/flows/${flowId}/trigger` : null;
  // The verb shown is one this Flow actually answers, not a hardcoded POST that
  // a Member could copy into a 405.
  const shownMethod = selected[0] ?? "POST";
  const toggle = (method: HttpFlowMethod) => {
    const next = selected.includes(method)
      ? selected.filter((m) => m !== method)
      : [...selected, method];
    // Never empty: an endpoint that accepts nothing is a Flow nobody can run,
    // and the runtime would read the empty list as the default anyway.
    onChange(next.length > 0 ? next : selected);
  };
  return (
    <div className="space-y-3 rounded-md border p-3">
      <div className="space-y-1.5">
        <Label>Endpoint</Label>
        {endpoint ? (
          <code className="bg-muted block rounded-md px-2 py-1.5 font-mono text-xs break-all">
            {shownMethod} {endpoint}
          </code>
        ) : (
          <p className="text-muted-foreground text-xs">
            Save the flow to get its endpoint.
          </p>
        )}
        <p className="text-muted-foreground text-xs">
          Call it with an Organization API key as a Bearer token. The request body, query
          and headers are available as <code className="text-xs">{"{{request.body}}"}</code>
          , <code className="text-xs">{"{{request.query.name}}"}</code> and{" "}
          <code className="text-xs">{"{{request.header.name}}"}</code>.
        </p>
        <p className="text-muted-foreground text-xs">
          Add a <strong>Response</strong> step to decide what the caller reads. A flow that
          finishes without one answers <code className="text-xs">204 No Content</code>.
        </p>
      </div>
      <div className="space-y-1.5">
        <Label>Methods</Label>
        <div className="flex flex-wrap gap-3">
          {HTTP_FLOW_METHODS.map((method) => (
            <label key={method} className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={selected.includes(method)}
                onCheckedChange={() => toggle(method)}
              />
              {method}
            </label>
          ))}
        </div>
      </div>
      {flowId && <RunsLink />}
    </div>
  );
}

/** Create task: where the Task goes, and what it says. */
export function CreateTaskConfig({
  settings = {},
  onChange,
}: {
  settings: FlowActionStepSettings["create_task"];
  onChange: (patch: NonNullable<FlowActionStepSettings["create_task"]>) => void;
}) {
  const fieldId = useId();
  const [projects, setProjects] = useState<{ id: string; name: string }[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    listFlowTaskProjectsAction()
      .then((rows) => active && setProjects(rows))
      .catch(() => active && setFailed(true));
    return () => {
      active = false;
    };
  }, []);
  const { projectId, title = DEFAULT_TASK_TITLE, priority = "none" } = settings;
  const chosen = projects?.find((project) => project.id === projectId);

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor={`${fieldId}-project`}>Project</Label>
        <Select value={projectId ?? ""} disabled={!projects?.length} onValueChange={(next) => next && onChange({ projectId: next })}>
          <SelectTrigger id={`${fieldId}-project`} className="bg-background">
            <SelectValue>{chosen?.name ?? (projects || failed ? "Select a project" : "Loading projects")}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {(projects ?? []).map((project) => (
              <SelectItem key={project.id} value={project.id}>
                {project.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {failed && <p className="text-destructive text-xs">The projects could not be loaded. Close this step and open it again.</p>}
        {projects?.length === 0 && (
          <p className="text-muted-foreground text-xs">Create a project that everyone in the organization can see first.</p>
        )}
        {projects && projects.length > 0 && projectId && !chosen && (
          <p className="text-destructive text-xs">The project is archived, private or deleted. Select another one.</p>
        )}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${fieldId}-title`}>Title</Label>
        <Input
          id={`${fieldId}-title`}
          value={title}
          maxLength={500}
          spellCheck={false}
          autoComplete="off"
          className="bg-background"
          onChange={(event) => onChange({ title: event.target.value })}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${fieldId}-priority`}>Priority</Label>
        <Select value={priority} onValueChange={(next) => next && onChange({ priority: next as TaskPriority })}>
          <SelectTrigger id={`${fieldId}-priority`} className="bg-background w-48">
            <SelectValue>{TASK_PRIORITY_LABELS[priority]}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {TASK_PRIORITIES.map((option) => (
              <SelectItem key={option} value={option}>
                {TASK_PRIORITY_LABELS[option]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <p className="text-muted-foreground text-xs">
        The description says what started the flow. The task has no assignee.
      </p>
    </div>
  );
}
