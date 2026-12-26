import { unstable_getResponseFromNextConfig as getResponse } from "next/experimental/testing/server";
import { describe, expect, it } from "vitest";
import nextConfig from "../next.config";

async function headersFor(path: string) {
  const response = await getResponse({ url: `https://ciele.example.com${path}`, nextConfig });
  return response.headers;
}

describe("security headers", () => {
  it.each(["/", "/login", "/settings/members", "/home", "/widgets", "/api/v1/whoami"])(
    "keeps %s out of a frame on another origin",
    async (path) => {
      const headers = await headersFor(path);
      expect(headers.get("content-security-policy")).toBe("frame-ancestors 'self'");
      expect(headers.get("x-frame-options")).toBe("SAMEORIGIN");
      expect(headers.get("x-content-type-options")).toBe("nosniff");
      expect(headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    },
  );

  // Customers embed this route on their own sites: a framing rule or a
  // microphone policy here breaks every live widget.
  it.each(["/widget/a1", "/widget/a1?launcher=1"])("leaves %s embeddable", async (path) => {
    const headers = await headersFor(path);
    expect(headers.get("content-security-policy")).toBeNull();
    expect(headers.get("x-frame-options")).toBeNull();
    expect(headers.get("permissions-policy")).toBeNull();
    expect(headers.get("x-content-type-options")).toBe("nosniff");
  });
});
