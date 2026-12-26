import { afterEach, describe, expect, it, vi } from "vitest";
import { setActiveFeedbackRuntime, type FeedbackRuntime } from "@agent-hub/ui/feedback";
import { feedbackForStatus, toast, toastMessage, undoAction } from "./toast";
import { TOAST_EVENT } from "./toast-events";

describe("feedbackForStatus", () => {
  it("marks outcomes and nothing else", () => {
    expect(feedbackForStatus("success")).toBe("success");
    expect(feedbackForStatus("error")).toBe("error");
    expect(feedbackForStatus("warning")).toBe("warning");
    expect(feedbackForStatus("info")).toBeNull();
  });
});

describe("toast", () => {
  const play = vi.fn();
  const runtime: FeedbackRuntime = { play, destroy: () => {} };

  afterEach(() => {
    play.mockClear();
    setActiveFeedbackRuntime(null);
  });

  it("sounds the outcome without any call site knowing", () => {
    setActiveFeedbackRuntime(runtime);
    toast.success("Published");
    toast.error("Upload failed");
    toast.info("Syncing");
    expect(play.mock.calls.map((c) => c[0])).toEqual(["success", "error"]);
  });

  it("does not require a mounted feedback provider or browser window", () => {
    expect(() => toast.success("Published")).not.toThrow();
    expect(play).not.toHaveBeenCalled();
  });
});

describe("a redacted Server Action error", () => {
  const REDACTED =
    "An error occurred in the Server Components render. The specific message is omitted in production builds to avoid leaking sensitive details. A digest property is included on this error instance which may provide additional details about the nature of the error.";

  afterEach(() => vi.unstubAllGlobals());

  function shown(run: () => void): string[] {
    const target = new EventTarget();
    const messages: string[] = [];
    target.addEventListener(TOAST_EVENT, (event) =>
      messages.push((event as CustomEvent<{ message: string }>).detail.message),
    );
    vi.stubGlobal("window", target);
    run();
    return messages;
  }

  it("never reaches a person as the framework's placeholder", () => {
    expect(toastMessage(REDACTED)).toBe("Something went wrong");
    expect(
      shown(() => {
        toast.error(REDACTED);
        toast.show({ message: REDACTED, state: "error" });
        toast.show(REDACTED);
      }),
    ).toEqual(["Something went wrong", "Something went wrong", "Something went wrong"]);
  });

  it("leaves every other message as written", () => {
    expect(shown(() => toast.error("A Role called Admin already exists"))).toEqual([
      "A Role called Admin already exists",
    ]);
  });
});

describe("undoAction (#1074)", () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("reverts once, however often Undo is pressed", async () => {
    const revert = vi.fn();
    const action = undoAction(revert, vi.fn());
    expect(action.label).toBe("Undo");
    action.run();
    action.run();
    await settle();
    expect(revert).toHaveBeenCalledTimes(1);
  });

  it("reports a refusal answered as { ok: false } instead of passing in silence", async () => {
    const onError = vi.fn();
    undoAction(async () => ({ ok: false, error: "This task was deleted" }), onError).run();
    await settle();
    expect(onError).toHaveBeenCalledWith("This task was deleted");
  });

  it("reports a thrown refusal", async () => {
    const onError = vi.fn();
    undoAction(() => {
      throw new Error("Offline");
    }, onError).run();
    await settle();
    expect(onError).toHaveBeenCalledWith("Offline");
  });

  it("stays quiet when the revert succeeded", async () => {
    const onError = vi.fn();
    undoAction(async () => ({ ok: true }), onError).run();
    await settle();
    expect(onError).not.toHaveBeenCalled();
  });
});
