import { describe, expect, it } from "vitest";
import {
  emailLocalPart,
  isAutomaticMail,
  messageIdsOf,
  parseMailbox,
  replySubject,
  emailRecipients,
  splitQuotedText,
} from "./inbound-email";

describe("parseMailbox", () => {
  it("reads one address, with or without a name", () => {
    expect(parseMailbox(" Ada@Example.com ")).toEqual({ address: "ada@example.com", name: null });
    expect(parseMailbox('"Lovelace, Ada" <ada@example.com>')).toEqual({ address: "ada@example.com", name: "Lovelace, Ada" });
    expect(parseMailbox("Ada Lovelace <ada@example.com>")?.name).toBe("Ada Lovelace");
  });

  it("refuses anything that could reach a second person", () => {
    for (const value of [
      "a@x.com, b@x.com",
      "a@x.com,b@x.com",
      "Ada <a@x.com>, Bob <b@x.com>",
      "Ada <a@x.com,b@x.com>",
      "group: a@x.com;",
      "a@x.com\nbcc: b@x.com",
      "nobody",
      "",
      undefined,
      `${"a".repeat(2000)}@x.com`,
    ]) {
      expect(parseMailbox(value), String(value).slice(0, 40)).toBeNull();
    }
  });
});

describe("emailRecipients", () => {
  it("keeps our recipients, and the token over the plain address", () => {
    expect(
      emailRecipients(
        ["support@customer.com", "Acme <acme-7k2m9q@mail.ciele.app>", "ACME-7k2m9q+TOKEN1@mail.ciele.app", 7],
        "mail.ciele.app"
      )
    ).toEqual([{ localPart: "acme-7k2m9q", token: "token1" }]);
    expect(emailRecipients(["acme@mail.ciele.app.evil.com"], "mail.ciele.app")).toEqual([]);
  });
});

it("knows automatic mail by its headers", () => {
  expect(isAutomaticMail({ "Auto-Submitted": "auto-replied" })).toBe(true);
  expect(isAutomaticMail({ precedence: "bulk" })).toBe(true);
  expect(isAutomaticMail({ "List-Id": ["<news.example.com>"] })).toBe(true);
  expect(isAutomaticMail({ "auto-submitted": "no", subject: "Hi" })).toBe(false);
});

it("lists message ids once", () => {
  expect(messageIdsOf("<a@x> <b@x>\n <a@x> junk")).toEqual(["<a@x>", "<b@x>"]);
});

describe("splitQuotedText", () => {
  it.each([
    ["English", "On Mon, 5 Jan 2026 at 10:00, Dana <dana@x.com> wrote:"],
    ["English, wrapped", "On Mon, 5 Jan 2026 at 10:00, Dana from the Support Team\n<dana@x.com> wrote:"],
    ["Italian", "Il giorno lun 5 gen 2026 alle ore 10:00 Dana <dana@x.com> ha scritto:"],
    ["Spanish", "El lun, 5 ene 2026 a las 10:00, Dana (<dana@x.com>) escribió:"],
    ["French", "Le lun. 5 janv. 2026 à 10:00, Dana <dana@x.com> a écrit :"],
    ["German", "Am Mo., 5. Jan. 2026 um 10:00 Uhr schrieb Dana <dana@x.com>:"],
  ])("cuts the history after the %s line", (_, line) => {
    expect(splitQuotedText(`Thank you!\n\n${line}\n\n> Hello\n> Dana`)).toEqual({
      text: "Thank you!",
      quoted: `${line}\n\n> Hello\n> Dana`,
    });
  });

  it("cuts Outlook history and trailing quotes", () => {
    const outlook = "________________________________\r\nVon: Dana\r\nGesendet: Montag, 5. Januar 2026\r\nAn: Ada\r\nBetreff: Hilfe\r\n\r\nHallo";
    expect(splitQuotedText(`Danke\r\n\r\n${outlook}`).text).toBe("Danke");
    expect(splitQuotedText("Yes\n-----Original Message-----\nHello").text).toBe("Yes");
    expect(splitQuotedText("Yes\n\n> Hello\n>\n> Dana\n")).toEqual({ text: "Yes", quoted: "> Hello\n>\n> Dana" });
  });

  it("keeps everything when nothing would be left, or answers sit between the quotes", () => {
    const only = "On 5 Jan 2026, Dana wrote:\n> Hello";
    expect(splitQuotedText(only)).toEqual({ text: only, quoted: null });
    const between = "See below.\nOn 5 Jan 2026, Dana wrote:\n> Which plan?\nThe big one.\n> Since when?\nMay.";
    expect(splitQuotedText(between)).toEqual({ text: between, quoted: null });
    expect(splitQuotedText("On Monday he wrote:\nnothing").quoted).toBeNull();
  });
});

it("makes a local part the database accepts, and a reply subject", () => {
  for (const [name, expected] of [
    ["Acme", "acme-7k2m9q"],
    ["Università di Roma", "universita-di-roma-7k2m9q"],
    ["東京", "inbox-7k2m9q"],
    ["X", "x-7k2m9q"],
    ["a".repeat(80), `${"a".repeat(30)}-7k2m9q`],
  ]) {
    const part = emailLocalPart(name!, "7k2m9q");
    expect(part).toBe(expected);
    expect(part).toMatch(/^[a-z0-9-]{8,40}$/);
  }
  expect(replySubject("Invoice\r\nBcc: x@y.z")).toBe("Re: Invoice Bcc: x@y.z");
  expect(replySubject("RE: Invoice")).toBe("RE: Invoice");
  expect(replySubject(" ")).toBe("Re: (No subject)");
});
