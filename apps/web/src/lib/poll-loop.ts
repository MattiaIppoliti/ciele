/**
 * One poll loop: run a tick, wait as long as it says, run it again.
 *
 * A tick answers the delay before the next one in milliseconds, or null when
 * there is nothing left to follow. The next tick is scheduled only after the
 * current one settles, so a slow read never overlaps itself, and once stopped
 * no tick starts. A tick that was awaiting something when the loop stopped
 * learns it from `signal`, and must check it before it touches state.
 *
 * Framework-free: an effect returns the stop function as its cleanup.
 */
export type PollTick = (signal: AbortSignal) => Promise<number | null>;

export function startPolling(tick: PollTick, firstDelayMs?: number): () => void {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = async () => {
    const delay = await tick(controller.signal);
    if (delay !== null && !controller.signal.aborted) timer = setTimeout(run, delay);
  };
  if (firstDelayMs === undefined) void run();
  else timer = setTimeout(run, firstDelayMs);
  return () => {
    controller.abort();
    clearTimeout(timer);
  };
}
