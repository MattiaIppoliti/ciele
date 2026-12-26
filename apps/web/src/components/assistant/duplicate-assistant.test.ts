import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/actions", () => ({ duplicateAssistantAction: vi.fn() }));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { duplicateAssistantAction } from "@/app/actions";
import { registerNavigationGuard } from "@/components/ui/use-unsaved-changes";
import { toast } from "@/lib/toast";
import { duplicateAndOpenAssistant } from "./duplicate-assistant";

describe("duplicateAndOpenAssistant", () => {
  const duplicate = vi.mocked(duplicateAssistantAction);
  const open = vi.fn();
  let release: (() => void) | undefined;
  let work: Promise<void> | undefined;
  const run = () => duplicateAndOpenAssistant("as_1", { start: (fn) => { work = fn(); }, open });

  beforeEach(() => {
    vi.clearAllMocks();
    work = undefined;
    duplicate.mockResolvedValue({ id: "as_2", title: "Campus helper (copy)" } as never);
  });
  afterEach(() => {
    release?.();
    release = undefined;
  });

  it("copies and opens the copy when nothing is unsaved", async () => {
    run();
    await work;
    expect(duplicate).toHaveBeenCalledExactlyOnceWith("as_1");
    expect(open).toHaveBeenCalledExactlyOnceWith("/assistants/as_2");
  });

  it("asks about unsaved edits before a copy exists", async () => {
    let discard: (() => void) | undefined;
    release = registerNavigationGuard((go) => { discard = go; });

    run();
    // The question is on screen; keeping the edits must leave nothing behind.
    expect(discard).toBeDefined();
    expect(duplicate).not.toHaveBeenCalled();

    discard?.();
    await work;
    expect(duplicate).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledExactlyOnceWith("/assistants/as_2");
  });

  it("stays on the page when the copy fails", async () => {
    duplicate.mockRejectedValue(new Error("boom"));
    run();
    await work;
    expect(open).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledOnce();
  });
});
