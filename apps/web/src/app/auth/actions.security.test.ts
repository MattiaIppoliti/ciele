import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({
  signInWithPassword: vi.fn(),
  signUp: vi.fn(),
  resetPasswordForEmail: vi.fn(),
  updateUser: vi.fn(),
  getUser: vi.fn(),
  signOut: vi.fn(),
}));
const requestHeaders = vi.hoisted(() => ({ value: new Headers() }));
const jar = vi.hoisted(() => ({ marker: undefined as string | undefined, delete: vi.fn() }));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ auth }),
}));
vi.mock("next/headers", () => ({
  headers: async () => requestHeaders.value,
  cookies: async () => ({
    get: (name: string) =>
      name === "ciele_password_reset" && jar.marker ? { name, value: jar.marker } : undefined,
    delete: jar.delete,
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));

import {
  requestPasswordResetAction,
  signInWithPasswordAction,
  signUpAction,
  updatePasswordAction,
} from "./actions";
import { EMPTY_AUTH_FORM_STATE } from "./form-state";

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) data.set(name, value);
  return data;
}

let caller = 0;
beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  // A new caller per test, so the per-address budget never carries over.
  requestHeaders.value = new Headers({ host: "ciele.app", "x-forwarded-for": `198.51.100.${++caller}` });
  auth.signOut.mockResolvedValue({ error: null });
  jar.marker = undefined;
});

describe("password recovery request", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const ask = async (email: string, next = "") => {
    const answer = requestPasswordResetAction(EMPTY_AUTH_FORM_STATE, form({ email, next }));
    await vi.advanceTimersByTimeAsync(1500);
    return answer;
  };

  it("answers no sooner for an address the auth service does not know", async () => {
    // The auth service returns at once for an unknown address.
    auth.resetPasswordForEmail.mockResolvedValue({ data: {}, error: null });
    let answered = false;
    const answer = requestPasswordResetAction(
      EMPTY_AUTH_FORM_STATE,
      form({ email: "nobody@school.example" })
    ).then(() => {
      answered = true;
    });
    await vi.advanceTimersByTimeAsync(1400);
    expect(auth.resetPasswordForEmail).toHaveBeenCalled();
    expect(answered).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    await answer;
    expect(answered).toBe(true);
  });

  it("carries an invitation through the link, and nothing off this site", async () => {
    auth.resetPasswordForEmail.mockResolvedValue({ data: {}, error: null });
    await ask("ada@school.example", "/join/abc");
    expect(auth.resetPasswordForEmail).toHaveBeenLastCalledWith("ada@school.example", {
      redirectTo: `https://ciele.app/auth/confirm?next=${encodeURIComponent("/auth/reset?next=%2Fjoin%2Fabc")}`,
    });
    await ask("ada@school.example", "https://evil.example");
    expect(auth.resetPasswordForEmail).toHaveBeenLastCalledWith("ada@school.example", {
      redirectTo: "https://ciele.app/auth/confirm?next=%2Fauth%2Freset",
    });
  });

  it("answers the same for a known address, an unknown one and a failed send", async () => {
    auth.resetPasswordForEmail.mockResolvedValueOnce({ data: {}, error: null });
    const known = await ask("ada@school.example");

    auth.resetPasswordForEmail.mockResolvedValueOnce({
      data: null,
      error: { code: "over_email_send_rate_limit", message: "only once every 60 seconds" },
    });
    const limitedByService = await ask("ada@school.example");

    auth.resetPasswordForEmail.mockResolvedValueOnce({
      data: null,
      error: { code: "user_not_found", message: "User not found" },
    });
    const unknown = await ask("nobody@school.example");

    auth.resetPasswordForEmail.mockRejectedValueOnce(new Error("fetch failed"));
    const failed = await ask("ada@school.example");

    expect(known.error).toBeNull();
    expect(known.notice).toMatch(/^If an account exists/);
    expect(limitedByService).toEqual(known);
    expect(unknown).toEqual(known);
    expect(failed).toEqual(known);
  });

  it("mails a link to this site's confirm route and nowhere else", async () => {
    auth.resetPasswordForEmail.mockResolvedValue({ data: {}, error: null });
    await ask("Ada@School.Example");
    expect(auth.resetPasswordForEmail).toHaveBeenCalledWith("ada@school.example", {
      redirectTo: "https://ciele.app/auth/confirm?next=%2Fauth%2Freset",
    });

    requestHeaders.value = new Headers({ host: "evil.example", "x-forwarded-for": "203.0.113.9" });
    await ask("ada@school.example");
    expect(auth.resetPasswordForEmail).toHaveBeenLastCalledWith("ada@school.example", {
      redirectTo: undefined,
    });
  });

  it("stops a flood from one caller without asking the auth service", async () => {
    auth.resetPasswordForEmail.mockResolvedValue({ data: {}, error: null });
    for (let i = 0; i < 5; i++) await ask(`person${i}@school.example`);
    const sixth = await ask("person6@school.example");
    expect(sixth.error).toMatch(/Too many requests/);
    expect(auth.resetPasswordForEmail).toHaveBeenCalledTimes(5);
  });
});

describe("account creation without an invitation", () => {
  const create = (values: Record<string, string>) =>
    signUpAction(EMPTY_AUTH_FORM_STATE, form(values));
  const input = { email: "ada@school.example", password: "correct horse" };

  it("is refused on the hosted product before the auth service is asked", async () => {
    const result = await create(input);
    expect(result.error).toMatch(/Account creation is closed/);
    expect(auth.signUp).not.toHaveBeenCalled();
  });

  it("is refused on a self-hosted install whose operator closed it", async () => {
    vi.stubEnv("CIELE_SELF_HOSTED", "1");
    vi.stubEnv("DISABLE_SIGNUP", "true");
    expect((await create(input)).error).toMatch(/Account creation is closed/);
    expect(auth.signUp).not.toHaveBeenCalled();
  });

  it("creates the account on a self-hosted install and stays on this site", async () => {
    vi.stubEnv("CIELE_SELF_HOSTED", "1");
    auth.signUp.mockResolvedValue({ data: { session: { access_token: "t" } }, error: null });
    await expect(create({ ...input, next: "https://evil.example/x" })).rejects.toThrow("REDIRECT:/assistants");
    await expect(create({ ...input, next: "/join/abc" })).rejects.toThrow("REDIRECT:/join/abc");
  });

  it("does not say that an address already has an account", async () => {
    vi.stubEnv("CIELE_SELF_HOSTED", "1");
    auth.signUp.mockResolvedValue({
      data: { session: null },
      error: { code: "user_already_exists", message: "User already registered" },
    });
    expect((await create(input)).error).not.toMatch(/already registered/i);
  });
});

describe("sign in", () => {
  it("resolves next on this site only", async () => {
    auth.signInWithPassword.mockResolvedValue({ data: { user: {} }, error: null });
    const go = (next: string) =>
      signInWithPasswordAction(EMPTY_AUTH_FORM_STATE, form({ email: "a@b.example", password: "x", next }));
    await expect(go("/join/abc?x=1")).rejects.toThrow("REDIRECT:/join/abc?x=1");
    await expect(go("https://evil.example")).rejects.toThrow("REDIRECT:/assistants");
    await expect(go("/\\evil.example")).rejects.toThrow("REDIRECT:/assistants");
  });
});

describe("set a new password", () => {
  const set = (password: string, confirm = password, next = "") =>
    updatePasswordAction(EMPTY_AUTH_FORM_STATE, form({ password, confirm, next }));

  it("needs the session a recovery link gives", async () => {
    auth.getUser.mockResolvedValue({ data: { user: null } });
    await expect(set("a new password")).rejects.toThrow(
      new Error("REDIRECT:/login/forgot?error=link")
    );
    await expect(set("a new password", "a new password", "/join/abc")).rejects.toThrow(
      new Error("REDIRECT:/login/forgot?error=link&next=%2Fjoin%2Fabc")
    );
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("checks the two entries before anything is changed", async () => {
    expect((await set("short")).error).toMatch(/at least 8/);
    expect((await set("a new password", "another password")).error).toMatch(/not the same/);
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("refuses a session that did not come from a followed link", async () => {
    auth.getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
    const notice = new Error("REDIRECT:/login/forgot?error=link");
    await expect(set("a new password")).rejects.toThrow(notice);
    // The marker another account left on this browser is not this one's.
    jar.marker = "u2";
    await expect(set("a new password")).rejects.toThrow(notice);
    expect(auth.updateUser).not.toHaveBeenCalled();
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it("changes the password once and signs the account out everywhere else", async () => {
    jar.marker = "u1";
    auth.getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
    auth.updateUser.mockResolvedValue({ data: {}, error: null });
    await expect(set("a new password")).rejects.toThrow("REDIRECT:/assistants");
    expect(auth.updateUser).toHaveBeenCalledWith({ password: "a new password" });
    expect(auth.signOut).toHaveBeenCalledWith({ scope: "others" });
    expect(jar.delete).toHaveBeenCalledWith({ name: "ciele_password_reset", path: "/auth/reset" });
  });

  it("continues to the invitation, and only on this site", async () => {
    jar.marker = "u1";
    auth.getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
    auth.updateUser.mockResolvedValue({ data: {}, error: null });
    await expect(set("a new password", "a new password", "/join/abc")).rejects.toThrow(
      new Error("REDIRECT:/join/abc")
    );
    await expect(set("a new password", "a new password", "//evil.example")).rejects.toThrow(
      new Error("REDIRECT:/assistants")
    );
  });

  it("reports a sign-out that failed, returned or thrown", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    jar.marker = "u1";
    auth.getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
    auth.updateUser.mockResolvedValue({ data: {}, error: null });
    auth.signOut.mockResolvedValueOnce({ error: { message: "service unavailable" } });
    await expect(set("a new password")).rejects.toThrow("REDIRECT:/assistants");
    auth.signOut.mockRejectedValueOnce(new Error("fetch failed"));
    await expect(set("a new password")).rejects.toThrow("REDIRECT:/assistants");
    expect(log).toHaveBeenCalledTimes(2);
    expect(log.mock.calls[0]?.[0]).toMatch(/not signed out/);
    log.mockRestore();
  });
});
