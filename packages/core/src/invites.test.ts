import { describe, expect, it } from "vitest";
import {
  INVITE_LIFETIME_DAYS,
  inviteDaysLeft,
  inviteExpiry,
  inviteExpiryLabel,
  inviteMatchesEmail,
  inviteRefusal,
  isInviteExpired,
} from "./invites";

const sent = new Date("2026-12-01T10:00:00.000Z");
const expiresAt = inviteExpiry(sent).toISOString();

describe("invitation expiry", () => {
  it("expires seven days after it was sent", () => {
    expect(INVITE_LIFETIME_DAYS).toBe(7);
    expect(expiresAt).toBe("2026-12-08T10:00:00.000Z");
  });

  it("is accepted until the instant it expires, and not from that instant on", () => {
    expect(isInviteExpired({ expiresAt }, new Date("2026-12-08T09:59:59.999Z"))).toBe(false);
    expect(isInviteExpired({ expiresAt }, new Date("2026-12-08T10:00:00.000Z"))).toBe(true);
    expect(isInviteExpired({ expiresAt }, new Date("2027-01-01T00:00:00.000Z"))).toBe(true);
  });

  it("reads an invitation with no expiry as not expired (a schema one migration behind)", () => {
    expect(isInviteExpired({}, new Date("2030-01-01T00:00:00.000Z"))).toBe(false);
    expect(inviteDaysLeft({}, sent)).toBeNull();
    expect(inviteExpiryLabel({}, sent)).toBeNull();
  });

  it("counts the days left rounded up, never below zero", () => {
    expect(inviteDaysLeft({ expiresAt }, sent)).toBe(7);
    expect(inviteDaysLeft({ expiresAt }, new Date("2026-12-08T09:00:00.000Z"))).toBe(1);
    expect(inviteDaysLeft({ expiresAt }, new Date("2026-12-20T00:00:00.000Z"))).toBe(0);
  });

  it("labels the expiry for the Members table", () => {
    expect(inviteExpiryLabel({ expiresAt }, sent)).toBe("Expires in 7 days");
    expect(inviteExpiryLabel({ expiresAt }, new Date("2026-12-06T10:00:01.000Z"))).toBe("Expires in 2 days");
    expect(inviteExpiryLabel({ expiresAt }, new Date("2026-12-08T09:00:00.000Z"))).toBe("Expires today");
    expect(inviteExpiryLabel({ expiresAt }, new Date("2026-12-08T10:00:00.000Z"))).toBe("Expired");
  });
});

describe("the invited address", () => {
  it("matches the same address without case or surrounding space", () => {
    expect(inviteMatchesEmail({ email: "Ada@Example.edu" }, " ada@example.EDU ")).toBe(true);
  });

  it("refuses any other address, a look-alike and a missing one included", () => {
    expect(inviteMatchesEmail({ email: "ada@example.edu" }, "ada@example.com")).toBe(false);
    expect(inviteMatchesEmail({ email: "ada@example.edu" }, "ada+x@example.edu")).toBe(false);
    expect(inviteMatchesEmail({ email: "ada@example.edu" }, null)).toBe(false);
    expect(inviteMatchesEmail({ email: "ada@example.edu" }, "")).toBe(false);
  });

  it("lets any account take a link that names no address", () => {
    expect(inviteMatchesEmail({ email: "" }, "anyone@example.org")).toBe(true);
  });
});

describe("inviteRefusal", () => {
  const now = new Date("2026-12-02T10:00:00.000Z");
  const invite = { email: "ada@example.edu", expiresAt };

  it("is null for the invited account inside the window", () => {
    expect(inviteRefusal(invite, "ADA@example.edu", now)).toBeNull();
  });

  it("refuses another address", () => {
    expect(inviteRefusal(invite, "eve@example.edu", now)).toBe("wrong_email");
  });

  it("says expired before it says wrong address", () => {
    const late = new Date("2026-12-09T00:00:00.000Z");
    expect(inviteRefusal(invite, "ada@example.edu", late)).toBe("expired");
    expect(inviteRefusal(invite, "eve@example.edu", late)).toBe("expired");
  });
});
