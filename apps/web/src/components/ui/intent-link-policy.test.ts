import { describe, expect, it } from "vitest";
import { warmHref } from "./intent-link-policy";

describe("warmHref", () => {
  it("fetches a page of this app", () => {
    expect(warmHref("/inbox", "/")).toBe("/inbox");
    expect(warmHref("/library/websites?q=a", "/library/websites")).toBe("/library/websites?q=a");
  });

  it("asks for nothing the click could not use", () => {
    expect(warmHref("/inbox", "/inbox")).toBeNull();
    expect(warmHref("/inbox", "/", "_blank")).toBeNull();
    expect(warmHref("https://example.com/", "/")).toBeNull();
    expect(warmHref("//example.com/", "/")).toBeNull();
    expect(warmHref("#section", "/")).toBeNull();
    expect(warmHref({ pathname: "/inbox" }, "/")).toBeNull();
  });
});
