/** How long the row a search result opened stays tinted. */
const REVEAL_MS = 1600;
/** How long to wait for a row still streaming behind its loading boundary. */
const WAIT_MS = 5000;

const CONTROL = "input:not([type=hidden]), textarea, select, button, [role=switch], [role=radio][tabindex='0']";

/**
 * Bring one setting into view, tint it for a moment and move focus to its
 * control. The row may not be on the page yet, so it is waited for. Returns
 * the cleanup, which stops waiting.
 */
export function revealSetting(id: string): () => void {
  let observer: MutationObserver | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const reveal = (row: HTMLElement) => {
    row.scrollIntoView({ block: "center" });
    row.querySelector<HTMLElement>(CONTROL)?.focus({ preventScroll: true });
    row.dataset.revealed = "";
    timer = setTimeout(() => delete row.dataset.revealed, REVEAL_MS);
  };

  const row = document.getElementById(id);
  if (row) reveal(row);
  else {
    const stop = () => observer?.disconnect();
    observer = new MutationObserver(() => {
      const found = document.getElementById(id);
      if (!found) return;
      stop();
      clearTimeout(timer);
      reveal(found);
    });
    observer.observe(document.getElementById("main-content") ?? document.body, { childList: true, subtree: true });
    timer = setTimeout(stop, WAIT_MS);
  }
  return () => {
    observer?.disconnect();
    clearTimeout(timer);
    const revealed = document.getElementById(id);
    if (revealed) delete revealed.dataset.revealed;
  };
}
