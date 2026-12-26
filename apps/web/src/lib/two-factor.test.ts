import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** Supabase Auth's half of the second factor, played by `mfa`; the database's
 * half, played by `rpc`. The database itself is asked in
 * packages/db/src/testing/two-factor.security.test.ts. */
const h = vi.hoisted(() => ({
  mfa: { listFactors: vi.fn(), challengeAndVerify: vi.fn(), enroll: vi.fn(), unenroll: vi.fn() },
  refreshSession: vi.fn(),
  rpc: vi.fn(),
  recordAuditEntry: vi.fn(),
  sendEmail: vi.fn(),
}));

vi.mock("@/lib/authz", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ auth: { mfa: h.mfa, refreshSession: h.refreshSession } }),
}));
vi.mock("@/lib/supabase/service", () => ({
  isSupabaseServiceConfigured: () => true,
  createSupabaseServiceClient: () => ({
    rpc: h.rpc,
    from: () => ({ select: () => ({ eq: async () => ({ data: [{ organization_id: "o1" }, { organization_id: "o2" }] }) }) }),
  }),
}));
vi.mock("@/lib/widget-db", () => ({ getWidgetDb: () => ({ recordAuditEntry: h.recordAuditEntry, getOrganizationBrand: async () => null }) }));
vi.mock("@agent-hub/agent", () => ({ sendEmail: h.sendEmail, brandMemberEmail: (message: unknown) => message }));
vi.mock("@agent-hub/diagnostics", () => ({ reportError: vi.fn() }));

import { confirmEnrolment, redeemRecoveryCode, removeApp, resetMemberTwoFactor, startEnrolment, turnOff, verifyCode } from "./two-factor";

const WRONG = { error: { status: 422, code: "mfa_verification_failed" } };
const person = { userId: "u1", sessionId: "s1", email: "u1@example.com" };

/** The person's apps, by id. `right` is the one the code belongs to. */
function apps(ids: string[], { right, unverified = [] }: { right?: string; unverified?: string[] } = {}) {
  const verified = ids.map((id) => ({ id, status: "verified", friendly_name: "Authenticator app" }));
  const all = [...verified, ...unverified.map((id) => ({ id, status: "unverified" }))];
  h.mfa.listFactors.mockResolvedValue({ data: { all, totp: verified }, error: null });
  h.mfa.challengeAndVerify.mockImplementation(async ({ factorId }) => (factorId === right ? { error: null } : WRONG));
}

beforeEach(() => {
  vi.resetAllMocks();
  h.mfa.unenroll.mockResolvedValue({ error: null });
  h.rpc.mockResolvedValue({ data: null, error: null });
});

describe("verifyCode", () => {
  it("accepts a code from any of the person's apps, spaces and all", async () => {
    apps(["a", "b"], { right: "b" });
    await expect(verifyCode("123 456")).resolves.toBe("b");
    expect(h.mfa.challengeAndVerify).toHaveBeenLastCalledWith({ factorId: "b", code: "123456" });
  });

  it("refuses a wrong code, and does not ask Auth about something that is no code", async () => {
    apps(["a"]);
    await expect(verifyCode("123456")).rejects.toThrow("That code is not right");
    h.mfa.challengeAndVerify.mockClear();
    await expect(verifyCode("12345")).rejects.toThrow("That code is not right");
    expect(h.mfa.challengeAndVerify).not.toHaveBeenCalled();
  });

  it("stops at Auth's limit instead of trying the next app", async () => {
    apps(["a", "b"]);
    h.mfa.challengeAndVerify.mockResolvedValue({ error: { status: 429, code: "over_request_rate_limit" } });
    await expect(verifyCode("123456")).rejects.toThrow("Too many attempts");
    expect(h.mfa.challengeAndVerify).toHaveBeenCalledTimes(1);
  });
});

describe("adding an app", () => {
  it("clears a half-finished one, takes a free name and escapes the QR code", async () => {
    apps(["a"], { unverified: ["stale"] });
    h.mfa.enroll.mockResolvedValue({
      data: { id: "new", totp: { qr_code: 'data:image/svg+xml;utf-8,<svg fill="#000"/>', secret: "KEY" } },
      error: null,
    });
    const enrolment = await startEnrolment();
    expect(h.mfa.unenroll.mock.calls).toEqual([[{ factorId: "stale" }]]);
    expect(h.mfa.enroll).toHaveBeenCalledWith(expect.objectContaining({ friendlyName: "Authenticator app 2" }));
    expect(enrolment).toEqual({ id: "new", key: "KEY", qr: "data:image/svg+xml;utf8,%3Csvg%20fill%3D%22%23000%22%2F%3E" });
  });

  it("gives ten codes with the first app and stores only their hashes", async () => {
    apps([], { right: "new" });
    const { codes } = await confirmEnrolment("u1", "new", "123456");
    expect(new Set(codes).size).toBe(10);
    for (const code of codes!) expect(code).toMatch(/^([A-Z2-7]{4}-){3}[A-Z2-7]{4}$/);
    const hashes = codes!.map((code) => createHash("sha256").update(code.replaceAll("-", "")).digest("hex"));
    expect(h.rpc).toHaveBeenCalledWith("replace_recovery_codes", { p_user: "u1", p_hashes: hashes });
  });

  it("keeps the codes a person already has when they add a second app", async () => {
    apps(["a"], { right: "new" });
    await expect(confirmEnrolment("u1", "new", "123456")).resolves.toEqual({ codes: null, codesFailed: false });
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("says that the app is on but the codes were not kept", async () => {
    apps([], { right: "new" });
    h.rpc.mockResolvedValue({ data: null, error: { message: "down" } });
    await expect(confirmEnrolment("u1", "new", "123456")).resolves.toEqual({ codes: null, codesFailed: true });
  });
});

describe("taking apps away", () => {
  it("removes an app only with a code from another one", async () => {
    apps(["a", "b"], { right: "a" });
    await expect(removeApp("a", "123456")).rejects.toThrow("That code is not right");
    expect(h.mfa.unenroll).not.toHaveBeenCalled();
    await removeApp("b", "123456");
    expect(h.mfa.unenroll).toHaveBeenCalledWith({ factorId: "b" });
  });

  it("does not remove the last one", async () => {
    apps(["a"], { right: "a" });
    await expect(removeApp("a", "123456")).rejects.toThrow("only app");
  });

  it("turns off nothing without a right code", async () => {
    apps(["a"]);
    await expect(turnOff("u1", person.email, "123456")).rejects.toThrow("That code is not right");
    expect(h.mfa.unenroll).not.toHaveBeenCalled();
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("turns off with the app in use last, then clears the codes and refreshes the sign-in", async () => {
    apps(["a", "b"], { right: "a" });
    await turnOff("u1", person.email, "123456");
    expect(h.mfa.unenroll.mock.calls).toEqual([[{ factorId: "b" }], [{ factorId: "a" }]]);
    expect(h.rpc).toHaveBeenCalledWith("clear_two_factor", { p_user: "u1" });
    expect(h.refreshSession).toHaveBeenCalled();
    expect(h.recordAuditEntry.mock.calls.map(([entry]) => entry.organizationId)).toEqual(["o1", "o2"]);
    expect(h.sendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: person.email }));
  });
});

describe("redeemRecoveryCode", () => {
  it("reads a code however it was typed, and keeps it out of the log and the email", async () => {
    h.rpc.mockResolvedValue({ data: true, error: null });
    await expect(redeemRecoveryCode(person, " abcd-efgh ijkl-mn23 ")).resolves.toBe(true);
    const p_hash = createHash("sha256").update("ABCDEFGHIJKLMN23").digest("hex");
    expect(h.rpc).toHaveBeenCalledWith("use_recovery_code", { p_user: "u1", p_hash, p_session: "s1" });
    const told = JSON.stringify([h.recordAuditEntry.mock.calls, h.sendEmail.mock.calls]).toLowerCase();
    expect(told).toContain("account.twofactor.recover");
    expect(told).not.toMatch(/abcd|efgh/);
  });

  it("tells nobody about a wrong one", async () => {
    h.rpc.mockResolvedValue({ data: false, error: null });
    await expect(redeemRecoveryCode(person, "ABCD")).resolves.toBe(false);
    expect(h.recordAuditEntry).not.toHaveBeenCalled();
    expect(h.sendEmail).not.toHaveBeenCalled();
  });

  it("still signs the person in when the log or the email fails", async () => {
    h.rpc.mockResolvedValue({ data: true, error: null });
    h.recordAuditEntry.mockRejectedValue(new Error("down"));
    await expect(redeemRecoveryCode(person, "ABCD")).resolves.toBe(true);
  });
});

describe("resetMemberTwoFactor", () => {
  const member = { userId: "u2", email: "u2@example.com" };

  it("tells the person, and only when something was reset", async () => {
    h.rpc.mockResolvedValue({ data: "elsewhere", error: null });
    await expect(resetMemberTwoFactor("o1", member)).resolves.toBe("elsewhere");
    expect(h.sendEmail).not.toHaveBeenCalled();
    h.rpc.mockResolvedValue({ data: "reset", error: null });
    await expect(resetMemberTwoFactor("o1", member)).resolves.toBe("reset");
    expect(h.rpc).toHaveBeenLastCalledWith("reset_member_two_factor", { p_organization: "o1", p_user: "u2" });
    expect(h.sendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: member.email }));
  });

  it("does not report a done reset as failed because the email was not sent", async () => {
    h.rpc.mockResolvedValue({ data: "reset", error: null });
    h.sendEmail.mockRejectedValue(new Error("down"));
    await expect(resetMemberTwoFactor("o1", member)).resolves.toBe("reset");
  });
});
