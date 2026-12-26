import { describe, expect, it, vi } from "vitest";
import {
  createMotionPauseStore,
  MOTION_PAUSE_KEY,
  motionControlLabel,
} from "./motion-pause";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
}

describe("the motion pause store", () => {
  it("starts playing on a new visit", () => {
    const store = createMotionPauseStore(() => memoryStorage());
    expect(store.isPaused()).toBe(false);
  });

  it("remembers a pause for the visit, so a reload opens paused", () => {
    const storage = memoryStorage();
    createMotionPauseStore(() => storage).setPaused(true);
    expect(storage.data.get(MOTION_PAUSE_KEY)).toBe("1");

    // A reload is a new module instance over the same session storage.
    expect(createMotionPauseStore(() => storage).isPaused()).toBe(true);
  });

  it("leaves nothing stored once the motion plays again", () => {
    const storage = memoryStorage({ [MOTION_PAUSE_KEY]: "1" });
    const store = createMotionPauseStore(() => storage);
    store.setPaused(false);
    expect(store.isPaused()).toBe(false);
    expect(storage.data.has(MOTION_PAUSE_KEY)).toBe(false);
  });

  it("tells its subscribers once per change, and not when nothing changed", () => {
    const store = createMotionPauseStore(() => memoryStorage());
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);

    store.setPaused(true);
    store.setPaused(true);
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    store.setPaused(false);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("still pauses for the page when storage is blocked", () => {
    const store = createMotionPauseStore(() => {
      throw new Error("storage is blocked");
    });
    expect(store.isPaused()).toBe(false);
    store.setPaused(true);
    expect(store.isPaused()).toBe(true);
  });

  it("still pauses when storage refuses the write", () => {
    const store = createMotionPauseStore(() => ({
      getItem: () => null,
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {},
    }));
    store.setPaused(true);
    expect(store.isPaused()).toBe(true);
  });

  it("works with no storage at all, as on the server", () => {
    const store = createMotionPauseStore(() => null);
    expect(store.isPaused()).toBe(false);
  });
});

describe("motionControlLabel", () => {
  it("names the action the control will take", () => {
    expect(motionControlLabel(false)).toBe("Pause animations");
    expect(motionControlLabel(true)).toBe("Play animations");
  });
});
