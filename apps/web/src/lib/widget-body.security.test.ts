import { describe, expect, it } from "vitest";
import { checkEscalationFields, readWidgetBody, readWidgetBytes } from "./widget-body";
import { ESCALATION_FIELD_LIMITS } from "./widget-limits";

/**
 * The ceiling on what an anonymous caller can make a Widget route read:
 * refused from the declared length, and counted when the length is missing
 * or false.
 */
const CORS = { "Access-Control-Allow-Origin": "https://example.edu" };

/** A body that arrives in chunks and records whether it was abandoned. */
function streamed(chunks: string[], headers: Record<string, string> = {}) {
  const state = { cancelled: false, pulled: 0 };
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks[state.pulled++];
      if (chunk === undefined) controller.close();
      else controller.enqueue(encoder.encode(chunk));
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return { request: { headers: new Headers(headers), body }, state };
}

async function refusal(answer: string | Uint8Array | Response) {
  expect(answer).toBeInstanceOf(Response);
  const response = answer as Response;
  return { status: response.status, body: await response.json(), origin: response.headers.get("Access-Control-Allow-Origin") };
}

describe("readWidgetBody", () => {
  it("returns a body at the limit, whole", async () => {
    const { request } = streamed(["12345", "67890"], { "content-length": "10" });
    expect(await readWidgetBody(request, 10, CORS)).toBe("1234567890");
  });

  it("refuses from the declared length without reading a byte", async () => {
    const { request, state } = streamed(["x".repeat(11)], { "content-length": "11" });
    expect(await refusal(await readWidgetBody(request, 10, CORS))).toEqual({
      status: 413,
      body: { error: "payload_too_large", maxBytes: 10 },
      origin: "https://example.edu",
    });
    // Nothing took the body: it is still there, unlocked, from its first byte.
    expect(request.body.locked).toBe(false);
    expect(state.cancelled).toBe(false);
    const first = await request.body.getReader().read();
    expect(first.value?.byteLength).toBe(11);
  });

  it("counts a body that declares no length and drops it the moment it passes the limit", async () => {
    const { request, state } = streamed(["12345", "67890", "x", "never read", "never read", "never read"]);
    expect((await refusal(await readWidgetBody(request, 10, CORS))).status).toBe(413);
    expect(state.cancelled).toBe(true);
    // The stream holds one chunk ahead at most: the tail was never asked for.
    expect(state.pulled).toBeLessThan(6);
  });

  it("does not believe a declared length that is smaller than the body", async () => {
    const { request, state } = streamed(["x".repeat(8), "x".repeat(8)], { "content-length": "4" });
    expect((await refusal(await readWidgetBody(request, 10, CORS))).status).toBe(413);
    expect(state.cancelled).toBe(true);
  });

  it("counts bytes, not characters", async () => {
    // Four characters, twelve bytes.
    const { request } = streamed(["日本語字"]);
    expect((await refusal(await readWidgetBody(request, 10, CORS))).status).toBe(413);
    const fits = streamed(["日本語"]);
    expect(await readWidgetBody(fits.request, 10, CORS)).toBe("日本語");
  });

  it("reads a length that is not a number as no length, and still counts", async () => {
    const { request } = streamed(["x".repeat(11)], { "content-length": "ten" });
    expect((await refusal(await readWidgetBody(request, 10, CORS))).status).toBe(413);
    const fits = streamed(["ok"], { "content-length": "ten" });
    expect(await readWidgetBody(fits.request, 10, CORS)).toBe("ok");
  });

  it("reads a request with no body as empty", async () => {
    expect(await readWidgetBody({ headers: new Headers(), body: null }, 10, CORS)).toBe("");
  });

  it("lets a route word its own refusal", async () => {
    const { request } = streamed(["x".repeat(11)]);
    const answer = await readWidgetBytes(request, 10, CORS, () => Response.json({ error: "too_large" }, { status: 413 }));
    expect((await refusal(answer)).body).toEqual({ error: "too_large" });
  });
});

describe("checkEscalationFields", () => {
  const { count, keyChars, valueChars, totalChars } = ESCALATION_FIELD_LIMITS;

  it("passes a form the Widget can build, and no form at all", () => {
    expect(checkEscalationFields(undefined)).toBeNull();
    expect(checkEscalationFields(null)).toBeNull();
    expect(checkEscalationFields({})).toBeNull();
    expect(checkEscalationFields({ "f-email": "a@school.edu", "f-desc": "x".repeat(valueChars) })).toBeNull();
    expect(checkEscalationFields(Object.fromEntries(Array.from({ length: count }, (_, i) => [`f-${i}`, "x"])))).toBeNull();
  });

  it("refuses more fields than a form holds", () => {
    const fields = Object.fromEntries(Array.from({ length: count + 1 }, (_, i) => [`f-${i}`, ""]));
    expect(checkEscalationFields(fields)).toBe("too_many_fields");
  });

  it("refuses one value, or one field id, over its length", () => {
    expect(checkEscalationFields({ a: "x".repeat(valueChars + 1) })).toBe("field_too_long");
    expect(checkEscalationFields({ ["k".repeat(keyChars + 1)]: "x" })).toBe("field_too_long");
    expect(checkEscalationFields({ ["k".repeat(keyChars)]: "x" })).toBeNull();
  });

  it("refuses values that each fit and together do not", () => {
    const each = Math.floor(totalChars / 4) + 1;
    const fields = Object.fromEntries(Array.from({ length: 4 }, (_, i) => [`f-${i}`, "x".repeat(each)]));
    expect(each).toBeLessThanOrEqual(valueChars);
    expect(checkEscalationFields(fields)).toBe("form_too_long");
  });

  it("refuses anything that is not an object of text values", () => {
    for (const fields of ["text", 7, true, ["a"], { a: 1 }, { a: null }, { a: { b: "c" } }, { a: ["x"] }]) {
      expect(checkEscalationFields(fields), JSON.stringify(fields)).toBe("not_a_form");
    }
  });
});
