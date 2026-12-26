import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const auth = vi.hoisted(() => ({
  exchangeCodeForSession: vi.fn(),
  verifyOtp: vi.fn(),
}));

const jar = vi.hoisted(() => ({ set: vi.fn() }));

vi.mock("next/headers", () => ({ cookies: async () => jar }));
vi.mock("@agent-hub/db", () => ({ isSupabaseConfigured: () => true }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ auth }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));

import { GET } from "./route";

const follow = (query: string) =>
  GET(new NextRequest(`https://ciele.test/auth/confirm?${query}`));

beforeEach(() => {
  vi.clearAllMocks();
  auth.exchangeCodeForSession.mockResolvedValue({ data: { session: {}, user: { id: "u1" } }, error: null });
  auth.verifyOtp.mockResolvedValue({ data: { session: {}, user: { id: "u1" } }, error: null });
});

describe("/auth/confirm", () => {
  it("never leaves this site, whatever next or redirect_to says", async () => {
    await expect(follow("code=c&next=https%3A%2F%2Fevil.example")).rejects.toThrow("REDIRECT:/");
    await expect(follow("code=c&next=%2F%5Cevil.example")).rejects.toThrow("REDIRECT:/");
    await expect(
      follow("token=t&type=signup&redirect_to=https%3A%2F%2Fevil.example%2Fx")
    ).rejects.toThrow("REDIRECT:/");
  });

  it("returns to the page that asked, on this site", async () => {
    await expect(follow("code=c&next=%2Fjoin%2Fabc")).rejects.toThrow("REDIRECT:/join/abc");
    await expect(
      follow(
        "token=t&type=signup&redirect_to=" +
          encodeURIComponent("https://ciele.test/auth/confirm?next=/onboarding")
      )
    ).rejects.toThrow("REDIRECT:/onboarding");
  });

  it("always ends a recovery on the reset page", async () => {
    await expect(follow("token=t&type=recovery&next=%2Fsettings%2Fmembers")).rejects.toThrow(
      "REDIRECT:/auth/reset"
    );
    expect(auth.verifyOtp).toHaveBeenCalledWith({ token_hash: "t", type: "recovery" });

    auth.exchangeCodeForSession.mockResolvedValue({
      data: { session: {}, user: { id: "u1" }, redirectType: "recovery" },
      error: null,
    });
    await expect(follow("code=c&next=%2F")).rejects.toThrow("REDIRECT:/auth/reset");
  });

  it("opens the reset page for a followed link only, and for its own account", async () => {
    await expect(follow("token=t&type=recovery")).rejects.toThrow("REDIRECT:/auth/reset");
    expect(jar.set).toHaveBeenCalledWith({
      name: "ciele_password_reset",
      value: "u1",
      path: "/auth/reset",
      httpOnly: true,
      sameSite: "lax",
      secure: true,
      maxAge: 1800,
    });

    jar.set.mockClear();
    await expect(follow("code=c&next=%2Fjoin%2Fabc")).rejects.toThrow("REDIRECT:/join/abc");
    auth.verifyOtp.mockResolvedValue({ data: null, error: { message: "expired" } });
    await expect(follow("token=t&type=recovery")).rejects.toThrow("REDIRECT:/login/forgot?error=link");
    expect(jar.set).not.toHaveBeenCalled();
  });

  it("takes an invited person to the password first, then back to the invitation", async () => {
    const reset = "/auth/reset?next=%2Fjoin%2Fabc";
    // The public sign-up path (PKCE code) and the self-hosted mail (token).
    await expect(follow(`code=c&next=${encodeURIComponent(reset)}`)).rejects.toThrow(
      `REDIRECT:${reset}`
    );
    expect(jar.set).toHaveBeenCalledTimes(1);
    const carried = `https://ciele.test/auth/confirm?next=${encodeURIComponent(reset)}`;
    await expect(
      follow(`token=t&type=recovery&redirect_to=${encodeURIComponent(carried)}`)
    ).rejects.toThrow(`REDIRECT:${reset}`);
  });

  it("reads the token_hash link shape an email template can use", async () => {
    await expect(follow("token_hash=h&type=signup&next=%2Fjoin%2Fabc")).rejects.toThrow(
      "REDIRECT:/join/abc"
    );
    expect(auth.verifyOtp).toHaveBeenCalledWith({ token_hash: "h", type: "signup" });
  });

  it("keeps the invitation when the link does not verify", async () => {
    auth.exchangeCodeForSession.mockResolvedValue({ data: null, error: { message: "bad" } });
    const kept = "&next=%2Fjoin%2Fabc";
    await expect(follow("code=c&next=%2Fjoin%2Fabc")).rejects.toThrow(
      new Error(`REDIRECT:/login?error=link${kept}`)
    );
    await expect(
      follow(`code=c&next=${encodeURIComponent("/auth/reset?next=%2Fjoin%2Fabc")}`)
    ).rejects.toThrow(new Error(`REDIRECT:/login/forgot?error=link${kept}`));
    await expect(follow("code=c&next=https%3A%2F%2Fevil.example")).rejects.toThrow(
      new Error("REDIRECT:/login?error=link")
    );
  });

  it("signs nobody in for a link that does not verify", async () => {
    auth.exchangeCodeForSession.mockResolvedValue({ data: null, error: { message: "bad" } });
    await expect(follow("code=c&next=%2F")).rejects.toThrow("REDIRECT:/login?error=link");
    await expect(follow("code=c&next=%2Fauth%2Freset")).rejects.toThrow(
      "REDIRECT:/login/forgot?error=link"
    );
    auth.verifyOtp.mockResolvedValue({ data: null, error: { message: "expired" } });
    await expect(follow("token=t&type=recovery")).rejects.toThrow(
      "REDIRECT:/login/forgot?error=link"
    );
  });

  it("verifies nothing for a link with no token or an unknown type", async () => {
    await expect(follow("next=%2F")).rejects.toThrow("REDIRECT:/login?error=link");
    await expect(follow("token=t&type=sms")).rejects.toThrow("REDIRECT:/login?error=link");
    expect(auth.verifyOtp).not.toHaveBeenCalled();
    expect(auth.exchangeCodeForSession).not.toHaveBeenCalled();
  });
});
