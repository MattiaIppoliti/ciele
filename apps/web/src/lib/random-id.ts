/**
 * A random UUID (version 4) in the browser.
 *
 * `crypto.randomUUID` exists only in a secure context, and a frame inside an
 * `http:` page is not one even when the frame itself is `https:`. The Widget
 * runs there, so a click that asked for an id threw and did nothing.
 * `crypto.getRandomValues` is the same strong source and works on every page.
 */
export function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}
