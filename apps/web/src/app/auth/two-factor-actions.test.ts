import { beforeEach, describe, expect, it, vi } from "vitest";

/** Who may do what with an unfinished sign-in. */
const h = vi.hoisted(() => ({
  state: vi.fn(),
  signOut: vi.fn(),
  lib: {
    startEnrolment: vi.fn(), confirmEnrolment: vi.fn(), createRecoveryCodes: vi.fn(), readAccountSecurity: vi.fn(),
    redeemRecoveryCode: vi.fn(), removeApp: vi.fn(), turnOff: vi.fn(), verifyCode: vi.fn(),
  },
}));
const redirected = (path: string) => `REDIRECT ${path}`;

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`REDIRECT ${path}`);
  },
}));
vi.mock("@/lib/auth", () => ({
  getSessionState: h.state,
  getSession: async () => {
    const state = await h.state();
    return state.status === "active" ? state.session : null;
  },
}));
vi.mock("@/lib/data", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/two-factor", () => h.lib);
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({ auth: { signOut: h.signOut } }) }));

import {
  confirmEnrolmentAction,
  createRecoveryCodesAction,
  endOtherSessionsAction,
  leaveSignInAction,
  redeemRecoveryCodeAction,
  removeAppAction,
  startEnrolmentAction,
  turnOffTwoFactorAction,
  verifySignInAction,
} from "./two-factor-actions";

const active = (demo = false) => ({ status: "active", session: { userId: "u1", email: "u1@example.com", demo } });
const blocked = (block: string) => ({ status: "blocked", block, userId: "u1", sessionId: "s1", email: "u1@example.com" });
const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) data.set(name, value);
  return data;
};

beforeEach(() => vi.resetAllMocks());

describe("with only the password", () => {
  beforeEach(() => h.state.mockResolvedValue(blocked("two_factor")));

  it("no app can be added, removed or turned off, and no codes can be made", async () => {
    for (const attempt of [
      () => startEnrolmentAction(),
      () => confirmEnrolmentAction("f", "123456"),
      () => createRecoveryCodesAction("123456"),
      () => removeAppAction("f", "123456"),
      () => turnOffTwoFactorAction("123456"),
      () => endOtherSessionsAction(),
    ]) {
      await expect(attempt()).rejects.toThrow(redirected("/two-factor"));
    }
    for (const call of Object.values(h.lib)) expect(call).not.toHaveBeenCalled();
    expect(h.signOut).not.toHaveBeenCalled();
  });

  it("signing out leaves the person's other devices alone", async () => {
    await expect(leaveSignInAction()).rejects.toThrow(redirected("/login"));
    expect(h.signOut).toHaveBeenCalledWith({ scope: "local" });
  });

  it("a right code goes where the person was going, and never off the site or back here", async () => {
    for (const [next, path] of [["/inbox?x=1", "/inbox?x=1"], ["//evil.example", "/assistants"], ["/two-factor?next=/a", "/assistants"], ["", "/assistants"]]) {
      await expect(verifySignInAction({ error: null }, form({ code: "123456", next }))).rejects.toThrow(redirected(path));
    }
  });

  it("a wrong code stays, with the reason", async () => {
    h.lib.verifyCode.mockRejectedValue(new Error("That code is not right."));
    await expect(verifySignInAction({ error: null }, form({ code: "000000" }))).resolves.toEqual({
      error: "That code is not right.",
    });
  });

  it("a wrong recovery code is refused", async () => {
    h.lib.redeemRecoveryCode.mockResolvedValue(false);
    await expect(redeemRecoveryCodeAction("ABCD")).rejects.toThrow("not right");
  });
});

it("lets a person an Organization is waiting for add their app, and nothing else", async () => {
  h.state.mockResolvedValue(blocked("two_factor_setup"));
  await startEnrolmentAction();
  await confirmEnrolmentAction("f", "123456");
  expect(h.lib.confirmEnrolment).toHaveBeenCalledWith("u1", "f", "123456");
  await expect(turnOffTwoFactorAction("123456")).rejects.toThrow(redirected("/two-factor"));
  await expect(redeemRecoveryCodeAction("ABCD")).rejects.toThrow("no longer need a code");
});

describe("signed in", () => {
  it("does not turn off what an Organization requires", async () => {
    h.state.mockResolvedValue(active());
    h.lib.readAccountSecurity.mockResolvedValue({ status: "ready", security: { requiredBy: ["Acme"] } });
    await expect(turnOffTwoFactorAction("123456")).rejects.toThrow("Acme requires two-factor sign-in.");
    expect(h.lib.turnOff).not.toHaveBeenCalled();
  });

  it("makes new codes only with a right code", async () => {
    h.state.mockResolvedValue(active());
    h.lib.verifyCode.mockRejectedValue(new Error("no"));
    await expect(createRecoveryCodesAction("000000")).rejects.toThrow("no");
    expect(h.lib.createRecoveryCodes).not.toHaveBeenCalled();
  });

  it("offers nothing in the demo", async () => {
    h.state.mockResolvedValue(active(true));
    await expect(startEnrolmentAction()).rejects.toThrow("Not available in the demo.");
    await expect(turnOffTwoFactorAction("123456")).rejects.toThrow("Not available in the demo.");
  });
});
