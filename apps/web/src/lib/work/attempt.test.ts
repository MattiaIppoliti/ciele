import { describe, expect, it } from "vitest";
import { REQUEST_FAILED, attempt } from "./attempt";

describe("attempt", () => {
  it("hands an answer back untouched, refusal or not", async () => {
    await expect(attempt(async () => ({ ok: true as const, id: "t1" }))).resolves.toEqual({ ok: true, id: "t1" });
    await expect(attempt(async () => ({ ok: false as const, error: "Not allowed" }))).resolves.toEqual({
      ok: false,
      error: "Not allowed",
    });
  });

  it("turns a request that never answered into a refusal the caller can show", async () => {
    await expect(
      attempt(async (): Promise<{ ok: true }> => {
        throw new TypeError("Failed to fetch");
      })
    ).resolves.toEqual({ ok: false, error: REQUEST_FAILED });
    // A production server error carries a digest that is a hash, not a signal.
    await expect(
      attempt(async (): Promise<{ ok: true }> => {
        throw Object.assign(new Error("An error occurred in the Server Components render."), { digest: "2841907166" });
      })
    ).resolves.toEqual({ ok: false, error: REQUEST_FAILED });
  });

  it("lets a redirect and a stale bundle travel on", async () => {
    const redirect = Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;replace;/login;307;" });
    await expect(attempt(async (): Promise<{ ok: true }> => Promise.reject(redirect))).rejects.toBe(redirect);
    const stale = Object.assign(new Error("Loading chunk 12 failed"), { name: "ChunkLoadError" });
    await expect(attempt(async (): Promise<{ ok: true }> => Promise.reject(stale))).rejects.toBe(stale);
  });
});
