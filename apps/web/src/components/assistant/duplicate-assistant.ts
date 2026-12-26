import { duplicateAssistantAction } from "@/app/actions";
import { guardLeave } from "@/components/ui/use-unsaved-changes";
import { toast } from "@/lib/toast";

/**
 * "Duplicate assistant" from inside its editor: copy it, then open the copy.
 *
 * Opening the copy leaves this editor, so a section with unsaved edits asks
 * before anything is written. Asked after, keeping the edits left behind a copy
 * nobody opened. `start` runs the work in the caller's transition.
 */
export function duplicateAndOpenAssistant(
  assistantId: string,
  { start, open }: { start: (work: () => Promise<void>) => void; open: (href: string) => void }
): void {
  guardLeave(() =>
    start(async () => {
      try {
        const copy = await duplicateAssistantAction(assistantId);
        toast.success(`Duplicated as “${copy.title}”`);
        open(`/assistants/${copy.id}`);
      } catch {
        toast.error("Could not duplicate the assistant. Try again.");
      }
    })
  );
}
