import { afterEach, describe, expect, it, vi } from "vitest";
import { visitorId } from "./visitor-id";

afterEach(() => vi.unstubAllGlobals());

describe("visitorId", () => {
  it("mints one id per browser and keeps it", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    });
    const id = visitorId();
    expect(id).not.toBe("");
    expect(store.get("ciele-visitor")).toBe(id);
    expect(visitorId()).toBe(id);
  });

  it("keeps one id for the page where the browser refuses storage", () => {
    const refuse = () => {
      throw new DOMException("denied", "SecurityError");
    };
    vi.stubGlobal("localStorage", { getItem: refuse, setItem: refuse });
    const id = visitorId();
    expect(id).not.toBe("");
    expect(visitorId()).toBe(id);
  });
});
