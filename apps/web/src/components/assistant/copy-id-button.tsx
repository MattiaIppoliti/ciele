"use client";

import { toast } from "@/lib/toast";
import {
  Button,
  CopyFeedbackIcon,
  Hint,
  useCopyFeedback,
} from "@agent-hub/ui";

export function CopyIdButton({
  id,
  noun = "assistant",
}: {
  id: string;
  /**
   * What the id belongs to. The Knowledge pages reuse this button for a
   * Source, a Document and an Import, where it used to announce, and toast,
   * that an assistant ID had been copied.
   */
  noun?: "assistant" | "source" | "document" | "import";
}) {
  const { copyText, isCopied } = useCopyFeedback<string>();
  const copied = isCopied(id);
  const copiedLabel = `${noun.charAt(0).toUpperCase()}${noun.slice(1)} ID copied`;
  const copyLabel = `Copy ${noun} ID`;

  async function copyId() {
    if (await copyText(id, id)) toast.success(copiedLabel);
    else toast.error(`Could not copy the ${noun} ID`);
  }

  return (
    <Hint label={copied ? copiedLabel : copyLabel}>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={copied ? copiedLabel : copyLabel}
        onClick={() => void copyId()}
      >
        <CopyFeedbackIcon copied={copied} className="size-4" />
      </Button>
    </Hint>
  );
}
