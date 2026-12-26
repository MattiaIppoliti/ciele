"use client";

import { IconCopyCheck } from "@pixilui/icons/react/copy-check";
import { useCallback, useEffect, useRef, useState } from "react";
import { writeClipboard } from "./clipboard";
import { cn } from "./cn";
import { playFeedback } from "./feedback/runtime";

const DEFAULT_RESET_DELAY = 1_500;

/**
 * Runs clipboard work and keeps a short-lived, keyed success state.
 * Keys let lists show feedback only on the button that was clicked.
 */
export function useCopyFeedback<Key>(resetDelay = DEFAULT_RESET_DELAY) {
  const [copiedKey, setCopiedKey] = useState<Key | null>(null);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearResetTimer = useCallback(() => {
    if (resetTimer.current !== null) {
      clearTimeout(resetTimer.current);
      resetTimer.current = null;
    }
  }, []);

  useEffect(() => clearResetTimer, [clearResetTimer]);

  const runCopy = useCallback(
    async (key: Key, action: () => Promise<unknown> | unknown) => {
      try {
        await action();
        clearResetTimer();
        setCopiedKey(key);
        // The check mark and the sound arrive together (feedback/).
        playFeedback("copy");
        resetTimer.current = setTimeout(() => {
          setCopiedKey(null);
          resetTimer.current = null;
        }, resetDelay);
        return true;
      } catch {
        return false;
      }
    },
    [clearResetTimer, resetDelay]
  );

  const copyText = useCallback(
    (key: Key, text: string) =>
      runCopy(key, () => writeClipboard(text)),
    [runCopy]
  );

  return {
    isCopied: (key: Key) => Object.is(copiedKey, key),
    copyText,
    runCopy,
  };
}

/**
 * Copy → success check, drawn by PixilUI: the two sheets give way to a check in
 * place, so the mark reads as one object changing state.
 */
export function CopyFeedbackIcon({
  copied,
  size = 16,
  className,
}: {
  copied: boolean;
  size?: number;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      data-copied={copied || undefined}
      data-state={copied ? "copied" : undefined}
      className={cn(
        "inline-grid shrink-0 place-items-center",
        copied && "text-emerald-500",
        className,
      )}
    >
      <IconCopyCheck size={size} style={{ width: size, height: size }} />
    </span>
  );
}
