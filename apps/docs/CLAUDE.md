# apps/docs, `@agent-hub/docs`

Public documentation site, built on Fumadocs (`fumadocs-core` / `fumadocs-mdx` /
`fumadocs-ui` / `fumadocs-openapi`).

## Commands

```bash
pnpm --filter @agent-hub/docs typecheck   # tsc --noEmit
pnpm --filter @agent-hub/docs lint        # eslint
pnpm --filter @agent-hub/docs test        # MDX block parser + check:ste + check:links
pnpm --filter @agent-hub/docs check:ste   # ASD-STE100 structure over the English pages
pnpm --filter @agent-hub/docs check:links # every internal link resolves to a page
pnpm --filter @agent-hub/docs translate:docs  # regenerate it/es/fr/de (add --dry to preview)
```

`test` chains all three, so CI's `turbo run test` gates the prose the same way it gates the code.
Run the two checkers directly while iterating, they are instant and name the offending sentence.

Dev server: Browser pane, config `docs` (port 3200).

## Conventions

- Content is MDX under the Fumadocs source directory; the route tree is derived from it, adding
  a page means adding a file plus its `meta.json` entry, not a React route.
- **Keep this site level with `main`, in the same PR.** A change to what a reader can see (a
  console route, a widget behavior, a CLI or MCP command, an API endpoint, an env var, a
  self-host or desktop step) is not finished until the page that describes it is right. Nothing
  in CI catches a stale page, so the `.claude/hooks/propose-docs-updates.mjs` Stop hook asks once
  per session when the tree touches the product surface and `content/` is untouched. Answering it
  with "a reader would notice nothing" is the common and correct answer for a refactor: the manual
  gets worse when it grows a page per commit. What earns an edit is behavior, a renamed route or
  nav label, a changed default, a claim on an existing page that is now false.
  The routine: edit the English page → `pnpm --filter @agent-hub/docs translate:docs` →
  `check:ste` + `check:links`.
- **Only ever write English.** `page.mdx` is the source of truth; `page.it.mdx`, `.es`, `.fr`, `.de`
  and every `meta.<lang>.json` are **generated** by `scripts/translate-docs.mjs` (Lara Translate) and
  committed. After editing or adding an English page, regenerate with
  `pnpm --filter @agent-hub/docs translate:docs`; the run is incremental
  (`scripts/.translation-cache.json` keyed by source hash), so it only touches what changed. `--ui`
  also regenerates `src/lib/ui-strings.ts`. **Never hand-edit a locale file**: the next run
  overwrites it. The Lara access key comes from `LARA_ACCESS_KEY_ID` / `LARA_ACCESS_KEY_SECRET` in
  the environment or in `apps/docs/.env.local`, which `.gitignore` excludes. It is never committed
  and never belongs in `.env.example`.
- **Two gates, both inside `test` and therefore inside CI**:
  `check:ste` (ASD-STE100 structure: no sentence over 25 words, no semicolons in prose) and
  `check:links` (every internal `/path` resolves to a page). Both read English pages only. The
  controlled vocabulary they do *not* enforce is in [`STE-TERMS.md`](STE-TERMS.md), read it before
  naming a domain concept, and note its two rules that bite most: **delete** only when data goes
  away, **remove** when a connection is detached, and interface labels stay in English inside
  `**bold**` so the translator leaves them alone.
- The parser that protects code fences, JSX, diagrams, interface labels and YAML scalars is
  `scripts/mdx-blocks.mjs`, covered by `scripts/mdx-blocks.test.mjs`, including a round-trip over
  the whole English corpus. Touch the parser, run the test.
- Locale routing: `src/lib/i18n.ts` is the config **and nothing else** (the edge middleware imports
  it); the translated UI chrome lives in `src/lib/i18n-ui.ts`, which only the root layout imports.
  English keeps the bare paths (`hideLocale: 'default-locale'`); `/llms.txt`, `/llms-full.txt` and
  the `.md` endpoints stay English-only and are excluded from the middleware matcher.
- **There is no generated source map.** `src/lib/source.ts` declares the collection with
  `fumadocs-mdx/macro`, and the bundler expands it, so a new page needs no codegen step. Page bodies
  load on demand: `await page.data.load()` returns `body` and `toc`.
- **The layout is Fumadocs' Spacious** (`fumadocs-ui/layouts/spacious`, with its own CSS import in
  `global.css`). The window scrolls, not the panel. What this site adds hangs off the layout's
  variables rather than its class names: the bottom fade follows `--fd-sidebar-col`, and the Ask AI
  drawer reserves its room with padding on `<html>`.
- **`/` is a React page, not MDX** (`src/app/[lang]/(home)/`, on Fumadocs' `HomeLayout`). Its cards take
  title and description from the page they open, so only the few strings in `src/lib/home-strings.ts`
  need all five languages, and those are written by hand. A card whose page was renamed fails the
  build. The home page has no Markdown twin: an agent that asks for it gets the `llms.txt` index.
- **Fumadocs reads the pathname from `docs-providers.tsx`, not from Next.** English is prerendered at
  `/en/…` and served on the bare path, so Next's `usePathname` differs between server and browser.
  Going back to `fumadocs-ui/provider/next` fails hydration on every English page.
- **Agents read this site three ways**: the `.md` and `llms*.txt` endpoints, `Accept: text/markdown`
  on a page's own URL (`src/middleware.ts`), and the public read-only MCP server at `/api/mcp`.
- **Search has two indexes** (`src/lib/search.ts`): English is stemmed, the other locales are not.
- Shared primitives come from `@agent-hub/ui`; don't fork them here. `global.css` must keep its
  `@source "../../../../packages/ui/src"` line, Tailwind v4 only scans this app's own tree, so
  without it any utility used *only* inside the shared package is never generated and the component
  renders unstyled (this silently broke `CopyFeedbackIcon`: its grid overlay collapsed and the check
  mark wrapped onto its own line).
- This is end-user product documentation. Internal engineering docs belong in `/docs`, and
  agent-facing guidance belongs in a `CLAUDE.md`. **One carve-out**:
  `content/docs/self-hosting/architecture/` is contributor-facing architecture documentation,
  self-hosters and OSS contributors need it, and it ships in the public mirror. It is the reader-
  facing counterpart to [`docs/ARCHITECTURE.md`](../../docs/ARCHITECTURE.md) and to the
  `/visualize-repo` layer in `.agent-native/visual-docs/repo-overview/plan.mdx`; a change to one
  of the three should update the others. Keep it describing an **OSS checkout**, never enumerate
  the enterprise internals under `ee/`, which the mirror strips.
- **Diagrams** use `<Mermaid chart={...} title="..." />` (`src/components/mermaid.tsx`), registered
  globally in `src/components/mdx.tsx`, no per-page import.
  `mermaid` is a dynamic `import()`, so only pages with a diagram pay for it. The component renders
  hand-drawn (`look: 'handDrawn'`, Excalidraw-style) with a deterministic seed hashed from the chart
  source, letters it in the `--font-sketch` handwriting face (`Architects_Daughter`, declared in
  `app/layout.tsx`), pulls its palette from the live `--color-fd-*` tokens so both themes come from
  one source of truth, and puts a "Mermaid" copy-source button in each figure's top-right corner.
  Authoring constraints:
  - **Width.** Diagrams render at natural size and scroll inside their figure if wider, the figure
    itself never exceeds the prose column (~800px at 1440px viewport). Prefer `flowchart TB`, short
    labels, and **≤3 nodes per rank**. A 4-node rank almost always overflows: pull the first node out
    of the subgraph instead. An LR chain of 5+ ranks overflows too, use TB. `erDiagram` fans out
    very wide; a flowchart with `-->|"has many"|` labels is usually narrower. The hand-drawn look
    adds ~15px, so leave headroom.
  - **No hardcoded colors** (`classDef fill:`, `rect rgb(...)`), the component re-renders on theme
    change and literal colors break one of the two themes.
  - `direction` **inside a subgraph is ignored** once an edge crosses that subgraph's boundary;
    without it the parent `TB` ranks unconnected siblings side by side, which is usually what you
    want anyway.
  - **Keep it linear.** Prefer a single spine with short branches over a mesh. Never point an edge at
    a `subgraph` id, mermaid draws it from the group's border, so it reads as an arrow starting from
    nowhere; target the nodes instead. Use a subgraph only when the box genuinely *labels* parallel
    paths (the read-vs-write diagram in `request-flows.mdx` earns one; a layered stack does not).
    A cross-link between two otherwise independent chains will distort the whole layout, state the
    relationship in prose instead.
  - **`sequenceDiagram` does not get the hand-drawn look**: mermaid 11 only applies `look` to
    diagrams on its unified renderer (flowchart, class, state). Sequence diagrams also run wide with
    5+ participants. Use one only when the ordering genuinely is the point.
