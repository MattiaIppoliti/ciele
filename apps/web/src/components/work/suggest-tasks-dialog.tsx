"use client";

import { useEffect, useId, useRef, useState } from "react";
import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogSection,
  DialogTitle,
  Input,
} from "@agent-hub/ui";
import type { Task } from "@agent-hub/core";
import { TASK_STATUS_LABELS } from "@agent-hub/core";
import type { SuggestedTask } from "@ciele/ops";
import { createTaskAction } from "@/app/work-actions";
import { useDates } from "@/components/date-format-provider";
import { useDiscardGuard } from "@/components/knowledge/use-discard-guard";
import { RollInText, RollRow } from "@/components/motion/roll-in-text";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/lib/toast";
import { attempt } from "@/lib/work/attempt";
import { MAX_SUGGESTION_TEXT, requestSuggestions, type SuggestionSource } from "@/lib/work/task-suggestions";
import { dueLabel } from "@/lib/work/work-format";
import { DatePickerPopover, ProjectPicker } from "./task-pickers";
import { useWorkDirectory } from "./work-directory";
import { ProjectGlyph } from "./work-icons";
import { PillButton } from "./work-ui";

interface Row extends SuggestedTask {
  key: number;
  picked: boolean;
  editing: boolean;
  /** The Member changed the words, so closing asks before it drops them. */
  typed: boolean;
  error: string | null;
}

const READING = {
  conversation: "Reading the conversation…",
  project: "Reading the project…",
  improvement: "Reading the improvement…",
  meeting: "Reading the meeting…",
  text: "Reading the text…",
} as const;

/**
 * Tasks suggested by AI, reviewed before any of them exists. Nothing is kept:
 * closing the dialog cancels the request or drops the list, and asks first only
 * when the Member typed something in it. Creating runs the
 * ordinary `tasks.create` once per ticked row, one after another, because each
 * takes the next number and place in its Project. Mount it to open it.
 */
export function SuggestTasksDialog({
  source,
  projectId,
  preferredProjectId,
  onClose,
  onCreated,
}: {
  source: SuggestionSource;
  /** The Project every Task goes in; the viewer picks one when absent. */
  projectId?: string;
  /** The picker's first choice. */
  preferredProjectId?: string | null;
  /** `created` says whether any Task was. */
  onClose: (created: boolean) => void;
  onCreated?: (task: Task) => void;
}) {
  const dir = useWorkDirectory();
  const dates = useDates();
  const isText = source.source === "text";
  const [text, setText] = useState(isText ? source.text : "");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [reading, setReading] = useState(!isText);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState(false);
  const preferred = preferredProjectId ? dir.project(preferredProjectId) : null;
  const [project, setProject] = useState(
    projectId ?? preferred?.id ?? dir.projects.find((p) => p.status !== "completed" && !p.archived)?.id ?? ""
  );
  const chosen = dir.project(project);
  const textId = useId();
  const request = useRef<AbortController | null>(null);

  async function read(from: SuggestionSource) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const result = await requestSuggestions(from, controller.signal);
    if (controller.signal.aborted) return;
    setReading(false);
    if (!result.ok) return setError(result.error);
    setRows(
      result.suggestions.map((suggestion, key) => ({
        ...suggestion,
        key,
        picked: !suggestion.similar,
        editing: false,
        typed: false,
        error: null,
      }))
    );
  }
  function start() {
    setReading(true);
    setError(null);
    void read(isText ? { ...source, text } : source);
  }
  const first = useRef(source);
  useEffect(() => {
    if (first.current.source !== "text") void read(first.current);
    return () => request.current?.abort();
  }, []);

  const change = (key: number, patch: Partial<Row>) =>
    setRows((current) => current?.map((row) => (row.key === key ? { ...row, ...patch } : row)) ?? null);
  const picked = rows?.filter((row) => row.picked) ?? [];
  const ready = picked.length > 0 && picked.every((row) => row.title.trim()) && Boolean(project);

  async function create() {
    setCreating(true);
    let count = 0;
    for (const row of picked) {
      const result = await attempt(() =>
        createTaskAction({
          projectId: project,
          title: row.title.trim(),
          description: row.description.trim(),
          dueDate: row.dueDate,
          ...(source.source === "conversation" ? { conversationId: source.id } : {}),
          ...(source.source === "improvement" ? { improvementId: source.id } : {}),
          ...(source.source === "meeting" ? { meetingId: source.id } : {}),
        })
      );
      if (!result.ok) {
        change(row.key, { error: result.error });
        continue;
      }
      count += 1;
      setRows((current) => current?.filter((other) => other.key !== row.key) ?? null);
      onCreated?.(result.value);
    }
    setCreating(false);
    if (count) {
      setCreated(true);
      toast.success(count === 1 ? "1 task created" : `${count} tasks created`);
    }
    if (count === rows?.length) onClose(true);
  }

  const { requestClose, confirmDeleteModal } = useDiscardGuard({
    open: true,
    dirty: rows ? rows.some((row) => row.typed) : isText && Boolean(text.trim()),
    pending: creating,
    onClose: () => onClose(created),
  });

  const tooLong = text.trim().length > MAX_SUGGESTION_TEXT;

  return (
    <>
      <Dialog open onOpenChange={(open) => !open && !creating && requestClose()}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Suggested tasks</DialogTitle>
          </DialogHeader>
          <DialogBody>
            <DialogSection>
              {isText && !rows && (
                <div className="space-y-2">
                  <label htmlFor={textId} className="text-sm font-medium">
                    Text
                  </label>
                  <Textarea
                    id={textId}
                    autoFocus
                    rows={8}
                    value={text}
                    disabled={reading}
                    aria-invalid={tooLong}
                    onChange={(event) => setText(event.target.value)}
                    placeholder="Paste notes, an email or a plan"
                    className="max-h-80"
                  />
                  {tooLong && (
                    <p role="alert" className="text-destructive text-sm">
                      This text is too long. The limit is 20,000 characters.
                    </p>
                  )}
                </div>
              )}
              <p role="status" className={reading ? "text-muted-foreground animate-pulse text-sm" : "sr-only"}>
                {reading ? READING[source.source] : ""}
              </p>
              {error && (
                <p role="alert" className="text-destructive text-sm">
                  {error}
                </p>
              )}
              {rows?.length === 0 && (
                <p className="text-muted-foreground text-sm">No tasks found. Nothing here looks like work to do.</p>
              )}
              {rows && rows.length > 0 && (
                <>
                  <ul className="divide-alpha-medium border-alpha-medium divide-y rounded-xl border">
                    {rows.map((row, index) => (
                      <RollRow key={row.key} index={index}>
                        <li className="flex items-start gap-3 px-3 py-3">
                          <Checkbox
                            className="mt-2"
                            checked={row.picked}
                            disabled={creating}
                            onCheckedChange={(on) => change(row.key, { picked: on === true })}
                            aria-label={`Create ${row.title || "this task"}`}
                          />
                          <div className="min-w-0 flex-1 space-y-2">
                            <Input
                              value={row.title}
                              maxLength={500}
                              disabled={creating}
                              onChange={(event) => change(row.key, { title: event.target.value, typed: true })}
                              aria-label="Task name"
                              aria-invalid={row.picked && !row.title.trim()}
                            />
                            {row.editing ? (
                              <Textarea
                                autoFocus
                                rows={3}
                                value={row.description}
                                maxLength={20_000}
                                disabled={creating}
                                onChange={(event) => change(row.key, { description: event.target.value, typed: true })}
                                aria-label="Description"
                              />
                            ) : (
                              row.description && (
                                <p className="text-muted-foreground text-sm break-words whitespace-pre-wrap">{row.description}</p>
                              )
                            )}
                            {row.similar && (
                              <p className="text-muted-foreground text-xs">
                                Looks like{" "}
                                <a
                                  href={`/tasks/${row.similar.id}`}
                                  target="_blank"
                                  rel="noreferrer"
                                  title={row.similar.title}
                                  className="press-text text-foreground underline underline-offset-2"
                                >
                                  {row.similar.key}
                                </a>
                                , {TASK_STATUS_LABELS[row.similar.status]}
                              </p>
                            )}
                            {row.error && (
                              <p role="alert" className="text-destructive text-sm">
                                {row.error}
                              </p>
                            )}
                            <div className="flex flex-wrap items-center gap-1.5">
                              {row.dueDate && (
                                <DatePickerPopover
                                  label="Due date"
                                  value={row.dueDate}
                                  disabled={creating}
                                  onChange={(dueDate) => change(row.key, { dueDate })}
                                  trigger={<PillButton>{dueLabel(row.dueDate, dir.today, dates).text}</PillButton>}
                                />
                              )}
                              {!row.editing && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  disabled={creating}
                                  aria-label={`Edit the description of ${row.title}`}
                                  onClick={() => change(row.key, { editing: true })}
                                >
                                  Edit
                                </Button>
                              )}
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                disabled={creating}
                                aria-label={`Dismiss ${row.title}`}
                                onClick={() => {
                                  if (rows.length === 1) return onClose(created);
                                  setRows(rows.filter((other) => other.key !== row.key));
                                }}
                              >
                                Dismiss
                              </Button>
                            </div>
                          </div>
                        </li>
                      </RollRow>
                    ))}
                  </ul>
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="text-muted-foreground">Project</span>
                    {projectId ? (
                      <span className="truncate">{chosen?.name}</span>
                    ) : (
                      <ProjectPicker
                        value={project}
                        onChange={setProject}
                        disabled={creating}
                        trigger={
                          <PillButton muted={!chosen}>
                            {chosen ? (
                              <>
                                <ProjectGlyph icon={chosen.icon} color={chosen.color} className="size-3.5" />
                                <span className="truncate">{chosen.name}</span>
                              </>
                            ) : (
                              "Pick a project"
                            )}
                          </PillButton>
                        }
                      />
                    )}
                  </div>
                  {source.source === "conversation" && (
                    <p className="text-muted-foreground text-xs">
                      People who can see the project can read these tasks, even if they cannot open the conversation.
                    </p>
                  )}
                </>
              )}
            </DialogSection>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={creating} onClick={requestClose}>
              {rows?.length === 0 ? "Close" : "Cancel"}
            </Button>
            {rows && rows.length > 0 ? (
              <Button type="button" loading={creating} disabled={!ready} onClick={() => void create()}>
                <RollInText text={picked.length === 1 ? "Create 1 task" : `Create ${picked.length} tasks`} />
              </Button>
            ) : (
              !rows &&
              (isText || error) && (
                <Button type="button" loading={reading} disabled={isText && (!text.trim() || tooLong)} onClick={start}>
                  {isText ? "Suggest tasks" : "Try again"}
                </Button>
              )
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {confirmDeleteModal}
    </>
  );
}
