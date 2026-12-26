import { expect, it } from "vitest";
import { verifySvixSignature } from "./svix";

// The example in Svix's own documentation of manual verification.
const PUBLISHED_EXAMPLE = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
const BODY = '{"test": 2432232314}';
const SIGNATURE = "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=";
const NOW = 1614265330_000;
const headers = (over: Record<string, string> = {}) =>
  new Headers({ "svix-id": "msg_p5jXN8AQM9LWM0D4loKWxJek", "svix-timestamp": "1614265330", "svix-signature": SIGNATURE, ...over });

it("accepts the published example, alone or beside another signature", () => {
  expect(verifySvixSignature(BODY, headers(), PUBLISHED_EXAMPLE, NOW)).toBe(true);
  const several = headers({ "svix-signature": `v1,${Buffer.alloc(32).toString("base64")} v2,x ${SIGNATURE}` });
  expect(verifySvixSignature(BODY, several, PUBLISHED_EXAMPLE, NOW)).toBe(true);
});

it("refuses a changed body, another secret, an old time and missing headers", () => {
  expect(verifySvixSignature(`${BODY} `, headers(), PUBLISHED_EXAMPLE, NOW)).toBe(false);
  expect(verifySvixSignature(BODY, headers(), "whsec_AAAA", NOW)).toBe(false);
  expect(verifySvixSignature(BODY, headers(), "", NOW)).toBe(false);
  expect(verifySvixSignature(BODY, headers(), PUBLISHED_EXAMPLE, NOW + 301_000)).toBe(false);
  expect(verifySvixSignature(BODY, headers(), PUBLISHED_EXAMPLE, NOW - 301_000)).toBe(false);
  expect(verifySvixSignature(BODY, headers({ "svix-id": "" }), PUBLISHED_EXAMPLE, NOW)).toBe(false);
  expect(verifySvixSignature(BODY, headers({ "svix-signature": SIGNATURE.slice(3) }), PUBLISHED_EXAMPLE, NOW)).toBe(false);
  expect(verifySvixSignature(BODY, new Headers(), PUBLISHED_EXAMPLE, NOW)).toBe(false);
});
