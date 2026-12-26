import { describe, expect, it } from "vitest";
import {
  embedSitesFrom,
  listHosts,
  recentEmbedHosts,
  unlistedEmbedHosts,
} from "./widget-embed-sites";

const at = (launchUrl?: string) => ({ metadata: launchUrl === undefined ? {} : { launchUrl } });

describe("recentEmbedHosts", () => {
  it("lists each host once, in the order the Conversations came", () => {
    expect(
      recentEmbedHosts([
        at("https://www.school.edu/apply?step=2"),
        at("https://portal.school.edu/"),
        at("https://WWW.School.edu/fees"),
        at("http://localhost:3000/test"),
      ])
    ).toEqual(["www.school.edu", "portal.school.edu", "localhost"]);
  });

  it("skips a Conversation with no page, an unreadable one and one that is not a web page", () => {
    expect(
      recentEmbedHosts([at(), { metadata: null }, {}, at("not a url"), at("about:blank"), at("file:///C:/page.html")])
    ).toEqual([]);
  });

  it("stops at twenty hosts", () => {
    const many = Array.from({ length: 40 }, (_, i) => at(`https://site-${i}.example/`));
    expect(recentEmbedHosts(many)).toHaveLength(20);
  });
});

describe("unlistedEmbedHosts", () => {
  const recent = ["www.school.edu", "partner.org", "ciele.app"];

  it("names the recent websites the list leaves out", () => {
    expect(unlistedEmbedHosts(recent, ["school.edu"], "ciele.app")).toEqual(["partner.org"]);
  });

  it("warns about nothing when the list is empty, because every website is allowed", () => {
    expect(unlistedEmbedHosts(recent, [], "ciele.app")).toEqual([]);
  });

  it("never names the product's own host", () => {
    expect(unlistedEmbedHosts(["ciele.app"], ["school.edu"], "ciele.app")).toEqual([]);
    // Without knowing the own host it is a website like any other.
    expect(unlistedEmbedHosts(["ciele.app"], ["school.edu"], null)).toEqual(["ciele.app"]);
  });

  it("counts a subdomain of a listed host as listed", () => {
    expect(unlistedEmbedHosts(["a.b.school.edu"], ["school.edu"], null)).toEqual([]);
    expect(unlistedEmbedHosts(["notschool.edu"], ["school.edu"], null)).toEqual(["notschool.edu"]);
  });
});

describe("listHosts", () => {
  it("reads as a sentence fragment at every length", () => {
    expect(listHosts(["a.example"])).toBe("a.example");
    expect(listHosts(["a.example", "b.example"])).toBe("a.example and b.example");
    expect(listHosts(["a.example", "b.example", "c.example"])).toBe("a.example, b.example and c.example");
    expect(listHosts(["a.example", "b.example", "c.example", "d.example", "e.example"])).toBe(
      "a.example, b.example and 3 more"
    );
  });
});

describe("embedSitesFrom", () => {
  it("is the day thirty days before now, as the Inbox filter takes it", () => {
    expect(embedSitesFrom(new Date("2026-12-26T08:00:00Z"))).toBe("2026-11-26");
  });
});
