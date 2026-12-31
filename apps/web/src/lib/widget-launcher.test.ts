import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { WINDOW_CORNER_RADIUS } from "./widget-style";
import { READY_MESSAGE } from "./widget-triggers";

const LAUNCHER = readFileSync(join(__dirname, "..", "..", "public", "widget.js"), "utf8");

type Listener = (event: unknown) => void;

/** An event target with the few element fields the launcher touches. */
function node(extra: Record<string, unknown> = {}) {
  const listeners: Array<[string, Listener]> = [];
  return {
    style: {},
    isConnected: true,
    addEventListener: (type: string, listener: Listener) => void listeners.push([type, listener]),
    fire: (type: string, event: unknown = {}) => {
      for (const [name, listener] of listeners) if (name === type) listener(event);
    },
    setAttribute: () => {},
    getAttribute: () => null as string | null,
    appendChild: () => {},
    remove: () => {},
    focus: () => {},
    matches: () => false,
    ...extra,
  };
}

/** Runs `public/widget.js` on a page, with the frame's inbox in the open. */
async function launch(
  config: Record<string, unknown> = {},
  { mode = null, innerWidth = 1280 }: { mode?: string | null; innerWidth?: number } = {}
) {
  const inbox: unknown[] = [];
  const contentWindow = { postMessage: (message: unknown) => void inbox.push(message) };
  const frame = Object.assign(node({ contentWindow }), { src: "" });
  const button = node();
  const classes = new Set<string>();
  const themeChanged: Array<() => void> = [];
  const location = { href: "http://shop.example.com/fees", hostname: "shop.example.com" };
  const page = node({
    location,
    innerWidth,
    matchMedia: () => ({ matches: false, addEventListener: () => {} }),
  });
  const document = {
    currentScript: {
      src: "https://ciele.test/widget.js",
      getAttribute: (name: string) => (name === "data-assistant" ? "a1" : name === "data-mode" ? mode : null),
    },
    readyState: "complete",
    documentElement: { classList: { contains: (name: string) => classes.has(name) }, getAttribute: () => null },
    head: node(),
    // Chromium fires `load` for about:blank in the same step as the insertion.
    body: { appendChild: (child: unknown) => void (child === frame && frame.fire("load")) },
    createElement: (tag: string) => (tag === "iframe" ? frame : tag === "button" ? button : node()),
  };
  runInNewContext(LAUNCHER, {
    window: page,
    document,
    location,
    URL,
    setTimeout: () => 0,
    clearTimeout: () => {},
    history: {},
    MutationObserver: class {
      constructor(changed: () => void) {
        themeChanged.push(changed);
      }
      observe() {}
    },
    fetch: async () => ({ ok: true, status: 200, json: async () => config }),
  });
  await new Promise((resolve) => setImmediate(resolve));
  return {
    inbox,
    frame,
    button,
    location,
    ready: (source: unknown = contentWindow) => page.fire("message", { data: READY_MESSAGE, source }),
    goDark: () => {
      classes.add("dark");
      for (const changed of themeChanged) changed();
    },
  };
}

const report = (trigger: string) => ({
  type: "ciele:trigger",
  trigger,
  url: "http://shop.example.com/fees",
  elapsedSeconds: undefined,
});

describe("the launcher script", () => {
  it("keeps an early page load until the chat listens, and delivers it once", async () => {
    const page = await launch({ proactiveTriggers: ["page_load"] });
    expect(page.frame.src).toContain("https://ciele.test/widget/a1?launcher=1");
    page.frame.fire("load");
    expect(page.inbox).toEqual([]);

    // The host page moved on in the meantime; the report did not.
    page.location.href = "http://shop.example.com/contact";
    page.ready();
    page.ready();
    page.frame.fire("load");
    expect(page.inbox).toEqual([report("page_load")]);
  });

  it("does the same for a chat opened before its frame is there", async () => {
    const page = await launch();
    page.button.fire("click");
    expect(page.inbox).toEqual([]);
    page.ready();
    expect(page.inbox).toEqual([report("chat_open")]);
  });

  it("reports at once when the chat already listens", async () => {
    const page = await launch();
    page.ready();
    page.button.fire("click");
    expect(page.inbox).toEqual([report("chat_open")]);
  });

  it("does not take another frame on the page for its own", async () => {
    const page = await launch({ proactiveTriggers: ["page_load"] });
    page.ready({});
    expect(page.inbox).toEqual([]);
  });

  it("tells the chat a theme the page changed to while the frame loaded", async () => {
    const page = await launch();
    page.goDark();
    expect(page.inbox).toEqual([]);
    page.ready();
    expect(page.inbox).toEqual([{ type: "ciele:theme", theme: "dark" }]);
  });

  it("throws nothing on a host page that took the frame away", async () => {
    const page = await launch({ proactiveTriggers: ["page_load"] });
    page.ready();
    // A removed frame has no window: the config turned the launcher off, or
    // the site replaced the body on a route change.
    Object.assign(page.frame, { contentWindow: null });
    expect(() => {
      page.goDark();
      page.button.fire("click");
    }).not.toThrow();
  });
});

describe("the corners of the launcher's window", () => {
  const css = async (windowCorners?: string, options?: Parameters<typeof launch>[1]) =>
    ((await launch({ style: { windowCorners } }, options)).frame.style as { cssText: string }).cssText;

  it("uses the same radius as the app for every choice, in both layouts", async () => {
    for (const [corners, radius] of Object.entries(WINDOW_CORNER_RADIUS)) {
      expect(await css(corners)).toContain(`border-radius:${radius}px`);
      if (radius) expect(await css(corners, { mode: "drawer" })).toContain(`border-radius:${radius}px`);
    }
  });

  it("changes nothing until a choice is published, or for an unknown one", async () => {
    for (const corners of [undefined, "wavy", "toString"]) {
      expect(await css(corners)).toContain("border-radius:16px");
      expect(await css(corners, { mode: "drawer" })).toContain("height:100vh;bottom:0;right:0;border-radius:0;");
    }
  });

  it("lifts a rounded side panel off the edges, but not on a phone", async () => {
    expect(await css("rounded", { mode: "drawer" })).toContain("height:calc(100vh - 16px);bottom:8px;right:8px;");
    expect(await css("rounded", { mode: "drawer", innerWidth: 390 })).toContain("bottom:0;right:0;border-radius:0;");
  });
});
