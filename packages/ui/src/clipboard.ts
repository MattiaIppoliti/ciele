/**
 * Writes text to the clipboard, or rejects when the browser refuses.
 *
 * `navigator.clipboard` exists only in a secure context, and a frame inside an
 * `http:` page is not one even when the frame itself is `https:`. The older
 * copy command works there, so it takes over, also when the page that holds
 * the frame did not allow the newer way.
 */
export async function writeClipboard(text: string): Promise<void> {
  if (typeof navigator !== "undefined" && navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Refused: the copy command below may still be allowed.
    }
  }
  if (!copyBySelection(text)) throw new Error("The browser refused the copy");
}

function copyBySelection(text: string): boolean {
  if (typeof document === "undefined") return false;
  const focused = document.activeElement as HTMLElement | null;
  const field = document.createElement("textarea");
  field.value = text;
  field.readOnly = true;
  field.setAttribute("aria-hidden", "true");
  field.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none";
  // Outside an open dialog nothing can take focus or be selected.
  (focused?.closest('[role="dialog"]') ?? document.body).append(field);
  try {
    field.select();
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    field.remove();
    focused?.focus({ preventScroll: true });
  }
}
