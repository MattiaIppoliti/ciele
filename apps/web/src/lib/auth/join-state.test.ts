import { describe, expect, it } from "vitest";
import { createClient } from "@supabase/supabase-js";
import type { InvitePreview } from "@agent-hub/core";
import { createDb } from "@agent-hub/db";
import { acceptRefusal, isInviteToken, joinState } from "./join-state";

const preview = (over: Partial<InvitePreview> = {}): InvitePreview => ({
  organizationName: "Northfield College",
  email: "ada@northfield.example",
  roleName: "Editor",
  expiresAt: "2027-01-02T10:00:00.000Z",
  expired: false,
  ...over,
});

describe("joinState", () => {
  it("does not tell an unknown link from a used one", () => {
    expect(joinState(null, null)).toEqual({ kind: "missing" });
    expect(joinState(null, "ada@northfield.example")).toEqual({ kind: "missing" });
  });

  it("says expired before anything else, signed in or not", () => {
    const expired = preview({ expired: true });
    expect(joinState(expired, null).kind).toBe("expired");
    expect(joinState(expired, "ada@northfield.example").kind).toBe("expired");
    expect(joinState(expired, "someone@else.example").kind).toBe("expired");
  });

  it("offers sign-in and account creation to a signed-out visitor", () => {
    expect(joinState(preview(), null)).toEqual({
      kind: "signed_out",
      organizationName: "Northfield College",
      roleName: "Editor",
      invitedEmail: "ada@northfield.example",
    });
    expect(joinState(preview({ email: "" }), null)).toMatchObject({ invitedEmail: null });
  });

  it("refuses an account with another address, whatever its case", () => {
    expect(joinState(preview(), "eve@northfield.example")).toEqual({
      kind: "wrong_email",
      organizationName: "Northfield College",
      invitedEmail: "ada@northfield.example",
      accountEmail: "eve@northfield.example",
    });
    expect(joinState(preview(), "ADA@Northfield.Example").kind).toBe("ready");
  });

  it("lets any account use a link that names no address", () => {
    expect(joinState(preview({ email: "" }), "eve@northfield.example").kind).toBe("ready");
  });

  it("still offers the page when the link cannot be described", () => {
    expect(joinState(undefined, null)).toEqual({ kind: "unknown", accountEmail: null });
  });
});

describe("isInviteToken", () => {
  it("accepts what the app mints and nothing with a path in it", () => {
    expect(isInviteToken("invite-link-for-tests")).toBe(true);
    expect(isInviteToken("../login")).toBe(false);
    expect(isInviteToken("a b")).toBe(false);
    expect(isInviteToken("short")).toBe(false);
  });
});

describe("acceptRefusal", () => {
  // What the database client throws: the plain object PostgREST answers, not an Error.
  const refusedByDatabase = async (message: string) => {
    const client = createClient("https://db.example", "anon", {
      global: {
        fetch: async () =>
          Response.json({ code: "P0001", message, details: null, hint: null }, { status: 400 }),
      },
    });
    const thrown = await createDb(client)
      .acceptInvite("invite-link-for-tests")
      .then(() => null, (error: unknown) => error);
    expect(thrown).not.toBeNull();
    return acceptRefusal(thrown);
  };

  it("passes on the database's three refusals", async () => {
    expect(await refusedByDatabase("This invitation is not valid or was already used")).toBe(
      "This invitation is not valid or was already used.",
    );
    expect(await refusedByDatabase("This invitation is for another email address")).toBe(
      "This invitation is for another email address.",
    );
    expect(
      await refusedByDatabase(
        "This invitation has expired. Ask an admin of the organization to send it again",
      ),
    ).toBe("This invitation has expired. Ask an admin of the Organization to send it again.");
  });

  it("never shows an internal error", async () => {
    const shown = await refusedByDatabase('relation "organization_invites" does not exist');
    expect(shown).not.toMatch(/relation|organization_invites/);
  });
});
