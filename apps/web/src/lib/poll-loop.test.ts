import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startPolling } from "./poll-loop";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("startPolling", () => {
  it("ticks at once, then after each delay the tick asks for, until null", async () => {
    const delays = [1_000, 5_000, null];
    const tick = vi.fn(async () => delays.shift() ?? null);
    startPolling(tick);
    expect(tick).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(tick).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(tick).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(tick).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(tick).toHaveBeenCalledTimes(3);
  });

  it("waits for the first tick when given a first delay", async () => {
    const tick = vi.fn(async () => null);
    startPolling(tick, 500);
    expect(tick).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    expect(tick).toHaveBeenCalledTimes(1);
  });

  it("starts nothing after a stop while waiting", async () => {
    const tick = vi.fn(async () => 1_000);
    const stop = startPolling(tick);
    await vi.advanceTimersByTimeAsync(0);
    stop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(tick).toHaveBeenCalledTimes(1);
  });

  it("tells a tick in flight that it stopped, and schedules nothing after it", async () => {
    let settle!: () => void;
    let seen!: AbortSignal;
    const tick = vi.fn(async (signal: AbortSignal) => {
      seen = signal;
      await new Promise<void>((resolve) => (settle = resolve));
      return 1_000;
    });
    const stop = startPolling(tick);
    stop();
    expect(seen.aborted).toBe(true);
    settle();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(tick).toHaveBeenCalledTimes(1);
  });

  it("never overlaps a slow tick with the next one", async () => {
    let running = 0;
    let most = 0;
    const stop = startPolling(async () => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      running--;
      return 10;
    });
    await vi.advanceTimersByTimeAsync(20_000);
    stop();
    expect(most).toBe(1);
  });
});
