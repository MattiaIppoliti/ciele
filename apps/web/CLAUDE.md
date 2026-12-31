# apps/web, `@agent-hub/web`

The tenant-facing product (`ciele.app`). Next.js 16 App Router, React 19, Tailwind v4,
shadcn/ui on Base UI. Admin console under `src/app/(admin)/`, widget runtime under
`src/app/widget/` + `src/app/api/`.

## Commands

Run from the repo root (turbo) or from here (direct):

```bash
pnpm --filter @agent-hub/web test        # vitest run
pnpm --filter @agent-hub/web typecheck   # tsc --noEmit
pnpm --filter @agent-hub/web lint        # eslint
```

Single test file: `pnpm --filter @agent-hub/web exec vitest run src/lib/escalation.test.ts`.

Bundle size (Next 16 prints none, and `@next/bundle-analyzer` does not work under Turbopack,
see [`docs/runbooks/bundle-measurement.md`](../../docs/runbooks/bundle-measurement.md)):

```bash
pnpm --filter @agent-hub/web measure:bundle   # first-load gz per prerendered route (needs a build)
pnpm --filter @agent-hub/web measure:document # HTML + RSC payload per route; its 3 budgets run in `build`
pnpm --filter @agent-hub/web analyze          # next experimental-analyze -o
pnpm --filter @agent-hub/web attribute home   # per-module buckets; ratios only, not absolute KB
```

Admin performance ([`docs/runbooks/admin-performance.md`](../../docs/runbooks/admin-performance.md)).
The bundle budgets run inside `build`, so they gate CI; the two probes are manual and run
either locally in mock mode or against staging with a Member cookie:

```bash
pnpm --filter @agent-hub/web exec playwright-core install chromium   # once, for the browser probe
pnpm --filter @agent-hub/web check:admin-bundle        # route-increment gzip budgets (needs a build)
pnpm --filter @agent-hub/web check:admin-perf          # mock-mode build + both probes, 20 samples each
ADMIN_PERF_BASE_URL=… ADMIN_PERF_COOKIE=… pnpm --filter @agent-hub/web check:admin-latency
ADMIN_PERF_BASE_URL=… ADMIN_PERF_COOKIE=… pnpm --filter @agent-hub/web check:admin-interactions
```

Dev server: use the Browser pane (`preview_start` with `web`, or `web-demo` for the
Supabase-less mock build), see `.claude/launch.json`. Never `pnpm dev` in a shell.

## Test conventions

- Vitest, `environment: "node"`, `include: ["src/**/*.test.ts"]`, **`.tsx` tests are not
  picked up**. Component behaviour is tested through the plain-TS module it delegates to.
- Tests live next to their subject (`engine.ts` → `engine.test.ts`). Suffixed variants split a
  large surface by concern (`ingest.security.test.ts`, `ingest.crawl.test.ts`).
- `pnpm --filter @agent-hub/web test` is `vitest run` **minus** `**/*.security.test.ts`; those run
  under `test:security`, which `pnpm verify` and CI run as their own turbo task, so a red security
  suite is a red job of its own rather than one line in a long `test` log. Run both when a change
  touches an origin, egress or auth rule.
- `@` resolves to `src/`.

## The chat runtime is a package, not a folder

The runtime lives in [`packages/agent`](../../packages/agent/CLAUDE.md) (`@agent-hub/agent`), with
three entry points: `@agent-hub/agent` (server), `@agent-hub/agent/client` (client-safe) and
`@agent-hub/agent/local-providers` (provider CLIs). Its `exports` map declares only those, so a deep
import into its internals does not resolve, no lint rule needed (ADR-0005). Adding a public
capability = export it from a barrel **and** update `packages/agent/src/interface.test.ts`
deliberately; that test locks the surface.

The runtime is framework-free, so this app hands it the two Next-specific facts it needs by calling
`registerRuntimeHost` in `src/instrumentation.ts`. Anything the runtime needs from Next goes through
a port there, never an import.

## The Developer Panel

Per-page CLI/cURL/MCP snippets (#754/#755). Three conventions decide whether it stays honest:

- **One list.** `EndpointSpec` in `src/lib/api-v1/openapi.ts` carries `domain`, `capability`, `cli`
  and `mcp` beside the fields the OpenAPI document already read (the document builder ignores the new
  four). The MCP *tool name* lives on the domain in `src/lib/developer-panel/domains.ts`, because the
  17 coarse tools map onto the domains (`API_V1_DOMAINS` in `src/lib/api-v1/meta.ts`)
  many-to-one; only the `action` is per-endpoint. Per-domain
  copy (titles, agent prompts, docs links) lives there too, so `buildOpenApiDocument` never carries
  UI strings.
- **Pages declare, they never derive.** `apiDomains` on the `shell/nav.ts` entries, and
  `SETTINGS_API_DOMAINS` in `settings/settings-nav.ts` for Settings' tab routes. No claim
  → no button, which is why `/insights` and SETUP Style show none. Ask
  `panelDomainsForPath(pathname)`, never `apiDomains` directly: claiming a domain and being able to
  present it are two facts, and asking them separately let them disagree.
- **Three drift tests, because the templates are prose about other packages.** `openapi.test.ts`
  derives each endpoint's real capability from the ops its route file references;
  `developer-panel/cli-fidelity.test.ts` reads `packages/cli` and `packages/mcp` **sources** and
  rejects a noun, verb, flag, action or argument that does not exist; `catalogue.test.ts` fails when a
  claimed domain has nothing to present. A wrong snippet is worse than no snippet, someone scripts
  against it. Adding a domain means filling all three or failing CI.

The panel is a client component; the registry imports `@ciele/ops`, so the catalogue is built
server-side and fetched from `/api/developer-panel` on open rather than imported. The one new seam is
the pure builder in `developer-panel/snippets.ts` (placeholder substitution, the absent-CLI case,
body shapes, the deployment's own origin), tested directly, since vitest ignores `.tsx`.

## Motion and press feedback

Four conventions, all of them things this app previously got wrong in enough places that the fix
had to be a shared seam rather than a sweep:

- **Springs in the console come from `src/lib/ease.ts`.** `src/lib/ease.test.ts` asserts the
  damping ratio of every token: nothing may ship overdamped (ζ > 1.1, which settles *slower* than
  critical damping and still never overshoots), and only `SPRING_THROW` may overshoot at all,
  because overshoot belongs to motion a gesture actually threw. Pass a release velocity with it
  (`{ ...SPRING_THROW, velocity }`) or the bounce is arbitrary. The one asked-for exception is
  `SPRING_REFLOW`, fields springing into place while the person resizes the layout (the
  Improvements grouped table and the task views, through `SpringSpan`); it is named in the test.
  The rule covers `components/motion`, `components/shell`, `components/agents` and the admin
  surfaces. It deliberately does **not** cover `components/home`, `components/core` and
  `components/marketing`: those are one-off marketing flourishes whose feel is the point (the home
  cursor runs at `stiffness: 1500`, the magnetic hover at `26.7`), and folding them onto console
  tokens would flatten them into the product. Nothing enforces the split, so when you meet a bare
  literal, check which side of it you are on.
- **Every clickable thing gets a press state.** `<Button>` has one built in; anything else takes
  a utility from `globals.css`: `press` (surfaces, rows, cards), `press-control` (small controls),
  or `press-text` (links and text-only triggers, which dip in tone rather than scale, because
  scaling a run of text reflows it against its neighbours and reads as a wobble). Hover alone is
  not feedback: on touch, where the widget and the marketing site mostly run, it never fires.
  This applies to `(marketing)` as much as the console. The exception is the decorative console
  mock on the home page (`home/app-preview.tsx`, `home/preview-panes.tsx`): it is a drawing of a
  UI, and its 30-odd fake rows should not answer a press as though they were real.
- **Gesture maths is pure and tested.** `packages/ui/src/resize-geometry.ts` (grab offset,
  rubber-band), `components/motion/projection.ts` (momentum projection, snap choice) and
  `components/shell/sidebar-drag.ts` (arm-then-commit). A drag that reads `e.clientX` straight
  into a width is missing the grab offset and will jump by up to 6px on the first move.
- **Enter and exit take the same path.** A surface that slides in from an edge leaves toward it.
  Where the parent owns mounting and `AnimatePresence` does not fit, `components/motion/
  use-exit-transition.ts` holds the unmount open long enough for the exit to play.

**Sound and haptics come from the same seam as press feedback** (`@agent-hub/ui/feedback`, spec
#817): the shared `Button` carries `data-foley-press`/`-release`, switches and checkboxes carry
`data-foley-toggle` (bare for on/off, or naming an interaction, `switch`, for a radio option that has
no off), and code plays the rest through `useFeedback().play(...)` inside a component or
`playFeedback(...)` from a plain module or an event handler with no tree at hand (the `toast`
facade, a stream consumer, a drag's release); both are no-ops where no provider is mounted. Never import `@foleyjs/core` or `web-haptics` directly and never call Foley's `bind()`,
the module has its own binder (it reads `aria-checked`, honours `data-foley-silent` and mute). The
provider is mounted **per segment**, never in the root layout, so a surface is silent because
nothing above it mounts one: the two route groups mount it, and `widget/layout.tsx` mounts its own
for the two chat cues, which leaves the auth pages and anything added later silent by
construction. `src/lib/feedback-mount.test.ts` asserts all four facts. Inside the widget only
sending a message and receiving an answer sound, and both are performed in Foley's `mechanical`
identity, the one exception to the product's `soft`: a Visitor on somebody else's page did not
choose Ciele, so the bar for adding a cue there is higher than in the console. Decorative mocks and
demos sit under `data-foley-silent`.

**Dynamic text rolls through Scritto** (`components/motion/roll-in-text.tsx`, `RollingNumber` for
counts). Anything that can change while the page is open goes through `RollInText`: a status badge,
a count, a timestamp, a name that can be renamed, a label that switches (Save → Saved). Static copy
(descriptions, help text, paragraphs) stays plain, because every glyph becomes its own span and a
paragraph loses its kerning and wraps only between words. In a table, list or card grid wrap each
row in `<RollRow index={i}>`: the first `ROLL_ENTRANCE_ROWS` (10) roll in when the list appears, later
rows render plainly, and every cell rolls whenever its value changes. Text that does not roll in stays plain
DOM until its value changes, because Scritto and Torph measure the layout per element and a board of
80 rows blocked the main thread for over half a second on opening. The shared `motion/table.tsx`
does this for its rows and rolls a plain `accessor` value on its own.

Reduced motion substitutes, it does not delete: the sheet cross-fades instead of sliding, `press`
swaps its scale for an opacity change. The **animated icon set** (`ciele-animated-icons`, via
`components/ui/animated-icon`) is deliberately left running under `prefers-reduced-motion`: those
are small pointer-triggered glyph state changes, not vestibular motion, and several controls use
them to signal what they do. Do not add a blanket `* { animation: none }`. The navigation is the
exception: the sidebar, top bar, Settings rail and marketing header draw their icons with
`components/ui/nav-icon` (PixilUI, CSS only), which stops under reduced motion by itself. A new nav
entry needs a line in `components/ui/icons/nav-icons.ts`, which `nav-icons.test.ts` checks.
`components/ui/state-icon` draws PixilUI's waiting, working, done and failed states. PixilUI reads
`data-state` from **any ancestor**, so never put one of those values on a wrapper around other icons.

**Motion that starts by itself on a public page answers the pause control** (WCAG 2.2.2).
`components/home/motion-toggle.tsx` sits in the marketing shell, so every page in the
`(marketing)` group has it (the 404 page does not), and
`components/home/motion-pause.ts` holds its state for the visit (session storage, declared in the
cookie notice). A JavaScript loop reads it through `useShouldAnimate` or `useAmbientActive` in
`components/home/use-in-viewport.ts`; a CSS loop is listed in the `[data-motion-paused]` rule in
`(marketing)/home.css`, which holds it with `animation-play-state` and does not remove it. A scripted
demo settles on its finished frame when paused, because a turn frozen mid-thought keeps pulsing.
Pointer-driven motion (the gaze, the parallax) and entrances under five seconds are not on the list.

## The bottom-right corner has one owner

`components/notifications/notification-dock.tsx` is the only thing that positions anything in that
corner: it holds the fixed inset, the right-rail offset (`--right-rail-width`, so a docked Preview
is never covered), the save-bar offset (`--bottom-bar-inset`: a sticky bottom action bar takes
`ref={bottomBarRef}` from `components/shell/bottom-bar.ts`, or the banner covers its buttons) and the order of its occupants. Two today, and the order is forced: the
notification banner fans out *upward* out of its own footprint, so it has to sit above the
ingestion activity card or it expands over it. A third occupant joins the dock rather than
declaring its own `fixed bottom-*`.

The banner shows **Member Notifications only**; an Alert reaches it as one. `/api/notifications/pulse`
answers the newest row's id and nothing else, and a new id refreshes the shell, which is also what
moves the badge. Who hears what is decided by triggers on `member_notifications`: a writer inserts the
row (`lib/work-notify.ts`) and calls `wakeMemberMail()`, and never sends an email itself.

Below `sm` the banner rests as its count and label alone (`compactBelowSm` on `NotificationStack`,
the classes in `components/motion/notification-stack-compact.ts`): the resting card covered the
bottom third of a phone. A tap or focus fans the whole stack out, and a press outside it puts it
back. The compact form is CSS, `max-sm:` variants applied while the stack is at rest, so it changes
none of the dock's insets and needs no viewport read in JavaScript.

The **ingestion activity card** (a crawl or an Application Import in flight) is a poll, not a
stream: crawl progress is written by whichever worker or cron tick advances it, so there is nothing
to hold open. It only runs while something is in flight, which is two facts the client does not
have to guess, `reads.ingestionInFlight()` in the shell (a `pageSize: 0` tally, so a reload
mid-crawl brings the card back) and the `@/lib/ingestion-bus` signal every place that starts
knowledge work fires. The bus carries no payload on purpose: what started is the server's answer,
and an "Add website" has no Source id to hand over yet. Merge, ordering, copy and the linger policy
are pure in `lib/ingestion-activity.ts`; the read is `lib/ingestion-activity-read.ts`, and both are
tested, because vitest ignores the `.tsx`.

**A run's unit is not its row, and the card counts both.** A crawl produces pages and has one row,
an Import produces documents and has one row each, so the header counts the run's own unit
(`done`/`total`) while the "+27 queued" footer counts rows. Collapsing the two gave a crawl a
header of "0/1" for twenty minutes. The page numbers are real: the finalizer in
`packages/agent/src/ingest.ts` writes `crawlStagedPages` every ten pages it stages and
`crawlTotalPages` once the crawl's last dataset window is in hand, which is the first moment a
denominator exists that progress can actually reach, so a windowed provider shows a bare count
until its final pass. `crawlStagedPages` is display-only and deliberately separate from
`crawlIngestedPages`: that one is the resume arithmetic, and moving it mid-window would make a
crash resume double-count.

## Settings, preferences and dates

- **Settings is a page area** (`/settings/*`), not a dialog. `settings-nav.ts` is the one list of tabs
  and who opens each; `settings-index.ts` holds every row's label and helper text by id, read by both
  `SettingsRow` and Quick search. A new setting is an entry there plus a `SettingsRow`. A
  `SettingsCard` must not clip, or a Select inside it sizes its menu to the clip.
- **Looks live in the browser** (`lib/appearance/preferences.ts`, applied before paint). The date
  format is a cookie, because server components print dates too. The sidebar is
  `profiles.sidebar_preferences`, so it follows the person across devices.
- **Print a date through `useDates()` or `await serverDates()`**, never `toLocaleDateString`; a guard
  scan in `date-format.test.ts` fails on the latter. Exports and the widget keep fixed formats.
- **A new nav entry needs a group** in `sidebar-preferences.ts` (`SIDEBAR_GROUPS`); its test fails
  otherwise. A stored sidebar shows an unknown page beside its default neighbour.
- **Outside the console, branding goes through `lib/branding.ts`** and `brandMemberEmail`. Both do
  nothing until the Organization turns it on, and images are storage paths, never URLs.

A tab's page is `export default settingsTabPage("<slug>", async function Page(member, props) { … })`
(`lib/settings/require-tab.ts`), so its body cannot run for a refused Member. Never call `redirect()`
or `notFound()` in a settings page: these pages stream, and the test beside the wrapper walks them.

## Navigation links are IntentLinks

A link to a console page is `components/ui/intent-link.tsx`, not `next/link`: it fetches the whole
page while the pointer, finger or focus rests on it, so the click shows the page and not its
`loading.tsx`, which React holds for 300 ms once shown. Three rules follow.

- **A page render must not write.** A hover starts one. Read first and call the operation only when
  there is something to change, as `lib/teammates/ciele-ai.ts` does.
- **A stylesheet only one page imports undoes it.** The browser fetches it during the navigation and
  the skeleton comes back; import it from the route group's layout instead (`(admin)/layout.tsx` does
  for the chart styles, `(marketing)/layout.tsx` for the change log).
- **An entrance animation counts as navigation time.** The page is there but cannot be read:
  `page-reveal-timing.ts` and `TITLE_ROLL_MS` are short for that reason.

## What a first visit downloads

A public page is measured by what it fetches before anyone touches it. Four rules keep it small.

- **A link on a public page is `components/marketing/site-link.tsx`.** `next/link` fetches every
  linked page as it scrolls into view; this one waits for a hover, focus or press.
- **Nothing heavy in the root layout or the shared header and footer.** motion, zod and the like
  reach every page from there. `app-interactions.tsx` shows the pattern: mount a light listener and
  load the rest on first use. End such an import in `.catch(nothing)` (`lib/optional-part.ts`): without
  it a dropped connection replaces the whole page with an error.
- **What sits below the fold loads near the viewport**, through `useOnceInViewport`: the chat demos,
  the highlighted code.
- **The largest text on a page has no entrance animation.** Text that starts at opacity 0 is the
  last thing a visitor sees, and the browser reports it that way.

## Every route has its own loading.tsx

**Every `page.tsx` rendered on request has its own `loading.tsx`, and
`src/lib/loading-coverage.test.ts` fails if that stops being true.** Adding a
route means adding its boundary in the same change.

Without one the router holds the *previous* page on screen until the server
answers, so the click that started the navigation looks like it did nothing.
Nineteen of forty-five console segments were bare before this.

- **Own, not inherited.** The test rejects a page covered only by an ancestor.
  `(admin)/loading.tsx` would otherwise "cover" every new console route while
  showing a dashboard-shaped skeleton on a settings form.
- **Delete it with the route.** The same test catches an orphan. This already
  shipped once: an upstream change removed `(admin)/projects` and left its
  boundary behind, which broke `typecheck` on a generated route type.
- **Use the shared skeletons**, don't hand-draw one per route:
  `components/route-skeleton.tsx` (`list` / `grid` / `form` / `prose` / `hero`),
  `components/auth-skeleton.tsx` for the routes outside the admin shell, and
  `components/widget/widget-skeleton.tsx` for the embedded widget. A boundary is
  then a four-line file. `src/lib/route-skeleton.test.ts` server-renders all of
  them, because a skeleton that throws turns a slow navigation into an error page.
- **Unless the shape is wrong.** A shared variant is only right when the page
  has its geometry: `form` and `grid` are full-width and left-aligned, so a
  centred `max-w-2xl` column or a page with a side rail jumps when it streams
  in. Those mirror the page's own container classes instead (the review, SETUP
  picker, Flow builder, help desk and Improvement detail boundaries).
  `src/lib/loading-render.test.ts` server-renders every `loading.tsx`, so a
  hand-written one is held to the same bar.
- **A `loading.tsx` also wraps the nested layouts below it**, not only its own
  page. `assistants/loading.tsx` is what paints while `[id]/layout.tsx` awaits
  the Assistant, before any section's own boundary can mount, so it has to be
  shaped like an Assistant, not like the list it sits beside.

- **Never on a prerendered public page.** React puts the skeleton first in that
  HTML and hides the finished page behind it until the scripts have run, so the
  CDN's instant answer shows grey bars. The `(marketing)` group has none, except
  `newsletter/confirm`, which is rendered on request; the same test holds both.

Routes whose shape is genuinely distinctive (Inbox's three panes, the assistant
editor) keep their own hand-written skeleton too.

## Boundaries the linter enforces

These are ESLint errors, not style preferences (`eslint.config.mjs`):

- **No browser Supabase client.** `createBrowserClient` from `@supabase/ssr` is banned in
  `src/components/**` and `src/app/**`; session mutation goes through a Server Action or the
  cookie-scoped server client.
- **Design tokens in class strings.** `shadow-sm|md|lg|xl|2xl` and `text-[Npx]` are refused in any
  string literal, through `designTokenRules()` from `@agent-hub/eslint-config/design-tokens`. Use
  `shadow-light`/`shadow-strong` and `text-2xs`. `components/{home,marketing,auth}` may keep raw
  shadows, `components/{charts/beui,spectrumui}` pixel sizes. Why, and the rest of the system:
  the root [`DESIGN.md`](../../DESIGN.md).

## Data access

Everything goes through the `Db` seam in `@agent-hub/db`, never a raw Supabase query in a page
or component. **Domain types come from `@agent-hub/core`, operations from `@agent-hub/db`**
(ADR-0019): the db barrel does not re-export the vocabulary. Every read is org-scoped by Postgres
RLS; with no Supabase env the app falls back to the in-memory mock db, which is how `web-demo` runs.

- The shell fires no Server Action on its own. What the layout, the top bar or a provider needs is
  read on the server and passed down, or fetched from a route handler (`/api/operator-presence`,
  `/api/thread-preferences`): an action's response is applied by the router, and one in flight while a
  page streams `notFound()` crashes the console. Every console handler starts
  with `consoleSession(request)`, which refuses another site's page on a write, and runs an operation
  with `runConsoleOperation` (`lib/console-route.ts`); `console-route.security.test.ts` fails on a new
  write that does neither.
- `serveAdminDownload` takes its Capability from the route, and every path that requests, lists or
  delivers an Insights export asks `insightsExportRefusal`.
- A local-storage key scoped by an id ends its prefix in `.` (`withdrawableKeys` in `lib/cookie-consent.ts`).

## The widget

- What can open a Conversation goes through `components/widget/widget-lane.ts` (`lane.request`,
  `lane.trigger`), never through the `conversationId` state: the server opens one for any request that
  names none, so the lane holds requests until the resume is decided. Use `enterConversation` where the
  Visitor engaged; `setConversationId` alone does not remember it for the next page.
- The Widget runs on http websites, where a frame has no secure context even when it is https. No
  `crypto.randomUUID`, `navigator.clipboard` or `navigator.mediaDevices` in anything it loads: use
  `lib/random-id.ts` and `writeClipboard` from `@agent-hub/ui/clipboard`, and leave the control out
  otherwise. `widget-secure-context.test.ts` walks its imports.
- `public/widget.js` posts into the frame only after the chat says `ciele:ready`; what happens before
  waits. The frame's `load` event is not that signal, it also fires for the empty page before the chat.
- A route that finds or opens a Conversation resolves who speaks with `widgetSubject`, never the body's
  `visitorId`; one that can create it also calls `addIdentityClaim`.
- `lib/widget-frame-policy.ts` keeps a policy for 60 seconds per Assistant. The middleware sets it for
  every method, because Next answers a form POST with the page.

## Accounts and invitations

An invitation that names an address never takes a password from whoever holds the link:
`join/actions.ts` mails a recovery link. The one direct path is `accountsConfirmWithoutMail()`.
`/auth/reset` needs the marker from `lib/auth/reset-marker.ts` as well as a session; build links to it
with `resetPath(next)`, and send a failed link through `failedLinkPath()`:
the middleware lets a signed-in visitor onto `/login*` for that notice only (`signedInLoginDestination`).

## The public demo

`NEXT_PUBLIC_CIELE_DEMO=1` with no Supabase env turns the console into the public demo: no sign in,
the sample company Acme (`packages/db/src/public-demo-seed.ts`), no model and no outgoing call.
Everything it adds is in `src/lib/demo/`. Four rules:

- **It never writes.** All visitors share one process, so `readOnlyDb` and `demoDecision` (called by
  the middleware) refuse every mutation with "Demo: changes are not saved". A new Server Action that
  bypasses `orgMutation` and the `Db` seam calls `refuseInPublicDemo()` first.
- **Chats are scripted.** `scripts.ts` holds one answer per preset message and the generic answers
  for typed text. Numbers in a script must match the seed. `answers.ts` holds the Inbox draft, the
  summary and the suggested Tasks, reached through `/api/demo/answer` (the middleware rewrites to it),
  and `flow-test.ts` the Flow Test; each says `SAMPLE_NOTE` where a person reads it.
- **It ships with the product.** Vercel republishes demo.ciele.app on every push to `main`, so a
  feature brings its demo in the same pull request: sample rows for Acme in `public-demo-seed.ts`,
  and a scripted answer when it answers with AI. Two tests hold this:
  `packages/db/src/public-demo-seed.test.ts` (a new store collection with no rows) and
  `lib/demo/coverage.test.ts` (a new writing route the gate refuses). **They cannot see a new field on
  a row that exists** (a status, a note, a rating): seed it by hand and look at the page with
  `NEXT_PUBLIC_CIELE_DEMO=1 pnpm exec next dev`. After each publication `scripts/check-demo.mjs`
  opens every page.
- The public site links to it through `LIVE_DEMO_URL` in `lib/demo/mode.ts`, never a literal.

## Mutations

Server Actions live in `src/app/actions.ts`, `src/app/auth/actions.ts`, and route-local
`actions.ts` files. After a mutation, revalidate by **path**, not tag (ADR-0005), and do it
**synchronously inside the action**: only then does the response carry the refreshed tree back,
which is what lets client components drop `router.refresh()`. `after(() => revalidatePath(...))`
purges after the client stopped listening and leaves the shell stale. Declare what you touched
through `orgMutation`'s `entities` rather than hand-listing paths; the entity table in
`src/lib/org-mutation.ts` also decides which kinds expire the Insights cache, the one shared
admin cache (ADR-0005 amendment).

- A sentence thrown for a person is `throw actionRefusal("…")`, never `new Error`, which a production
  build redacts. The client reads it with `actionErrorMessage(error, "Could not save the goal")`, and
  the fallback names the action (`action-error-reads.test.ts`).
- A direct Db write in a `"use server"` file sits inside `orgMutation` or `defineOperation`
  (`lib/testing/configuration-writes.test.ts`).
- Leaving a page from code goes through `guardNavigation(href, go)`, or `guardLeave(go)` when the way out
  has no URL; a bare `router.push` drops a dirty form. Back and Forward are not intercepted, on purpose.

## Gotchas

- `src/ee/` is enterprise-only and excluded from the public mirror. OSS code must not import it.
- `vitest.config.ts` caps `maxWorkers` and raises `testTimeout`: this suite and `packages/agent`'s
  are both ~56 files and turbo runs them concurrently, so an unbounded worker pool oversubscribes
  the CPU and trips the default timeout on tests that assert behaviour, not speed.
- `src/lib/local-connector-runtime.test.ts` spawns the real connector process over HTTP; its waits
  use one `CONNECTOR_DEADLINE_MS` safety net, not a latency assertion.
- The connector is a **checked-in release artifact**, not built from source, so shipping a change to
  `public/connectors/*.mjs` is a coordinated bump: rename the artifact, its own `VERSION`,
  `CURRENT_CONNECTOR_VERSION`, `CONNECTOR_SHA256` (recompute, `shasum -a 256`), and the filename +
  version rows in `local-connector-installer.test.ts` / `local-connector-protocol.test.ts`. Miss the
  digest and `/api/local-connector/runtime` 503s; miss `connectorNeedsUpgrade` and every installed
  connector is told to upgrade to the version it already runs.
- The connector's relay poll is the app's most-invoked endpoint by an order of magnitude, an idle
  paired connector bills Vercel functions forever. It backs off 1→12s when no job is claimed, and
  the ceiling must stay under `DEVICE_FRESH_MS` (30s) in `local-inference-relay.ts` or a healthy
  connector reads as offline. Anything slow (the local-CLI probe) belongs off that path.
