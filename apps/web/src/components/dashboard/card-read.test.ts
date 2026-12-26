import { afterEach, expect, it, vi } from "vitest";
import { cardRead } from "./card-read";

afterEach(() => vi.restoreAllMocks());

it("keeps a failed read inside its card", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  expect(await cardRead("alerts", async () => 3)).toEqual({ value: 3 });
  expect(await cardRead("alerts", async () => Promise.reject(new Error("down")))).toEqual({ failed: true });
  expect(logged).toHaveBeenCalledOnce();
});

it("lets Next's own signals through, so a signed-out person still goes to sign in", async () => {
  const redirect = Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;replace;/login;307;" });
  await expect(cardRead("alerts", () => Promise.reject(redirect))).rejects.toBe(redirect);
});
