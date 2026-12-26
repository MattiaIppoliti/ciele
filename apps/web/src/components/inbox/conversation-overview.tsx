"use client";

import dynamic from "next/dynamic";
import { useEffect, useId, useState } from "react";
import { canSummarizeConversation, openPointTask, type ConversationSummary, type StoredMessage, type Task } from "@agent-hub/core";
import { Button } from "@agent-hub/ui";
import { conversationTasksAction } from "@/app/work-actions";
import { ConversationSummaryCard } from "@/components/inbox/conversation-summary";
import { LinkedTaskRow } from "@/components/work/linked-task-row";
import { useWorkContext } from "@/components/work/use-work-context";
import { WorkDirectoryProvider } from "@/components/work/work-directory";
import { improvementTaskRow, mergeImprovementTaskRows, type ImprovementTaskRow } from "@/lib/work/improvement-tasks";

// Their pickers carry the calendar, which most readers of a transcript never need.
const NewTaskDialog = dynamic(
  () => import("@/components/work/new-task-dialog").then((module) => module.NewTaskDialog),
  { loading: () => null }
);
const SuggestTasksDialog = dynamic(
  () => import("@/components/work/suggest-tasks-dialog").then((module) => module.SuggestTasksDialog),
  { loading: () => null }
);

/**
 * What stands above an Inbox transcript: the Tasks that came from this
 * Conversation and its Summary, whose open point can become one more Task.
 * The Tasks are asked for here and stay absent on any failure, so the
 * transcript never waits for them. Mount it keyed by Conversation.
 */
export function ConversationOverview({
  conversationId,
  messages,
  initialSummary,
  canSummarize,
  canCreateTasks,
}: {
  conversationId: string;
  /** Null until the transcript is loaded, and the Summary with it. */
  messages: StoredMessage[] | null;
  initialSummary: ConversationSummary | null;
  canSummarize: boolean;
  canCreateTasks: boolean;
}) {
  const [stored, setStored] = useState<ImprovementTaskRow[]>([]);
  /** Created here, held beside what the read answers in case it answers later. */
  const [created, setCreated] = useState<ImprovementTaskRow[]>([]);
  const [draft, setDraft] = useState<{ title: string; description: string } | null>(null);
  const [suggesting, setSuggesting] = useState(false);
  const { work, loading, load } = useWorkContext();
  const headingId = useId();

  useEffect(() => {
    let stale = false;
    conversationTasksAction(conversationId)
      .then((result) => {
        if (!stale && result.ok) setStored(result.value);
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [conversationId]);

  const rows = mergeImprovementTaskRows(stored, created);
  const add = (task: Task) => {
    const key = work?.directory.projects.find((project) => project.id === task.projectId)?.key;
    setCreated((current) => [...current, improvementTaskRow(task, key)]);
  };

  return (
    <>
      {rows.length > 0 && (
        <section aria-labelledby={headingId} className="space-y-2">
          <h3 id={headingId} className="text-sm font-medium">
            Tasks
          </h3>
          <ul className="divide-alpha-medium border-alpha-medium divide-y overflow-hidden rounded-xl border">
            {rows.map((row, index) => (
              <LinkedTaskRow key={row.id} row={row} index={index} />
            ))}
          </ul>
        </section>
      )}
      {messages !== null && (
        <ConversationSummaryCard
          conversationId={conversationId}
          messages={messages}
          initialSummary={initialSummary}
          canSummarize={canSummarize}
          openAction={
            canCreateTasks
              ? (open) => (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    loading={loading}
                    onClick={() => void load().then((ready) => ready && setDraft(openPointTask(open)))}
                  >
                    Create task
                  </Button>
                )
              : undefined
          }
        >
          {canCreateTasks && canSummarize && canSummarizeConversation(messages) && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              loading={loading}
              onClick={() => void load().then((ready) => ready && setSuggesting(true))}
            >
              Suggest tasks
            </Button>
          )}
        </ConversationSummaryCard>
      )}
      {work && suggesting && (
        <WorkDirectoryProvider {...work}>
          <SuggestTasksDialog
            source={{ source: "conversation", id: conversationId }}
            onClose={() => setSuggesting(false)}
            onCreated={add}
          />
        </WorkDirectoryProvider>
      )}
      {work && draft && (
        <WorkDirectoryProvider {...work}>
          <NewTaskDialog
            open
            onClose={() => setDraft(null)}
            defaults={draft}
            fromConversation={{ id: conversationId }}
            onCreated={add}
          />
        </WorkDirectoryProvider>
      )}
    </>
  );
}
