"use client";

import { useId, useRef, useState, useTransition, type KeyboardEvent } from "react";
import { Button } from "@agent-hub/ui";
import { Textarea } from "@/components/ui/textarea";
import { WorkAvatar } from "@/components/work/work-ui";
import {
  decodeMentions,
  encodeMentions,
  insertMention,
  mentionQuery,
  type PickedMention,
} from "@/lib/work/mentions";

/** The composer: plain text with `@` mentions, sent with the button or Cmd/Ctrl+Enter. */
export function MentionComposer({
  candidatesFor,
  nameOf,
  placeholder,
  label,
  initial = "",
  submitLabel,
  onSubmit,
  onCancel,
  onWriting,
}: {
  /** Whom `@query` offers, already limited to people who can read the text. */
  candidatesFor: (query: string) => { userId: string; name: string; email: string }[];
  nameOf: (id: string) => string | null;
  placeholder: string;
  label: string;
  initial?: string;
  submitLabel: string;
  /** Resolves true when the text went through, so the draft can clear. */
  onSubmit: (body: string) => Promise<boolean>;
  onCancel?: () => void;
  /** Called when the person types, never when the page fills the text in. */
  onWriting?: () => void;
}) {
  const [decoded] = useState(() => decodeMentions(initial, nameOf));
  const [text, setText] = useState(decoded.text);
  const [picked, setPicked] = useState<PickedMention[]>(decoded.picked);
  const [query, setQuery] = useState<{ start: number; query: string } | null>(null);
  const [active, setActive] = useState(0);
  const [pending, startTransition] = useTransition();
  const field = useRef<HTMLTextAreaElement>(null);

  const candidates = query ? candidatesFor(query.query) : [];

  const track = (value: string, caret: number) => {
    setText(value);
    setQuery(mentionQuery(value, caret));
    setActive(0);
  };

  const pick = (person: { userId: string; name: string }) => {
    const el = field.current;
    if (!el || !query) return;
    const next = insertMention(text, query.start, el.selectionStart, person.name);
    setText(next.text);
    setPicked((current) => [...current.filter((p) => p.id !== person.userId), { id: person.userId, name: person.name }]);
    setQuery(null);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(next.caret, next.caret);
    });
  };

  const send = () => {
    const body = encodeMentions(text.trim(), picked);
    if (!body || pending) return;
    startTransition(async () => {
      if (!(await onSubmit(body))) return;
      setText("");
      setPicked([]);
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (query && candidates.length) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setActive((i) => (i + (event.key === "ArrowDown" ? 1 : -1) + candidates.length) % candidates.length);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        pick(candidates[active]!);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setQuery(null);
        return;
      }
    }
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      send();
    }
    if (event.key === "Escape" && onCancel) {
      event.stopPropagation();
      onCancel();
    }
  };

  const listId = useId();
  return (
    <div className="relative mt-1">
      <div className="focus-within:border-ring focus-within:ring-ring/50 rounded-xl border transition-[border-color,box-shadow] focus-within:ring-3">
        <Textarea
          ref={field}
          value={text}
          rows={2}
          maxLength={10000}
          placeholder={placeholder}
          aria-label={label}
          // Tab would turn the placeholder into a draft.
          data-text-completion="off"
          role="combobox"
          aria-expanded={Boolean(query && candidates.length)}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={query && candidates.length ? `${listId}-${active}` : undefined}
          autoFocus={Boolean(initial)}
          onChange={(event) => {
            track(event.target.value, event.target.selectionStart);
            onWriting?.();
          }}
          onKeyDown={onKeyDown}
          onBlur={() => setTimeout(() => setQuery(null), 120)}
          className="min-h-16 resize-none border-0 shadow-none focus-visible:ring-0"
        />
        <div className="flex items-center justify-end gap-2 px-2 pb-2">
          <span className="text-muted-foreground mr-auto pl-1 text-xs">
            <kbd className="font-sans">⌘</kbd>/<kbd className="font-sans">Ctrl</kbd> + Enter to send
          </span>
          {onCancel && (
            <Button size="sm" variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
          )}
          <Button size="sm" disabled={!text.trim()} loading={pending} onClick={send}>
            {submitLabel}
          </Button>
        </div>
      </div>
      {query && candidates.length > 0 && (
        <ul
          id={listId}
          role="listbox"
          aria-label="Mention someone"
          className="bg-popover text-popover-foreground shadow-strong border-alpha-medium absolute top-full left-2 z-20 mt-1 w-64 max-w-[calc(100%-0.5rem)] overflow-hidden rounded-lg border p-1"
        >
          {candidates.map((person, i) => (
            <li
              key={person.userId}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              onMouseDown={(event) => {
                event.preventDefault();
                pick(person);
              }}
              onMouseEnter={() => setActive(i)}
              className="aria-selected:bg-alpha-light flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm"
            >
              <WorkAvatar person={person} size="sm" />
              <span className="min-w-0 flex-1 truncate">{person.name}</span>
              <span className="text-muted-foreground truncate text-xs">{person.email}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
