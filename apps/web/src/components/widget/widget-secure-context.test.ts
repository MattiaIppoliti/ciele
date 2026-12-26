import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The Widget runs on http websites too, and there the browser leaves out every
 * API that needs a secure context, also in our own https frame. Calling one
 * throws, so a click does nothing. Each has one module that knows what to do
 * without it, and nothing else the Widget loads may call it.
 */
const SRC = join(__dirname, "..", "..");
const UI = join(SRC, "..", "..", "..", "packages", "ui", "src");
const SECURE_ONLY =
  /\bcrypto\??\.(?:randomUUID|subtle)\b|\bnavigator\??\.(?:clipboard|mediaDevices|serviceWorker|locks|share|credentials)\b/;
const HANDLED = [
  "packages/ui/src/clipboard.ts",
  "apps/web/src/lib/random-id.ts",
  "apps/web/src/components/chat/voice-input-button.tsx",
];

function resolveImport(from: string, specifier: string): string | null {
  const ui = specifier.match(/^@agent-hub\/ui(?:\/(.+))?$/);
  const base = ui
    ? join(UI, ui[1] ?? "index")
    : specifier.startsWith("@/")
      ? join(SRC, specifier.slice(2))
      : specifier.startsWith(".")
        ? join(dirname(from), specifier)
        : null;
  if (!base) return null;
  const candidates = [".ts", ".tsx", "/index.ts", "/index.tsx"].map((end) => base + end);
  return candidates.find((file) => existsSync(file)) ?? null;
}

/** Every module of ours that the entry loads, itself and dynamic imports included. */
function loadedFrom(entry: string): Map<string, string> {
  const sources = new Map<string, string>();
  const queue = [entry];
  for (let file = queue.pop(); file; file = queue.pop()) {
    if (sources.has(file)) continue;
    const source = readFileSync(file, "utf8");
    sources.set(file, source);
    const code = source.replace(/^(?:import|export) type [^;]*;/gm, "");
    for (const [, specifier] of code.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)) {
      const next = resolveImport(file, specifier);
      if (next) queue.push(next);
    }
  }
  return sources;
}

describe("the Widget on an http website", () => {
  it("calls no API that only a secure context has", () => {
    const sources = loadedFrom(join(SRC, "components/widget/widget-chat.tsx"));
    sources.set("widget.js", readFileSync(join(SRC, "..", "public", "widget.js"), "utf8"));
    const names = new Map([...sources].map(([file, source]) => [relative(join(SRC, "../../.."), file), source]));
    // The walk reached the lazy views and the shared package.
    expect([...names.keys()]).toEqual(
      expect.arrayContaining(["apps/web/src/components/widget/widget-escalation.tsx", ...HANDLED])
    );
    const offending = [...names]
      .filter(([name, source]) => !HANDLED.includes(name) && SECURE_ONLY.test(source))
      .map(([name]) => name);
    expect(offending).toEqual([]);
  });
});
