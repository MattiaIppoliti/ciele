import { describe, expect, it } from "vitest";
import { isSameOriginRequest } from "./same-origin";

const request = (headers: Record<string, string>) => new Headers(headers);

describe("isSameOriginRequest", () => {
  it("accepts our own page", () => {
    expect(isSameOriginRequest(request({ origin: "https://ciele.app", host: "ciele.app" }))).toBe(true);
    expect(isSameOriginRequest(request({ origin: "http://localhost:3000", host: "localhost:3000" }))).toBe(true);
    expect(isSameOriginRequest(request({ origin: "https://Ciele.App", host: "ciele.app" }))).toBe(true);
  });

  it("reads the public host behind a proxy", () => {
    expect(
      isSameOriginRequest(request({ origin: "https://console.example.edu", host: "app:3000", "x-forwarded-host": "console.example.edu" }))
    ).toBe(true);
    expect(
      isSameOriginRequest(request({ origin: "https://console.example.edu", host: "app:3000", "x-forwarded-host": "console.example.edu, edge.internal" }))
    ).toBe(true);
    // The internal host is not the public one once a proxy has named it.
    expect(
      isSameOriginRequest(request({ origin: "http://app:3000", host: "app:3000", "x-forwarded-host": "console.example.edu" }))
    ).toBe(false);
  });

  it("refuses another site's page", () => {
    expect(isSameOriginRequest(request({ origin: "https://evil.example", host: "ciele.app" }))).toBe(false);
    // A lookalike host and another port are other origins.
    expect(isSameOriginRequest(request({ origin: "https://ciele.app.evil.example", host: "ciele.app" }))).toBe(false);
    expect(isSameOriginRequest(request({ origin: "http://localhost:4000", host: "localhost:3000" }))).toBe(false);
    expect(isSameOriginRequest(request({ origin: "https://ciele.app", host: "ciele.app", "sec-fetch-site": "cross-site" }))).toBe(false);
  });

  it("refuses an opaque or malformed origin", () => {
    expect(isSameOriginRequest(request({ origin: "null", host: "ciele.app" }))).toBe(false);
    expect(isSameOriginRequest(request({ origin: "ciele.app", host: "ciele.app" }))).toBe(false);
    expect(isSameOriginRequest(request({ origin: "https://ciele.app" }))).toBe(false);
  });

  it("lets a request with no Origin reach the session check", () => {
    expect(isSameOriginRequest(request({ host: "ciele.app" }))).toBe(true);
    expect(isSameOriginRequest(request({ host: "ciele.app", "sec-fetch-site": "same-origin" }))).toBe(true);
  });
});
