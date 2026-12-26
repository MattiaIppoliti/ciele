import { describe, expect, it } from "vitest";
import { accountOffer, accountsConfirmWithoutMail, isSelfHosted, registrationOpen } from "./registration";

describe("registrationOpen", () => {
  it("is closed when the deployment does not say what it is", () => {
    expect(registrationOpen({})).toBe(false);
    expect(isSelfHosted({})).toBe(false);
  });

  it("is closed on the hosted product, whatever else is set", () => {
    expect(registrationOpen({ DISABLE_SIGNUP: "false" })).toBe(false);
    expect(registrationOpen({ VERCEL: "1", NODE_ENV: "production" })).toBe(false);
  });

  it("opens only for the exact self-host marker", () => {
    expect(registrationOpen({ CIELE_SELF_HOSTED: "1" })).toBe(true);
    for (const value of ["", "0", "true", "yes", "2", "01"]) {
      expect(registrationOpen({ CIELE_SELF_HOSTED: value })).toBe(false);
    }
  });

  it("follows the operator's sign-up switch on a self-hosted install", () => {
    expect(registrationOpen({ CIELE_SELF_HOSTED: "1", DISABLE_SIGNUP: "false" })).toBe(true);
    for (const value of ["true", "TRUE", "1", " true "]) {
      expect(registrationOpen({ CIELE_SELF_HOSTED: "1", DISABLE_SIGNUP: value })).toBe(false);
    }
  });
});

describe("accountOffer", () => {
  it("offers what this deployment can really do for a visitor with no account", () => {
    expect(accountOffer({})).toBe("sales");
    expect(accountOffer({ CIELE_SELF_HOSTED: "1" })).toBe("signup");
    expect(accountOffer({ CIELE_SELF_HOSTED: "1", DISABLE_SIGNUP: "true" })).toBe("invitation");
  });
});

describe("accountsConfirmWithoutMail", () => {
  it("is true only for a self-hosted install that confirms accounts itself", () => {
    expect(accountsConfirmWithoutMail({ CIELE_SELF_HOSTED: "1", MAILER_AUTOCONFIRM: "true" })).toBe(true);
    expect(accountsConfirmWithoutMail({ CIELE_SELF_HOSTED: "1", MAILER_AUTOCONFIRM: "false" })).toBe(false);
    // Not told: ask for the proof rather than skip it.
    expect(accountsConfirmWithoutMail({ CIELE_SELF_HOSTED: "1" })).toBe(false);
    expect(accountsConfirmWithoutMail({ MAILER_AUTOCONFIRM: "true" })).toBe(false);
  });
});
