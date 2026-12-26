import { createElement, Suspense } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { GeneratedAvatar } from "./generated-avatar";

// Next's bundler swaps this in for the App Router; bare Node gets the Pages
// Router version, which never suspends.
vi.mock("next/dynamic", async () => {
  const dynamic = await import("next/dist/shared/lib/app-dynamic");
  return { default: dynamic.default };
});

describe("GeneratedAvatar", () => {
  // The first render of each always suspends: its chunk has not loaded yet.
  it.each([false, true])("keeps a loading chunk (animated: %s) from suspending the page", (animated) => {
    const html = renderToString(
      createElement(
        Suspense,
        { fallback: "page skeleton" },
        createElement(GeneratedAvatar, { seed: "member", animated }),
      ),
    );
    expect(html).toContain('data-slot="generated-avatar"');
    expect(html).not.toContain("page skeleton");
  });
});
