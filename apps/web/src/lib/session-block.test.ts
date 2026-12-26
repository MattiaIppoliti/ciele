import { describe, expect, it } from "vitest";
import { isAuthCookie, sessionBlockOf, sessionBlockPath } from "./session-block";

describe("session block", () => {
  it("reads the three codes of the database gate and no other failure", () => {
    expect(sessionBlockOf({ code: "session_ended", message: "Sign-in is not complete" })).toBe("session_ended");
    expect(sessionBlockOf({ code: "two_factor" })).toBe("two_factor");
    expect(sessionBlockOf({ code: "two_factor_setup" })).toBe("two_factor_setup");
    for (const other of [{ code: "PGRST301" }, { code: "42501" }, new Error("two_factor"), null, undefined]) {
      expect(sessionBlockOf(other)).toBeNull();
    }
  });

  it("sends each block somewhere that can end it", () => {
    expect(sessionBlockPath("session_ended", "/inbox")).toBe("/auth/ended");
    expect(sessionBlockPath("two_factor")).toBe("/two-factor");
    expect(sessionBlockPath("two_factor_setup", "/inbox?a=1&b=2")).toBe("/two-factor?next=%2Finbox%3Fa%3D1%26b%3D2");
  });

  it("knows every cookie a session is kept in", () => {
    expect(["sb-abc-auth-token", "sb-abc-auth-token.0", "supabase-auth-token"].every(isAuthCookie)).toBe(true);
    expect(["sb-abc-auth-token-code-verifier", "active_org_id"].some(isAuthCookie)).toBe(false);
  });
});
