import { describe, expect, it } from "vitest";
import { internalPath } from "./internal-path";

describe("internalPath", () => {
  it.each([
    "/",
    "/join/abc",
    "/insights?range=30d&assistant=a1#costs",
    "/reviews/abc?t=token.sig",
    "/login?next=//example.com",
  ])("keeps the internal path %j", (path) => {
    expect(internalPath(path, "/fallback")).toBe(path);
  });

  it.each([
    "",
    "insights",
    "https://example.com/login",
    "javascript:alert(1)",
    "//example.com",
    "/\\example.com/login",
    "\\\\example.com",
    "/\t/example.com",
    "/\n\\example.com",
    "/.//example.com",
    "/a/..//example.com",
    "//[",
  ])("falls back for %j", (value) => {
    expect(internalPath(value, "/fallback")).toBe("/fallback");
  });
});
