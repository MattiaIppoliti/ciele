import { describe, expect, it } from "vitest";
import { applicationRetryAfterMs } from "./application-provider-http";

describe("applicationRetryAfterMs", () => {
  it.each([
    [{ "retry-after": "7" }, 7_000],
    [{ "retry-after": "0" }, 0],
    // A provider that names no delay must not be asked again at once.
    [{}, 60_000],
    [{ "retry-after": "soon" }, 60_000],
  ])("reads %o as %i ms", (headers, expected) => {
    expect(applicationRetryAfterMs(new Headers(headers as Record<string, string>))).toBe(expected);
  });
});
