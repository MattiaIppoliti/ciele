import { describe, expect, it } from "vitest";
import {
  RECOVERY_NOTICE,
  RESET_PATH,
  authLinkOrigin,
  confirmDestination,
  confirmLink,
  continueLabel,
  emailLinkType,
  failedLinkPath,
  normalizeEmail,
  passwordProblem,
  resetPath,
  signUpProblem,
  signedInLoginDestination,
} from "./links";

const headers = (host: string) => new Headers({ host });

describe("authLinkOrigin", () => {
  it("names the hosted product from its own host", () => {
    expect(authLinkOrigin(headers("ciele.app"), {})).toBe("https://ciele.app");
  });

  it("never trusts an unknown Host header", () => {
    expect(authLinkOrigin(headers("evil.example"), {})).toBeNull();
  });

  it("uses the install's configured address instead of the Host header", () => {
    expect(
      authLinkOrigin(headers("evil.example"), { PUBLIC_URL: "https://ai.school.example/" }),
    ).toBe("https://ai.school.example");
  });

  it("refuses a configured value that is not a web origin", () => {
    expect(authLinkOrigin(headers("evil.example"), { PUBLIC_URL: "javascript:alert(1)" })).toBeNull();
    expect(authLinkOrigin(headers("evil.example"), { PUBLIC_URL: "not a url" })).toBeNull();
  });
});

describe("confirmLink", () => {
  it("is absent when the deployment cannot name itself", () => {
    expect(confirmLink(null, "/auth/reset")).toBeUndefined();
  });

  it("keeps the destination on this site", () => {
    expect(confirmLink("https://ciele.app", "/join/abc")).toBe(
      "https://ciele.app/auth/confirm?next=%2Fjoin%2Fabc",
    );
    expect(confirmLink("https://ciele.app", "https://evil.example")).toBe(
      "https://ciele.app/auth/confirm?next=%2F",
    );
  });
});

describe("confirmDestination", () => {
  it("resolves next on this site only", () => {
    const at = (next: string) => confirmDestination({ next, redirectTo: null, recovery: false });
    expect(at("/join/abc")).toBe("/join/abc");
    expect(at("https://evil.example/x")).toBe("/");
    expect(at("//evil.example")).toBe("/");
    expect(at("/\\evil.example")).toBe("/");
    expect(at("/.//evil.example")).toBe("/");
  });

  it("reads a redirect_to only for the next it carries", () => {
    expect(
      confirmDestination({
        next: null,
        redirectTo: "https://evil.example/auth/confirm?next=%2Fonboarding",
        recovery: false,
      }),
    ).toBe("/onboarding");
    expect(
      confirmDestination({
        next: null,
        redirectTo: "https://evil.example/auth/confirm?next=https%3A%2F%2Fevil.example",
        recovery: false,
      }),
    ).toBe("/");
    expect(
      confirmDestination({ next: null, redirectTo: "https://evil.example/", recovery: false }),
    ).toBe("/");
  });

  it("always ends a recovery on the reset page", () => {
    expect(confirmDestination({ next: "/settings/members", redirectTo: null, recovery: true })).toBe(
      RESET_PATH,
    );
    expect(
      confirmDestination({ next: "https://evil.example", redirectTo: null, recovery: true }),
    ).toBe(RESET_PATH);
  });
});

describe("a link that did not verify, for somebody who is signed in", () => {
  const at = (path: string) =>
    signedInLoginDestination(new URL(path, "https://ciele.test").searchParams);

  it("keeps them on the notice, whichever link it was", () => {
    expect(at(failedLinkPath("/join/abc"))).toBeNull();
    expect(at(failedLinkPath(resetPath("/join/abc")))).toBeNull();
    expect(at(failedLinkPath("/"))).toBeNull();
  });

  it("continues to where a plain log-in link was going, on this site only", () => {
    expect(at("/login?next=%2Fjoin%2Fabc")).toBe("/join/abc");
    expect(at("/login")).toBe("/");
    for (const next of ["https://evil.example", "//evil.example", "/\\evil.example", "/.//evil.example"]) {
      expect(at(`/login?next=${encodeURIComponent(next)}`)).toBe("/");
    }
  });

  it("names the invitation as the way on", () => {
    expect(continueLabel("/join/abc")).toBe("Continue to your invitation");
    expect(continueLabel("/")).toBe("Continue to Ciele");
    expect(continueLabel("")).toBe("Continue to Ciele");
  });
});

describe("email link types", () => {
  it("accepts only the types the auth service mails", () => {
    expect(emailLinkType("recovery")).toBe("recovery");
    expect(emailLinkType("signup")).toBe("signup");
    expect(emailLinkType("sms")).toBeNull();
    expect(emailLinkType(null)).toBeNull();
  });
});

describe("recovery wording", () => {
  it("does not say whether the address has an account", () => {
    expect(RECOVERY_NOTICE).toMatch(/^If an account exists/);
  });
});

describe("signUpProblem", () => {
  it("does not say that an address is already registered", () => {
    for (const code of ["user_already_exists", "email_exists"]) {
      const message = signUpProblem({ code, message: "User already registered" });
      expect(message).not.toMatch(/already registered|already exists|is taken/i);
    }
  });

  it("does not pass a database error through", () => {
    expect(
      signUpProblem({ code: "unexpected_failure", message: "Database error saving new user" }),
    ).not.toMatch(/database/i);
  });

  it("keeps the auth service's own password advice", () => {
    expect(signUpProblem({ code: "weak_password", message: "Password should contain a digit" })).toBe(
      "Password should contain a digit",
    );
  });
});

describe("form checks", () => {
  it("asks for 8 characters and a matching confirmation", () => {
    expect(passwordProblem("short")).toMatch(/at least 8/);
    expect(passwordProblem("long enough", "long enougx")).toMatch(/not the same/);
    expect(passwordProblem("long enough", "long enough")).toBeNull();
  });

  it("normalizes an address and refuses what is not one", () => {
    expect(normalizeEmail("  Ada@School.Example ")).toBe("ada@school.example");
    expect(normalizeEmail("ada")).toBeNull();
    expect(normalizeEmail("ada@school")).toBeNull();
  });
});
