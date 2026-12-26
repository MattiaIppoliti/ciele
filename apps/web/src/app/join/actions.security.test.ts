import { beforeEach, describe, expect, it, vi } from "vitest";
import type { InvitePreview } from "@agent-hub/core";

const auth = vi.hoisted(() => ({
  signUp: vi.fn(),
  signInWithPassword: vi.fn(),
  signOut: vi.fn(async () => ({ error: null })),
  resetPasswordForEmail: vi.fn(),
}));
const admin = vi.hoisted(() => ({
  createUser: vi.fn(),
  getUserById: vi.fn(),
  updateUserById: vi.fn(),
}));
const profiles = vi.hoisted(() => ({ rows: [] as Array<{ id: string }> }));
const db = vi.hoisted(() => ({
  previewInvite: vi.fn(),
  acceptInvite: vi.fn(),
  listMembers: vi.fn(async () => [{ userId: "u1", role: "editor" }]),
}));
const audit = vi.hoisted(() => ({ recordAuditOutcome: vi.fn(async () => undefined) }));
const state = vi.hoisted(() => ({
  headers: new Headers(),
  serviceConfigured: true,
  session: null as null | { userId: string; email: string; demo: boolean },
  cookies: [] as Array<{ name: string; value: string }>,
}));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ auth }),
}));
vi.mock("@/lib/supabase/service", () => ({
  isSupabaseServiceConfigured: () => state.serviceConfigured,
  createSupabaseServiceClient: () => ({
    auth: { admin },
    from: () => ({
      select: () => ({ eq: () => ({ limit: async () => ({ data: profiles.rows, error: null }) }) }),
    }),
  }),
}));
vi.mock("@/lib/data", () => ({ getDb: async () => db }));
vi.mock("@ciele/ops", () => audit);
vi.mock("@/lib/auth", () => ({
  ACTIVE_ORG_COOKIE: "active_org_id",
  getSession: async () => state.session,
}));
vi.mock("next/headers", () => ({
  headers: async () => state.headers,
  cookies: async () => ({
    get: () => undefined,
    set: (name: string, value: string) => state.cookies.push({ name, value }),
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));

import { EMPTY_AUTH_FORM_STATE } from "@/app/auth/form-state";
import { acceptInviteAction, createInvitedAccountAction } from "./actions";

const TOKEN = "invite-link-for-tests";
const preview = (over: Partial<InvitePreview> = {}): InvitePreview => ({
  organizationName: "Northfield College",
  email: "ada@northfield.example",
  roleName: "Editor",
  expiresAt: "2027-01-02T10:00:00.000Z",
  expired: false,
  ...over,
});

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) data.set(name, value);
  return data;
}
const create = (values: Record<string, string> = {}) =>
  createInvitedAccountAction(
    EMPTY_AUTH_FORM_STATE,
    form({ token: TOKEN, password: "correct horse", ...values })
  );

const DISABLED = { code: "signup_disabled", message: "Signups not allowed for this instance" };

let caller = 0;
beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  state.headers = new Headers({ host: "ciele.app", "x-forwarded-for": `198.51.100.${++caller}` });
  state.serviceConfigured = true;
  state.session = null;
  state.cookies = [];
  profiles.rows = [];
  auth.resetPasswordForEmail.mockResolvedValue({ data: {}, error: null });
  db.previewInvite.mockResolvedValue(preview());
});

describe("creating the account an invitation is waiting for", () => {
  it("creates nothing for an unknown, used or malformed link", async () => {
    db.previewInvite.mockResolvedValue(null);
    expect((await create()).error).toMatch(/not valid/);
    expect((await create({ token: "../login" })).error).toMatch(/not valid/);
    expect(auth.signUp).not.toHaveBeenCalled();
    expect(admin.createUser).not.toHaveBeenCalled();
  });

  it("creates nothing for an expired invitation", async () => {
    db.previewInvite.mockResolvedValue(preview({ expired: true }));
    expect((await create()).error).toMatch(/expired/);
    expect(auth.signUp).not.toHaveBeenCalled();
    expect(admin.createUser).not.toHaveBeenCalled();
  });

  /** What the caller typed must appear in no call that writes a password. */
  const typed = "correct horse";
  const MAILED = {
    redirectTo: `https://ciele.app/auth/confirm?next=${encodeURIComponent(
      `/auth/reset?next=${encodeURIComponent(`/join/${TOKEN}`)}`
    )}`,
  };

  describe("for an address, where a mailbox can be proven", () => {
    it("mails the invited address and never takes the password on the form", async () => {
      admin.createUser.mockResolvedValue({ data: { user: { id: "u1" } }, error: null });

      const result = await create({ email: "eve@elsewhere.example" });

      expect(result.error).toBeNull();
      expect(result.notice).toMatch(/sent a message to ada@northfield\.example/);
      expect(admin.createUser).toHaveBeenCalledWith({
        email: "ada@northfield.example",
        password: expect.any(String),
        email_confirm: false,
      });
      expect(admin.createUser.mock.calls[0]?.[0].password).not.toBe(typed);
      expect(auth.resetPasswordForEmail).toHaveBeenCalledWith("ada@northfield.example", MAILED);
      expect(auth.signUp).not.toHaveBeenCalled();
      expect(auth.signInWithPassword).not.toHaveBeenCalled();
    });

    it("does the same through public sign-up where there is no service role", async () => {
      state.serviceConfigured = false;
      auth.signUp.mockResolvedValue({ data: { session: null }, error: null });

      expect((await create()).notice).toMatch(/sent a message/);
      const [input] = auth.signUp.mock.calls[0]!;
      expect(input).toMatchObject({
        email: "ada@northfield.example",
        options: { emailRedirectTo: MAILED.redirectTo },
      });
      expect(input.password).not.toBe(typed);

      // A service that signs the caller in without a message proved nothing.
      auth.signUp.mockResolvedValue({ data: { session: { access_token: "t" } }, error: null });
      expect((await create()).notice).toMatch(/sent a message/);
      expect(auth.signOut).toHaveBeenCalledWith({ scope: "local" });
      expect(auth.resetPasswordForEmail).toHaveBeenCalledWith("ada@northfield.example", MAILED);
    });

    it("is what a self-hosted install that requires confirmation does too", async () => {
      vi.stubEnv("CIELE_SELF_HOSTED", "1");
      vi.stubEnv("MAILER_AUTOCONFIRM", "false");
      vi.stubEnv("DISABLE_SIGNUP", "true");
      vi.stubEnv("PUBLIC_URL", "https://ciele.app");
      admin.createUser.mockResolvedValue({ data: { user: { id: "u1" } }, error: null });

      expect((await create()).notice).toMatch(/sent a message/);
      expect(admin.createUser).toHaveBeenCalledWith(expect.objectContaining({ email_confirm: false }));
      expect(auth.signInWithPassword).not.toHaveBeenCalled();
    });

    describe("when the account already exists", () => {
      beforeEach(() => {
        admin.createUser.mockResolvedValue({
          data: { user: null },
          error: { code: "email_exists", message: "A user with this email address has already been registered" },
        });
        admin.updateUserById.mockResolvedValue({ data: {}, error: null });
        // A Member can write any address on their own profile row.
        profiles.rows = [{ id: "someone-else" }, { id: "u1" }];
      });
      const existing = (confirmedAt: string | undefined) =>
        admin.getUserById.mockImplementation(async (id: string) => ({
          data: {
            user:
              id === "u1"
                ? { id, email: "ada@northfield.example", email_confirmed_at: confirmedAt }
                : { id, email: "eve@elsewhere.example" },
          },
        }));

      it("leaves a confirmed account's password alone and answers the same", async () => {
        existing("2026-12-01T00:00:00Z");
        const result = await create();
        expect(result.notice).toMatch(/sent a message/);
        expect(admin.updateUserById).not.toHaveBeenCalled();
      });

      it("drops the password of an account nobody confirmed", async () => {
        existing(undefined);
        expect((await create()).notice).toMatch(/sent a message/);
        expect(admin.updateUserById).toHaveBeenCalledTimes(1);
        const [id, patch] = admin.updateUserById.mock.calls[0]!;
        expect(id).toBe("u1");
        expect(patch.password).not.toBe(typed);
      });

      it("sends nothing when that password could not be dropped", async () => {
        existing(undefined);
        admin.updateUserById.mockResolvedValue({ data: null, error: { message: "unavailable" } });
        expect((await create()).error).toMatch(/not sent/);
        expect(auth.resetPasswordForEmail).not.toHaveBeenCalled();
      });
    });

    it("says so when the message could not be sent", async () => {
      const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
      admin.createUser.mockResolvedValue({ data: { user: { id: "u1" } }, error: null });
      auth.resetPasswordForEmail.mockResolvedValue({ data: null, error: { message: "smtp" } });
      expect((await create()).error).toMatch(/not sent/);
      log.mockRestore();
    });
  });

  describe("on a self-hosted install that confirms accounts with no mail server", () => {
    beforeEach(() => {
      vi.stubEnv("CIELE_SELF_HOSTED", "1");
      vi.stubEnv("MAILER_AUTOCONFIRM", "true");
    });

    it("uses the invited address, whatever the form posts, and joins directly", async () => {
      auth.signUp.mockResolvedValue({ data: { session: { access_token: "t" } }, error: null });
      await expect(create({ email: "eve@elsewhere.example" })).rejects.toThrow(
        `REDIRECT:/join/${TOKEN}`
      );
      expect(auth.signUp).toHaveBeenCalledWith(
        expect.objectContaining({ email: "ada@northfield.example", password: typed })
      );
    });

    it("creates the invited account with public sign-up off", async () => {
      auth.signUp.mockResolvedValue({ data: { session: null }, error: DISABLED });
      admin.createUser.mockResolvedValue({ data: { user: { id: "u1" } }, error: null });
      auth.signInWithPassword.mockResolvedValue({ error: null });

      await expect(create()).rejects.toThrow(`REDIRECT:/join/${TOKEN}`);
      expect(admin.createUser).toHaveBeenCalledWith({
        email: "ada@northfield.example",
        password: typed,
        email_confirm: true,
      });
    });

    it("does not replace an account that already exists", async () => {
      auth.signUp.mockResolvedValue({ data: { session: null }, error: DISABLED });
      admin.createUser.mockResolvedValue({
        data: { user: null },
        error: { code: "email_exists", message: "A user with this email address has already been registered" },
      });
      const result = await create();
      expect(result.error).not.toMatch(/already been registered/);
      expect(result.error).toMatch(/log in/);
      expect(auth.signInWithPassword).not.toHaveBeenCalled();
    });
  });

  describe("for a link that names no address", () => {
    beforeEach(() => db.previewInvite.mockResolvedValue(preview({ email: "" })));

    it("asks for confirmation when the auth service wants one", async () => {
      auth.signUp.mockResolvedValue({ data: { session: null }, error: null });
      const result = await create({ email: "eve@elsewhere.example" });
      expect(result.error).toBeNull();
      expect(result.notice).toMatch(/confirmation link/);
      expect(auth.signUp).toHaveBeenCalledWith({
        email: "eve@elsewhere.example",
        password: typed,
        options: {
          emailRedirectTo: `https://ciele.app/auth/confirm?next=${encodeURIComponent(`/join/${TOKEN}`)}`,
        },
      });
    });

    it("never uses the service role", async () => {
      auth.signUp.mockResolvedValue({ data: { session: null }, error: DISABLED });
      const result = await create({ email: "eve@elsewhere.example" });
      expect(result.error).toMatch(/Account creation is closed/);
      expect(admin.createUser).not.toHaveBeenCalled();
    });
  });
});

describe("accepting an invitation", () => {
  const accept = (token = TOKEN) => acceptInviteAction(EMPTY_AUTH_FORM_STATE, form({ token }));

  it("sends a signed-out visitor to sign in and back", async () => {
    await expect(accept()).rejects.toThrow(
      `REDIRECT:/login?next=${encodeURIComponent(`/join/${TOKEN}`)}`
    );
    expect(db.acceptInvite).not.toHaveBeenCalled();
  });

  it("shows the database's refusal and joins nothing", async () => {
    state.session = { userId: "u1", email: "eve@elsewhere.example", demo: false };
    db.acceptInvite.mockRejectedValue(new Error("This invitation is for another email address"));
    expect(await accept()).toEqual({ error: "This invitation is for another email address." });
    expect(state.cookies).toEqual([]);
    expect(audit.recordAuditOutcome).not.toHaveBeenCalled();
  });

  it("opens the Organization that was joined", async () => {
    state.session = { userId: "u1", email: "ada@northfield.example", demo: false };
    db.acceptInvite.mockResolvedValue("org-1");
    await expect(accept()).rejects.toThrow("REDIRECT:/assistants");
    expect(state.cookies).toEqual([{ name: "active_org_id", value: "org-1" }]);
    expect(audit.recordAuditOutcome).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: "org-1", userId: "u1", role: "editor" }),
      expect.objectContaining({ operation: "invites.accept", outcome: "ok" }),
      { targetLabel: "ada@northfield.example" }
    );
  });
});
