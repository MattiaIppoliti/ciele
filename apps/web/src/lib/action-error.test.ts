import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  actionErrorMessage,
  actionRefusal,
  actionRefusalWords,
  carryActionMessage,
  isRedactedActionMessage,
} from "./action-error";

/** What a production browser holds after an action threw: the fixed sentence and a digest. */
const REDACTED =
  "An error occurred in the Server Components render. The specific message is omitted in production builds to avoid leaking sensitive details. A digest property is included on this error instance which may provide additional details about the nature of the error.";

function asReceived(thrown: Error): Error {
  const digest = (thrown as { digest?: string }).digest ?? "2854921937";
  return Object.assign(new Error(REDACTED), { digest });
}

describe("actionErrorMessage", () => {
  it("gives the Member the refusal's own words in a production build", () => {
    const thrown = carryActionMessage(new Error("A Role called Admin already exists"));
    expect(actionErrorMessage(asReceived(thrown), "Could not save the role")).toBe(
      "A Role called Admin already exists",
    );
    expect(actionErrorMessage(asReceived(actionRefusal("Pick at least one assistant")), "x")).toBe(
      "Pick at least one assistant",
    );
  });

  it("never shows the framework's placeholder for an unexpected failure", () => {
    const received = asReceived(new Error('duplicate key value violates unique constraint "org_roles_pkey"'));
    expect(actionErrorMessage(received, "Could not save the role")).toBe("Could not save the role");
  });

  it("keeps a real message, as a development build or the browser gives it", () => {
    expect(actionErrorMessage(new Error("Failed to fetch"), "x")).toBe("Failed to fetch");
    expect(actionErrorMessage(carryActionMessage(new Error("Role not found")), "x")).toBe("Role not found");
  });

  it("falls back for anything that is not an error with something to say", () => {
    expect(actionErrorMessage("nope", "Could not save")).toBe("Could not save");
    expect(actionErrorMessage(new Error(""), "Could not save")).toBe("Could not save");
    expect(actionErrorMessage(carryActionMessage(new Error("")), "Could not save")).toBe("Could not save");
  });
});

describe("carryActionMessage", () => {
  it("leaves a digest the framework already set, such as a redirect's", () => {
    const redirect = Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;replace;/login;307;" });
    expect((carryActionMessage(redirect) as { digest?: string }).digest).toBe("NEXT_REDIRECT;replace;/login;307;");
  });
});

describe("a refusal that carries other words than its message", () => {
  it("shows those words and keeps the message on the server", () => {
    const thrown = carryActionMessage(new Error('[{"code":"too_small"}]'), "A Role needs a name");
    expect(thrown.message).toBe('[{"code":"too_small"}]');
    expect(actionErrorMessage(asReceived(thrown), "x")).toBe("A Role needs a name");
    expect(actionErrorMessage(thrown, "x")).toBe("A Role needs a name");
  });
});

describe("the fallbacks", () => {
  it("name the action that failed", () => {
    // A redacted failure shows the fallback alone, so it has to say what did not happen.
    const root = fileURLToPath(new URL("..", import.meta.url));
    const vague = readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
      .filter((file) =>
        /actionErrorMessage\(\w+,\s*"(Something went wrong|The operation failed|Unexpected error)/.test(
          readFileSync(join(root, file), "utf8"),
        ),
      );
    expect(vague).toEqual([]);
  });
});

describe("actionRefusalWords", () => {
  it("reads a carried refusal as its words, for a page that shows a digest", () => {
    const received = asReceived(carryActionMessage(new Error("Your role does not allow this (View the audit log)")));
    expect(actionRefusalWords(received)).toBe("Your role does not allow this (View the audit log)");
  });

  it("is null for the framework's own digest, which stays the reference it is", () => {
    expect(actionRefusalWords(asReceived(new Error("boom")))).toBeNull();
    expect(actionRefusalWords(new Error("no digest"))).toBeNull();
    expect(actionRefusalWords(null)).toBeNull();
  });
});

describe("isRedactedActionMessage", () => {
  it("knows the placeholder from a message", () => {
    expect(isRedactedActionMessage(REDACTED)).toBe(true);
    expect(isRedactedActionMessage("Role not found")).toBe(false);
  });
});
