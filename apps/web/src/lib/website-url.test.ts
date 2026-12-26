import { describe, expect, it } from "vitest";
import { websiteNotStartedMessage, websiteUrlProblem } from "./website-url";

describe("websiteUrlProblem", () => {
  it.each([
    "https://example.com",
    "http://example.com/docs?page=2",
    "  https://docs.example.com/guide/  ",
    "https://example.com:8443/a",
  ])("accepts %s", (url) => {
    expect(websiteUrlProblem(url)).toBeNull();
  });

  it.each([
    ["", "Enter the website address"],
    ["   ", "Enter the website address"],
    ["not a url", "Enter a full website address that starts with https://"],
    ["example.com", "Enter a full website address that starts with https://"],
    ["ftp://example.com/file", "Enter a website address that starts with https:// or http://"],
    ["javascript:alert(1)", "Enter a website address that starts with https:// or http://"],
    ["https://user:secret@example.com", "Remove the username and password from the website address"],
  ])("refuses %s", (url, problem) => {
    expect(websiteUrlProblem(url)).toBe(problem);
  });
});

describe("websiteNotStartedMessage", () => {
  it("says whether a Source is there to retry or the address has to be corrected", () => {
    expect(websiteNotStartedMessage({ created: true, reason: "The scraping allowance is spent" }))
      .toBe("Website added, but the crawl did not start. The scraping allowance is spent");
    expect(websiteNotStartedMessage({ created: false, reason: "Private or internal addresses are not allowed" }))
      .toBe("Website not added. Private or internal addresses are not allowed");
  });
});
