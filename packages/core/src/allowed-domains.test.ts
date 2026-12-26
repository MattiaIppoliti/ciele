import { describe, expect, it } from "vitest";
import {
  FRAME_ANCESTORS_MAX_CHARS,
  allowedDomainHost,
  allowsEveryWebsite,
  hostAllowed,
  normalizeAllowedDomains,
  originAllowed,
  parseAllowedDomains,
  widgetFrameAncestors,
} from "./allowed-domains";

describe("parseAllowedDomains", () => {
  it("keeps plain host names, split on commas or lines, once each", () => {
    expect(parseAllowedDomains("example.com, app.example.com")).toEqual({
      domains: ["example.com", "app.example.com"],
      invalid: [],
    });
    expect(parseAllowedDomains("example.com\napp.example.com , example.com,").domains).toEqual([
      "example.com",
      "app.example.com",
    ]);
    expect(parseAllowedDomains("  ")).toEqual({ domains: [], invalid: [] });
  });

  it("reduces a pasted address to the host the origin check compares", () => {
    expect(
      parseAllowedDomains(
        "https://www.Example.com/pricing?x=1, http://localhost:3000, *.acme.org, shop.acme.org/",
      ),
    ).toEqual({
      domains: ["www.example.com", "localhost", "acme.org", "shop.acme.org"],
      invalid: [],
    });
  });

  it("treats an entry with a space in it as one mistake, not as two hosts", () => {
    expect(parseAllowedDomains("not a domain!!, example.com app.example.com")).toEqual({
      domains: [],
      invalid: ["not a domain!!", "example.com app.example.com"],
    });
  });

  it("returns what is not a host name instead of saving it", () => {
    expect(parseAllowedDomains("example.com, not_a_domain!!, exa..mple.com, -bad.com")).toEqual({
      domains: ["example.com"],
      invalid: ["not_a_domain!!", "exa..mple.com", "-bad.com"],
    });
  });

  it("produces entries the origin check accepts for the site that was typed", () => {
    const { domains } = parseAllowedDomains("https://www.Example.com/pricing");
    expect(originAllowed("https://www.example.com", domains)).toBe(true);
    expect(originAllowed("https://evil.example.org", domains)).toBe(false);
  });
});

/**
 * The same table as `allowed_domain_host` in
 * `services/ciele-api/src/widget/cors.rs`: the service reads the list off the
 * same Publication and has to name the same hosts.
 */
describe("allowedDomainHost", () => {
  it.each([
    ["example.com", "example.com"],
    ["  Example.COM  ", "example.com"],
    ["https://www.Example.com/pricing?x=1#top", "www.example.com"],
    ["http://localhost:3000", "localhost"],
    ["*.acme.org", "acme.org"],
    ["shop.acme.org/", "shop.acme.org"],
    ["user@intranet.school.edu:8443/a", "intranet.school.edu"],
    ["127.0.0.1:8080", "127.0.0.1"],
    ["bücher.example", "xn--bcher-kva.example"],
  ])("reads %j as %j", (entry, host) => {
    expect(allowedDomainHost(entry)).toBe(host);
  });

  it.each(["", "   ", "not a domain", "not_a_domain!!", "exa..mple.com", "-bad.com", "example.com.", "[::1]", "https://", "example.com:99999"])(
    "refuses %j",
    (entry) => {
      expect(allowedDomainHost(entry)).toBeNull();
    },
  );
});

describe("normalizeAllowedDomains", () => {
  it("normalises a list an API caller sends, and names what is not a host", () => {
    expect(normalizeAllowedDomains(["https://School.edu/", "school.edu", " ", "my site", "*.campus.org"])).toEqual({
      domains: ["school.edu", "campus.org"],
      invalid: ["my site"],
    });
  });
});

describe("hostAllowed and originAllowed", () => {
  it("allows every site while the list is empty", () => {
    expect(hostAllowed("anything.example", [])).toBe(true);
    expect(hostAllowed("anything.example", undefined)).toBe(true);
    expect(originAllowed("not a url", [])).toBe(true);
  });

  // Mirrored by `a_list_of_blank_entries_is_an_empty_list` in
  // `services/ciele-api/src/widget/cors.rs`.
  it("reads a list of blank entries as an empty one", () => {
    const blank = ["", " \t"];
    expect(allowsEveryWebsite(blank)).toBe(true);
    expect(hostAllowed("anything.example", blank)).toBe(true);
    expect(originAllowed("https://anything.example", blank)).toBe(true);
    expect(widgetFrameAncestors(blank)).toBeNull();
    // One entry that is not blank, readable or not, is a list.
    expect(allowsEveryWebsite(["", "my site"])).toBe(false);
    expect(originAllowed("https://anything.example", ["", "school.edu"])).toBe(false);
  });

  it("allows a listed host and its subdomains, on any scheme and port", () => {
    const list = ["school.edu"];
    expect(originAllowed("https://school.edu", list)).toBe(true);
    expect(originAllowed("http://www.School.edu:8443", list)).toBe(true);
    expect(originAllowed("https://school.edu/some/page?x=1", list)).toBe(true);
    expect(originAllowed("https://evilschool.edu", list)).toBe(false);
    expect(originAllowed("https://school.edu.evil.example", list)).toBe(false);
    expect(originAllowed("null", list)).toBe(false);
    expect(originAllowed("", list)).toBe(false);
  });

  it("reads an entry stored before the list was normalised as the host it names", () => {
    // A Publication is immutable: this spelling can still sit in a snapshot.
    expect(originAllowed("https://www.example.com", ["https://www.Example.com/pricing"])).toBe(true);
    expect(originAllowed("https://other.example", ["https://www.Example.com/pricing"])).toBe(false);
  });

  it("lets an entry that is not a host name cover no site", () => {
    expect(originAllowed("https://school.edu", ["my site"])).toBe(false);
    expect(originAllowed("https://school.edu", ["my site", "school.edu"])).toBe(true);
  });
});

describe("widgetFrameAncestors", () => {
  it("has no policy while the list is empty", () => {
    expect(widgetFrameAncestors([])).toBeNull();
    expect(widgetFrameAncestors(undefined)).toBeNull();
  });

  it("names the product's own pages, then each host with its subdomains, on both schemes and any port", () => {
    expect(widgetFrameAncestors(["school.edu"])).toBe(
      "'self' http://school.edu:* https://school.edu:* http://*.school.edu:* https://*.school.edu:*",
    );
  });

  it("leaves out a host another entry already covers, and normalises a stored spelling", () => {
    expect(widgetFrameAncestors(["www.school.edu", "https://School.edu/", "campus.org"])).toBe(
      "'self' http://school.edu:* https://school.edu:* http://*.school.edu:* https://*.school.edu:*" +
        " http://campus.org:* https://campus.org:* http://*.campus.org:* https://*.campus.org:*",
    );
  });

  it("allows only the product's own pages when no entry is a host name", () => {
    expect(widgetFrameAncestors(["my site"])).toBe("'self'");
  });

  it("never carries a character that could end the directive or the header", () => {
    const policy = widgetFrameAncestors(["a.example; script-src *", "b.example\r\nX-Injected: 1", "c.example"]);
    expect(policy).toBe("'self' http://c.example:* https://c.example:* http://*.c.example:* https://*.c.example:*");
  });

  it("fits the header budget for a list of ordinary length", () => {
    const thirty = Array.from({ length: 30 }, (_, i) => `site-${i}.example.edu`);
    expect(widgetFrameAncestors(thirty)!.length).toBeLessThan(FRAME_ANCESTORS_MAX_CHARS);
  });
});
