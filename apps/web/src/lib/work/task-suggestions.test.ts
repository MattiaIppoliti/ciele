import { afterEach, expect, it, vi } from "vitest";
import { requestSuggestions } from "./task-suggestions";

const ask = () => requestSuggestions({ source: "text", text: "Notes" }, new AbortController().signal);
const answers = (response: Response | Error) =>
  vi.stubGlobal("fetch", vi.fn(async () => {
    if (response instanceof Error) throw response;
    return response;
  }));
afterEach(() => vi.unstubAllGlobals());

it("answers the list, or the refusal in its own words", async () => {
  answers(Response.json({ suggestions: [] }));
  expect(await ask()).toEqual({ ok: true, suggestions: [] });
  answers(Response.json({ error: "The daily AI budget is reached. Try again tomorrow." }, { status: 400 }));
  expect(await ask()).toEqual({ ok: false, error: "The daily AI budget is reached. Try again tomorrow." });
});

it("says something useful for a gateway page and a lost connection", async () => {
  answers(new Response("<html>504</html>", { status: 504 }));
  expect(await ask()).toEqual({ ok: false, error: "Could not suggest tasks. Try again." });
  answers(new TypeError("fetch failed"));
  expect(await ask()).toEqual({ ok: false, error: "Check your connection, then try again." });
});
