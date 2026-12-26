import { afterEach, describe, expect, it, vi } from "vitest";
import { createScrollMemory, restoreScroll } from "./marketing-scroll";

describe("createScrollMemory", () => {
  it("gives a position back only after Back or Forward", () => {
    const memory = createScrollMemory();
    memory.save("/pricing", 1200);
    expect(memory.take("/pricing")).toBeNull();
    memory.markPopped("/pricing");
    expect(memory.take("/pricing")).toBe(1200);
    // Spent: following a link to the same page later opens it at the top.
    expect(memory.take("/pricing")).toBeNull();
  });

  it("forgets a pop that landed on another page", () => {
    const memory = createScrollMemory();
    memory.save("/pricing", 1200);
    memory.markPopped("/login");
    expect(memory.take("/pricing")).toBeNull();
    memory.markPopped("/security");
    expect(memory.take("/security")).toBeNull();
  });
});

describe("restoreScroll", () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubFrames() {
    const queue: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => queue.push(callback));
    vi.stubGlobal("cancelAnimationFrame", () => queue.splice(0));
    return { tick: () => queue.shift()?.(0), pending: () => queue.length };
  }

  it("waits until the page is tall enough", () => {
    const frames = stubFrames();
    const scroller = { scrollTop: 0, scrollHeight: 900, clientHeight: 800 };
    restoreScroll(scroller, 1200);
    expect(scroller.scrollTop).toBe(0);
    scroller.scrollHeight = 5000;
    frames.tick();
    expect(scroller.scrollTop).toBe(1200);
    expect(frames.pending()).toBe(0);
  });

  it("stops when cancelled, and gives up on a page that never grows", () => {
    const frames = stubFrames();
    const scroller = { scrollTop: 0, scrollHeight: 900, clientHeight: 800 };
    restoreScroll(scroller, 1200)();
    expect(frames.pending()).toBe(0);
    restoreScroll(scroller, 1200);
    for (let i = 0; i < 500; i++) frames.tick();
    expect(frames.pending()).toBe(0);
    expect(scroller.scrollTop).toBe(0);
  });
});
