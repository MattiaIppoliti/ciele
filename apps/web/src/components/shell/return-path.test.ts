import { describe, expect, it } from "vitest";
import { safeReturnPath } from "./return-path";

describe("safeReturnPath", () => {
  it("keeps a console page with its query", () => {
    expect(safeReturnPath("/inbox?view=waiting")).toBe("/inbox?view=waiting");
    expect(safeReturnPath("/dashboard?navigation=home")).toBe("/dashboard");
  });

  it("refuses Settings itself and anything off this origin", () => {
    for (const path of [null, "", "/settings", "/settings/profile", "https://x.test/", "//x.test", "/\\x.test", "javascript:1"]) {
      expect(safeReturnPath(path), String(path)).toBeNull();
    }
  });
});
