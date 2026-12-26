"use client";

import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import {
  OPERATOR_REPLY_MAX_CHARS,
  filterQuickTexts,
  insertQuickText,
  slashQueryAt,
  type OperatorDraft,
  type OperatorDraftResult,
  type QuickText,
} from "@agent-hub/core";
import { Button } from "@agent-hub/ui";
import { quickTextsForConversationAction } from "@/app/(admin)/inbox/operator-actions";
import { draftErrorCopy, startedText, undoDraft } from "@/lib/inbox/operator-draft";
import { holdPresence, markWriting } from "@/lib/presence/presence";
import { toast } from "@/lib/toast";

const CitationList = dynamic(() =>
  import("@/components/chat/citation-list").then((module) => module.CitationList)
);

type PickerItem = Pick<QuickText, "id" | "title" | "folder"> & { text: string };

/**
 * The Inbox reply box (#1082) with Quick Texts (#1085): typing `/` opens the
 * Organization's saved replies filtered by title; choosing one puts its body,
 * already filled from this Conversation, where the `/` was. The Member can
 * still edit it before sending. **Draft with AI** writes a reply here for the
 * Member to edit; only Send sends it.
 */
export function ReplyBox({
  conversationId,
  busy,
  onSend,
}: {
  conversationId: string;
  busy: boolean;
  /** Resolves true when the reply went out, so the box clears. */
  onSend: (text: string) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState("");
  const [cursor, setCursor] = useState(0);
  const [quickTexts, setQuickTexts] = useState<PickerItem[] | null>(null);
  const [highlighted, setHighlighted] = useState(0);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  /** The last AI draft put in the box, for its Sources; null once it is gone. */
  const [aiDraft, setAiDraft] = useState<OperatorDraft | null>(null);
  const [drafting, setDrafting] = useState(false);
  const draftRequest = useRef<AbortController | null>(null);

  function cancelDraft() {
    draftRequest.current?.abort();
    draftRequest.current = null;
    setDrafting(false);
  }

  // Behind another tab, text that is not sent yet keeps this Member present.
  const unsent = draft.trim() !== "";
  useEffect(() => {
    const target = { kind: "conversation", id: conversationId } as const;
    holdPresence(target, unsent);
    return () => holdPresence(target, false);
  }, [conversationId, unsent]);

  // Release and leaving the Conversation unmount the box.
  useEffect(() => () => draftRequest.current?.abort(), []);

  useEffect(() => {
    let cancelled = false;
    void quickTextsForConversationAction(conversationId)
      .then((result) => {
        if (!cancelled) setQuickTexts(result.ok ? result.value : []);
      })
      .catch(() => {
        if (!cancelled) setQuickTexts([]);
      });
    return () => {
      cancelled = true;
    };
  }, [conversationId]);

  const slash = slashQueryAt(draft, cursor);
  const matches = slash && slash.start !== dismissedAt ? filterQuickTexts(quickTexts ?? [], slash.query) : [];
  const open = matches.length > 0;
  const active = Math.min(highlighted, Math.max(0, matches.length - 1));

  /** Text put in the box by the page, with the cursor after it. */
  function fill(text: string) {
    setDraft(text);
    setCursor(text.length);
    // A text that ends in "go to /help" must not open the Quick Text picker.
    setDismissedAt(slashQueryAt(text, text.length)?.start ?? null);
    requestAnimationFrame(() => {
      textarea.current?.focus();
      textarea.current?.setSelectionRange(text.length, text.length);
    });
  }

  async function draftWithAi() {
    const previous = draft;
    const controller = new AbortController();
    draftRequest.current?.abort();
    draftRequest.current = controller;
    setDrafting(true);
    let result: OperatorDraftResult | { ok: false; reason: number };
    try {
      const response = await fetch(`/api/inbox/conversations/${encodeURIComponent(conversationId)}/draft`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ started: startedText(previous, aiDraft?.text ?? null) }),
        signal: controller.signal,
      });
      result = response.ok
        ? ((await response.json()) as OperatorDraftResult)
        : { ok: false, reason: response.status };
    } catch {
      result = { ok: false, reason: "failed" };
    }
    // Cancelled: the Member typed, sent or left, and the box is theirs.
    if (controller.signal.aborted) return;
    draftRequest.current = null;
    setDrafting(false);
    if (!result.ok) return void toast.error(draftErrorCopy(result.reason));
    const next = result.draft;
    setAiDraft(next);
    fill(next.text);
    if (!previous) return;
    toast.undo("Draft added", () => {
      const undone = undoDraft(textarea.current?.value ?? "", next.text, previous);
      if (!undone.ok) return undone;
      cancelDraft();
      setAiDraft(null);
      fill(undone.text);
    });
  }

  function choose(item: PickerItem) {
    if (!slash) return;
    cancelDraft();
    const next = insertQuickText(draft, slash, cursor, item.text);
    setDraft(next.text);
    setCursor(next.cursor);
    setHighlighted(0);
    requestAnimationFrame(() => {
      textarea.current?.focus();
      textarea.current?.setSelectionRange(next.cursor, next.cursor);
    });
  }

  async function send() {
    const text = draft.trim();
    if (!text || busy) return;
    cancelDraft();
    if (await onSend(text)) {
      setAiDraft(null);
      setDraft("");
      setCursor(0);
    }
  }

  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <div className="relative flex items-end gap-2">
        {open && (
          <ul
            role="listbox"
            aria-label="Quick Texts"
            className="bg-popover absolute bottom-full left-0 z-20 mb-2 max-h-64 w-full max-w-md overflow-y-auto rounded-xl border p-1 shadow-strong"
          >
            {matches.map((item, index) => (
              <li key={item.id} role="option" aria-selected={index === active}>
                <button
                  type="button"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => choose(item)}
                  onMouseEnter={() => setHighlighted(index)}
                  className={`press w-full rounded-lg px-3 py-2 text-left text-sm ${index === active ? "bg-muted" : ""}`}
                >
                  <span className="block font-medium">
                    {item.title}
                    {item.folder && <span className="text-muted-foreground font-normal"> · {item.folder}</span>}
                  </span>
                  <span className="text-muted-foreground line-clamp-1 block text-xs">{item.text}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <textarea
          ref={textarea}
          value={draft}
          onChange={(event) => {
            cancelDraft();
            if (!event.target.value.trim()) setAiDraft(null);
            setDraft(event.target.value);
            setCursor(event.target.selectionStart);
            setDismissedAt(null);
            if (event.target.value.trim()) markWriting({ kind: "conversation", id: conversationId }, "reply");
          }}
          onSelect={(event) => setCursor(event.currentTarget.selectionStart)}
          onKeyDown={(event) => {
            if (open) {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                const step = event.key === "ArrowDown" ? 1 : -1;
                setHighlighted((active + step + matches.length) % matches.length);
                return;
              }
              if (event.key === "Enter" || event.key === "Tab") {
                event.preventDefault();
                choose(matches[active]!);
                return;
              }
              if (event.key === "Escape") {
                event.preventDefault();
                setDismissedAt(slash?.start ?? null);
                return;
              }
            }
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void send();
            }
          }}
          rows={2}
          maxLength={OPERATOR_REPLY_MAX_CHARS}
          aria-label="Reply to the Visitor"
          placeholder="Reply to the Visitor… Type / for a Quick Text"
          // Tab must never turn the prompt into a draft a Member can send.
          data-text-completion="off"
          className="border-input bg-background focus-visible:ring-ring min-h-16 flex-1 resize-y rounded-xl border px-3 py-2 text-sm outline-none focus-visible:ring-2"
        />
        <Button variant="primary" size="sm" type="submit" disabled={busy || !draft.trim()}>
          Send
        </Button>
      </div>
      <div className="flex min-h-8 items-center gap-2">
        {drafting ? (
          <>
            <span role="status" className="text-muted-foreground text-xs">
              Writing a draft…
            </span>
            <Button variant="ghost" size="sm" type="button" onClick={cancelDraft}>
              Cancel
            </Button>
          </>
        ) : (
          <Button variant="ghost" size="sm" type="button" disabled={busy} onClick={() => void draftWithAi()}>
            Draft with AI
          </Button>
        )}
      </div>
      {aiDraft && (
        <div className="text-muted-foreground space-y-1.5 text-xs">
          {aiDraft.sources.length > 0 ? (
            <>
              <p>Sources for this draft. The Visitor does not see them.</p>
              <CitationList sources={aiDraft.sources} className="max-h-32 overflow-y-auto" />
            </>
          ) : (
            <p>No Source supports this draft. Check it before you send it.</p>
          )}
        </div>
      )}
    </form>
  );
}
