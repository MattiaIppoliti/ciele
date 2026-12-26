import { afterEach, describe, expect, it, vi } from "vitest";
import { writeClipboard } from "./clipboard";

/** A page whose copy command answers `allowed`, recording what was selected. */
function stubPage(allowed: boolean) {
  const copied: string[] = [];
  const field = { style: {}, value: "", setAttribute: vi.fn(), select: vi.fn(), remove: vi.fn() };
  const focus = vi.fn();
  vi.stubGlobal("document", {
    activeElement: { closest: () => null, focus },
    body: { append: vi.fn() },
    createElement: () => field,
    execCommand: () => {
      if (allowed) copied.push(field.value);
      return allowed;
    },
  });
  return { copied, field, focus };
}

afterEach(() => vi.unstubAllGlobals());

describe("writeClipboard", () => {
  it("copies by selection where the page has no clipboard, and gives focus back", async () => {
    vi.stubGlobal("navigator", {});
    const page = stubPage(true);
    await writeClipboard("abc");
    expect(page.copied).toEqual(["abc"]);
    expect(page.field.remove).toHaveBeenCalledOnce();
    expect(page.focus).toHaveBeenCalledOnce();
  });

  it("copies by selection when the clipboard refuses", async () => {
    vi.stubGlobal("navigator", { clipboard: { writeText: () => Promise.reject(new Error("denied")) } });
    const page = stubPage(true);
    await writeClipboard("abc");
    expect(page.copied).toEqual(["abc"]);
  });

  it("rejects when neither way is allowed, and does not select after a write", async () => {
    vi.stubGlobal("navigator", {});
    stubPage(false);
    await expect(writeClipboard("abc")).rejects.toThrow();

    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const page = stubPage(true);
    await writeClipboard("abc");
    expect(writeText).toHaveBeenCalledWith("abc");
    expect(page.copied).toEqual([]);
  });
});
