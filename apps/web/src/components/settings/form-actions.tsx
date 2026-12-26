"use client";

import { type ReactElement, useEffect, useRef } from "react";
import { Button } from "@agent-hub/ui";
import { RollInText } from "@/components/motion/roll-in-text";
import { useSetTopBarSlot } from "@/components/shell/top-bar-slots";
import { bottomBarRef } from "@/components/shell/bottom-bar";
import { cn } from "@/lib/utils";

export interface FormActionsProps {
  dirty: boolean;
  saving: boolean;
  onSave: () => void;
  onCancel: () => void;
  /** "Save changes" unless the page says otherwise. */
  saveLabel?: string;
  /** Extra reasons Save must wait (an upload in flight, a read-only Member). */
  saveDisabled?: boolean;
  /** Cancel with nothing to cancel is inert, unless it also means "leave". */
  cancelAlwaysEnabled?: boolean;
  className?: string;
}

/**
 * Cancel and Save for a settings page drawn as a section timeline. The same
 * pair sits at the foot of the page and, through {@link useTopBarFormActions},
 * at the right of the top bar above phone widths, so a long form can be saved from wherever the
 * reader stopped scrolling.
 */
function FormActions({
  dirty,
  saving,
  onSave,
  onCancel,
  saveLabel = "Save changes",
  saveDisabled = false,
  cancelAlwaysEnabled = false,
  className,
  size = "md",
}: FormActionsProps & { size?: "sm" | "md" }) {
  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)}>
      <Button
        variant="ghost"
        size={size}
        onClick={onCancel}
        disabled={saving || (!dirty && !cancelAlwaysEnabled)}
      >
        Cancel
      </Button>
      <Button
        loading={saving}
        size={size}
        onClick={onSave}
        disabled={saving || !dirty || saveDisabled}
      >
        <RollInText text={saving ? "Saving…" : saveLabel} />
      </Button>
    </div>
  );
}

/**
 * A Settings page's save bar, stuck to the foot of the page while it scrolls.
 *
 * Opaque and above the fields passing under it (`z-10`), or a select trigger
 * paints over the bar. `saveDisabled` holds Save alone; Discard still works.
 */
export function SettingsSaveBar({
  dirty,
  saving,
  saved = false,
  onSave,
  onDiscard,
  saveDisabled = false,
  testId,
}: {
  dirty: boolean;
  saving: boolean;
  /** The last save landed and nothing changed since. */
  saved?: boolean;
  onSave: () => void;
  onDiscard: () => void;
  saveDisabled?: boolean;
  /** `<testId>-save` and `<testId>-saved`, for the interaction checks. */
  testId?: string;
}) {
  return (
    <div
      ref={bottomBarRef}
      className="settings-save-bar bg-content border-alpha-medium sticky bottom-0 z-10 flex flex-wrap items-center justify-end gap-2 border-t py-4"
    >
      <span role="status" aria-live="polite" className="text-muted-foreground mr-auto text-sm">
        {dirty ? (
          <RollInText text="You have unsaved changes" />
        ) : saved ? (
          <span data-testid={testId && `${testId}-saved`}>
            <RollInText text="Saved" />
          </span>
        ) : null}
      </span>
      <Button variant="ghost" onClick={onDiscard} disabled={saving || !dirty}>
        Discard
      </Button>
      {/* Only the button shows the pending save; the fields stay editable. */}
      <Button
        loading={saving}
        onClick={onSave}
        disabled={saving || !dirty || saveDisabled}
        data-testid={testId && `${testId}-save`}
      >
        <RollInText text={saving ? "Saving…" : "Save changes"} />
      </Button>
    </div>
  );
}

/**
 * Put the page's Cancel and Save in the top bar while it is mounted, and
 * return the same pair for the foot of the page (`className` styles only that
 * one).
 *
 * The handlers go through a ref: a page makes new functions on every render,
 * and registering those directly would redraw the top bar on every keystroke.
 * The node is re-registered only when what it shows changes.
 */
export function useTopBarFormActions(props: FormActionsProps): ReactElement {
  const setSlot = useSetTopBarSlot();
  const handlers = useRef({ onSave: props.onSave, onCancel: props.onCancel });
  useEffect(() => {
    handlers.current = { onSave: props.onSave, onCancel: props.onCancel };
  });
  const { dirty, saving, saveLabel, saveDisabled, cancelAlwaysEnabled } = props;
  useEffect(() => {
    setSlot(
      "form",
      <FormActions
        size="sm"
        className="hidden sm:flex"
        dirty={dirty}
        saving={saving}
        saveLabel={saveLabel}
        saveDisabled={saveDisabled}
        cancelAlwaysEnabled={cancelAlwaysEnabled}
        onSave={() => handlers.current.onSave()}
        onCancel={() => handlers.current.onCancel()}
      />
    );
  }, [dirty, saving, saveLabel, saveDisabled, cancelAlwaysEnabled, setSlot]);
  useEffect(() => () => setSlot("form", null), [setSlot]);
  return <FormActions {...props} />;
}
