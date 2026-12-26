# ARCHITECTURE.md: Agent Hub

The **technical, code-grounded** companion to the functional docs. Where
[`CLAUDE.md`](../CLAUDE.md) maps *what* we're building (the full feature surface + build status),
[`context.md`](../context.md) fixes the *domain language*, and [`agents.md`](../agents.md) describes the
*conversational runtime*, this file documents **how the repo is actually built**, the stack, the
request/data flows, the runtime engines, the schema, and the seams you extend.

> **Accuracy convention.** Statements describe the code **as it is today**, with `file:line`
> references. Anything not yet built is marked **[target]** or **[stored-but-inert]** so a reader
> always knows what actually runs. When in doubt, the code wins, if you find a drift, fix the doc.

---

## 1. Stack & monorepo layout

- **Frontend/app**: Next.js (App Router, RSC + Server Actions), **Tailwind v4**, **shadcn/ui**
  (Radix primitives under `components/ui`), `lucide-react` icons.
- **AI runtime**: **Vercel AI SDK** (`ai`, `@ai-sdk/anthropic|openai|google|openai-compatible`),
  `streamText`, `generateObject`, `tool`, `embed`/`embedMany`. The agentic layer around the loop
  (per-turn tool registry, layered system prompt, turn sessions, search budgets, the scheduled
  grading loop) is described in §5.4–§5.5; the reader-facing version of the same material is
  [`apps/docs` → Architecture → The agentic model](../apps/docs/content/docs/self-hosting/architecture/agentic-model.mdx).
- **Data**: **Supabase** (Postgres + Auth + RLS) with **pgvector**; an in-memory **mock** for
  offline/demo.
- **Crawler**: a provider matrix behind one lifecycle for Website Sources, **Local** (built-in
  same-origin HTTP crawler), **Crawl4AI** (a private pinned Chromium/Playwright worker for
  JavaScript-rendered and larger same-origin crawls), and **Apify** (Website Content Crawler for
  file/login/managed-proxy crawls). Sources select Automatic / Local / Crawl4AI / Apify; Automatic is
  a pure capability policy (`website-crawlers.ts`) that resolves one provider at crawl start and
  persists it. See [`docs/runbooks/website-crawler-providers.md`](runbooks/website-crawler-providers.md)
  and [`services/crawl4ai-worker/RUNBOOK.md`](../services/crawl4ai-worker/RUNBOOK.md).
- **Analytics**: **Vercel Analytics** (`@vercel/analytics`, cookieless) in both apps' root layouts;
  active on Vercel deployments, a no-op in local dev.
- **Tooling**: pnpm workspaces + Turbo. **Tests**: Vitest (`pnpm test` → `turbo run test`) +
  `pnpm typecheck` (`turbo run typecheck`), colocated `*.test.ts`. Coverage: the deterministic engine
  (`packages/core/src/engine.test.ts`) + the `Db` contract against the mock (`db-contract.test.ts`); on the
  app side, the Flow Action handler registry (`actions.test.ts`), the Conversation Turn module
  (`turn.test.ts`), the turn-stream consumer (`stream.test.ts`), the ingest write seam
  (`ingest.test.ts`), the Source extraction registry (`extract.test.ts`), the Ingestion Job runner
  (`jobs.test.ts`), the Intent Classification routing chain (`engine.test.ts`, via `ai/test` mock
  models, classify → keyword-fallback → Default), the authorization guard (`authz.test.ts`), provider resolution / ADR-0001
  boundary (`models.test.ts`), Insights KPIs (`lib/insights/kpi.test.ts`), and email templates
  (`notify.test.ts`). All offline, no network, no keys (ADR-0003's no-model path).

```
/
├── CLAUDE.md            # feature map + build status (the "what")
├── context.md           # ubiquitous language (the domain vocabulary)
├── agents.md            # conversational runtime (the router + actions)
├── docs/
│   ├── ARCHITECTURE.md  # ← this file (the "how")
│   ├── agentic-chat-runtime.md   # the agent loop and what production adds around it
│   ├── adr/             # decisions: 0001 providers · 0002 OKF knowledge · 0003 two engines ·
│   │                    # 0004 per-app middleware · 0005 deep module + revalidation ·
│   │                    # 0006 tools/sessions/skills · 0007 federated credentials ·
│   │                    # 0008 durable jobs · 0009 object storage · 0010 analytics ·
│   │                    # 0011 observability · 0012 scraping · 0013 costs/tiers ·
│   │                    # 0014 backend migration · 0015 local CLI connections ·
│   │                    # 0016 Db facade · 0017 Suggested Fix (graph half superseded) ·
│   │                    # 0018 runtime as a package · 0019 domain under the Db seam ·
│   │                    # 0025 verbatim chunks + rerank · 0026 application diagnostics
│   └── runbooks/        # operational procedures (crawler providers, OSS release, …)
├── apps/web/            # Next.js app (admin console + widget + API), ciele.app
│   └── src/
│       ├── app/(admin)/ # authenticated admin console
│       ├── app/widget/  # public widget page
│       ├── app/api/     # widget + preview HTTP endpoints + /api/cron/*
│       ├── app/actions.ts     # server actions (all mutations, RBAC-gated)
│       ├── components/  # editor + widget UI (assistant/, help-desks/, widget/, ui/)
│       ├── ee/          # enterprise implementations (excluded from the public mirror)
│       ├── lib/         # auth, rbac, data (request-scoped Db), sso, storage, exports
│       └── instrumentation.ts  # startup: registers the agent host ports + EE capabilities
├── apps/docs/           # public documentation site (Fumadocs), incl. the reader-facing
│                        # self-hosting/architecture section this file is the counterpart of
├── packages/agent/      # @agent-hub/agent: the LLM runtime, turn pipeline, flow engine,
│                        # retrieval, ingestion, jobs, cron drains, providers, egress guards.
│                        # Framework-free: 3 declared exports, host ports instead of next/*
├── packages/db/         # @agent-hub/db: the Db interface + mock/supabase adapters + contract suite
├── packages/core/       # @agent-hub/core: the domain, ~150 types + pure derivations (OKF, flow
│                        # router, Insights oracle, publication, recrawl). Zero dependencies.
├── packages/diagnostics/ # Node-only context + lifecycle logs, no runtime deps (ADR-0026)
├── packages/ui/ charts/ # shared primitives consumed by the apps
├── services/            # worker containers: crawl4ai-worker (opt-in)
├── deploy/              # the self-host Docker Compose stack + bootstrap
├── ee/                  # enterprise-only tree: apps + its own migration chain. Excluded from
│                        # the mirror in full, so an OSS checkout has no ee/ at all
├── mirror/ + scripts/   # the public-mirror overlay + the release gate, the migration
│                        # applier, the version bumper
└── supabase/            # migrations (filename order) + seed.sql
```

---

## 2. Frontend architecture (Next.js App Router + shadcn/ui)

### 2.1 Route groups

| Group | Path | Auth | Purpose |
|-------|------|------|---------|
| `(admin)` | `/` (leads to the start page), `/dashboard`, `/assistants/*`, `/help-desks/*`, `/inbox`, `/insights/*`, `/settings/*` | required | Admin console shell |
| widget | `/widget/[assistantId]` | public | Embeddable chat page (serves latest Publication; **static**, cached shell busted by Publish, `?c=` Context Hint read client-side) |
| api | `/api/widget/[assistantId]/*`, `/api/preview/chat` | public / session | Chat, config, history, feedback |
| auth | `/login`, `/signup`, `/join/[token]`, `/onboarding` | public | Supabase Auth + invite/onboarding |

`middleware.ts` gates everything: public paths are `/login`, `/signup`, `/join/*`, `/widget/*`,
`/api/widget/*`; unauthenticated requests elsewhere → `/login?next=…`. The session JWT is validated
**locally** (`auth.getClaims()`, JWKS cached) rather than with a per-request network `getUser()` call;
projects on a legacy symmetric JWT secret transparently fall back to the server check. **Demo mode**
(no Supabase env) short-circuits middleware entirely.

### 2.2 Rendering & mutation model

- **Server Components** load data through a **request-scoped `Db`** (`lib/data.ts` → `getDb()`), which
  binds the Supabase client to the caller's auth context (so RLS applies) or returns the mock.
- Admin layouts and pages enter through the React-cached **`requirePageMember()`** guard and share an
  **`AdminPageReads`** coordinator for common bootstrap data. Its lazy Promises collapse concurrent
  Assistant-list consumers and load the shell's Assistant list + active Alert count in parallel.
  The coordinator lives only for the current render request: RLS-bound admin data never enters
  `unstable_cache` or another cross-request cache (ADR-0005).
- **Server Actions** (`app/actions.ts`, ~810 lines) are the single mutation surface. Every org-scoped
  action starts with **`requireMember(capability)`** (`lib/authz.ts`), the one authorization seam:
  it re-derives the session, checks the capability against the Member's Role (`lib/rbac.ts`), and
  hands back the request-scoped `Db`. The action then mutates and `revalidatePath`s. There is **no**
  client-side data mutation path, the client calls actions.
- Client Components handle interactivity (drag-reorder, dialogs, the streaming chat) and call server
  actions or the streaming API routes.
- **Navigation prefetch boundary**: console navigation uses `components/ui/intent-link.tsx`. A plain
  `next/link` to a dynamic route prefetches only its `loading.tsx`, and React holds that skeleton for
  300 ms once shown; `IntentLink` fetches the whole page when the pointer or focus rests on the link
  (or on press), so the click shows no skeleton. A fetched page is reused for at most 30 s
  (`staleTimes` in `next.config.ts`), and a Server Action's revalidation discards it. A page render is
  therefore also started by a hover: it must not write. Navigation itself stays on Next.js' standard
  click path: there is no early `mousedown` router push.

**Application diagnostics** (ADR-0026) sit at execution seams rather than in
business logic. `defineOperation` observes every operation's work; API admission,
org mutations, cron authentication and chat dispatch add their host context.
Durable job execution and runtime accounting failures share the same JSON log
contract through `@agent-hub/diagnostics`. The web app's `onRequestError` covers
uncaught route, action and render failures. Async-local context isolates concurrent
tenants. Diagnostic records contain identifiers, timings, outcomes and error
classes; they omit payloads, credentials and raw exceptions. A logging failure
cannot change the original result or error. These invocation logs complement
the retained `runtime_events`; they add no storage or exporter. Chat dispatch
timings end at response headers, while the existing runtime tracks streamed turns.

### 2.3 The assistant editor shell (nested route modules)

`/assistants/[id]` is a shared editor shell (`layout.tsx`): the global sidebar supplies SETUP
navigation, the center renders one section, and the right edge owns the **Preview** launcher. The live
Preview loads only when the Member opens it, so the default workspace does not ship its streaming/chat
dependencies. Every section is a nested route module (`/preview`, `/general`, `/knowledge`, `/flows`,
`/tools`, `/goals`, `/help-desks`, `/style`, `/authentication`, `/publish`); Flow builders live at
`/flows/new` and `/flows/[flowId]`. Query params now hold section-local state only, such as the selected
Knowledge Collection (`?c=`). The Overview route retains a compatibility adapter that redirects former
`?page=<section>&flowId=...` URLs to the canonical nested route.

**SETUP nav** (`components/shell/nav.ts` + `components/app-sidebar.tsx`) lists live routes directly:

| Section | slug | Status |
|---------|------|--------|
| Preview | `preview` | ✅ live |
| General | `general` | ✅ live |
| Knowledge | `knowledge` | ✅ live |
| Flows | `flows` | ✅ live |
| Tools & Skills | `tools` | ✅ live |
| Goals | `goals` | ✅ live |
| Assistant Help Desks | `help-desks` | ✅ live |
| Style | `style` | ✅ live |
| Authentication | `authentication` | ✅ live |
| Publish | `publish` | ✅ live |

> All ten sections are live routes. Unimplemented sections stay out of `SETUP_SECTIONS` until their
> route exists.
> The divergence from CLAUDE.md §4 is no longer "how many sections" but *which*: this repo has
> **Tools & Skills** and **Goals** (neither exists in the reference map), and does not have the
> reference's education modules, **AI Tutor** and **AI Feedback** are out of scope and absent
> from `SETUP_SECTIONS` entirely. Study Mode is available within Tools & Skills, using native
> Generative UI components rather than a separate AI Tutor page or an external H5P player.

### 2.4 Key components

| Component | File | Role |
|-----------|------|------|
| `AppSidebar` | `components/app-sidebar.tsx` | Global rail; links every live SETUP section |
| `GeneralForm` | `components/assistant/general-form.tsx` | Title/nickname/model+provider/welcome/suggested Qs/style |
| `KnowledgeClient` | `components/assistant/knowledge-client.tsx` | Collections, sources (text/url/file/website), FAQs |
| `FlowBuilder` | `components/assistant/flow-builder.tsx` | Trigger→Conditions→Response editor (UI covers all 12 action types even where runtime is inert) |
| `PreviewPanelLauncher` / `PreviewPanel` | `components/assistant/preview-panel-launcher.tsx` | Opens the code-split live preview, which streams from `/api/preview/chat`; history; per-message feedback |
| `PublishClient` | `components/assistant/publish-client.tsx` | Create/view/republish Publication snapshots |
| `HelpDeskManage` / `ChannelPanel` | `components/help-desks/*` | Desk + typed Support Channel editor (setup/form/conv-data/availability) |
| `WidgetChat` | `components/widget/widget-chat.tsx` | Public widget client; consumes the ndjson stream |
| `InsightsClient` | `components/insights/insights-client.tsx` | Overview analytics (filtering + KPI/chart computation lives in the pure, unit-tested `lib/insights/kpi.ts`; the component wraps it in `useMemo` and attaches series colors) |

### 2.5 Streaming client contract

Both the widget (`WidgetChat`) and the admin `PreviewPanel` consume the **same ndjson event stream**
(`RuntimeEvent`, `packages/agent/src/types.ts`): `turn` → `flow` → (`notice` | `thought` |
`tool-input-start`/`tool-input-delta` | `tool-start`/`tool-end`)* →
(`text-start`/`text-delta`*/`text-end`) and/or `part`* → `done` | `error`.
Those middle events are the visible **Thinking Steps**, folded into `TurnStep[]` by the one shared
fold; `part` events carry non-text reply parts (help-desk button, follow-ups, button, iframe, sources,
a **Reply Component**, and the Simplified-thinking `progress` narration).
The `tool-input-*` pair is the one exception to "the fold owns what the client shows": it carries a
render-only tool's arguments as they are written (AG-UI's `TOOL_CALL_ARGS` shape), and *only* for
`renderTable`, so its Reply Component materializes instead of appearing finished. The fold ignores
both events, because the persisted trace takes its component from the validated `part`, never from a
partial parse; the accumulation lives in `consumeTurnStream` and is capped and narrowed by the same
`normalizeTable` the server ran. Some providers never send argument deltas (Google needs
`streamFunctionCallArguments`), so progressive rendering is the enhancement and the component
appearing whole is the floor. Nothing pending survives the consumer: a payload the AI SDK rejects runs no tool
at all, so the gather phase turns that `tool-error` into the `tool-end` that
clears the skeleton, and `consumeTurnStream` sweeps in a `finally` for the ways a
turn ends with no signal (an abandoned call, an aborted fetch, a dropped
connection, all of which the widget's catch swallows). The early `turn`
event exposes the resolved conversation id before generation, allowing Preview to steer an active
turn without forking a new conversation. Both clients
decode and fold the stream through one client-safe module, **`consumeTurnStream`**
(`packages/agent/src/stream.ts`, unit-tested): ndjson buffering, delta accumulation into a text part, error
degradation. Components differ only in their `onDone`/`errorText` hooks, so the wire contract has
exactly one producer (`packages/agent/src/turn.ts`) and one consumer. This is why preview and production
render identically.

---

## 3. Auth, multi-tenancy & RBAC

- **Auth**: Supabase Auth (SSR cookies via `@supabase/ssr`, `lib/supabase/server.ts`). `getSession()`
  (`lib/auth.ts`) returns `{ userId, email, organization|null, role|null, demo }`. A signed-in user
  with no org → `/onboarding`.
- **Sign-in gate**: `private.check_session` runs before every PostgREST request with a Member's token
  (`20261229120000_two_factor_sessions.sql`) and refuses an ended or unfinished sign-in with a 403.
  `getSessionState()` turns the code into a redirect; `getSession()` is null for a blocked person.
- **Demo mode**: when Supabase env vars are absent, `getSession()` returns a hardcoded demo org +
  owner and the app runs entirely on the mock `Db`. This is how the repo runs with zero configuration.
- **Tenancy**: every domain row is org-scoped (directly or via `assistant → organization_id`).
  Isolation is enforced **twice**: Postgres **RLS** on every table (defence in depth) *and*
  server-action RBAC checks before each mutation.
- **RBAC** (`lib/rbac.ts`, mirrored by SQL `role_rank()` in `0003_multi_tenant.sql`):
  `owner=4 > admin=3 > editor=2 > viewer=1`. `canEdit ≥ 2` (assistants/flows/knowledge/help-desks),
  `canPublish ≥ 3` (publish + delete assistants), `canManageMembers ≥ 3` (invites, provider keys),
  `canChangeRoles ≥ 4` (owner only). Server actions consume these only through
  **`requireMember(capability)`** (`lib/authz.ts`, unit-tested): extending the role model (e.g. the
  target 5-tier set) means touching `rbac.ts` + `authz.ts`, not 50 call sites.

> **Roadmap gap** (CLAUDE.md §2): the target role model has **5 tiers**
> (Super Admin/Admin/Collaborator/Support Agent/Data Viewer). This repo has **4**, no Support Agent
> or Data Viewer equivalent.

---

## 4. Data layer & the `Db` seam

`packages/db` is a self-contained data package with **one interface, two implementations**:

- **`types.ts`**: all domain types **and** the `Db` interface (~170 methods, grown with every
  feature; narrowing it is ADR-0016's subject). This is the contract every consumer codes against.
- **`mock.ts`**: in-memory `MockStore` (Maps per entity), stashed on `globalThis.__agentHubMock` to
  survive Next HMR, richly seeded (demo org, 6 assistants w/ default flows, 6 help desks, an inbox
  conversation + linked improvement). No external deps.
- **`supabase.ts`**, `createSupabaseDb(client)`: RLS-scoped queries, server-side joins, and RPCs
  (`create_organization`, `accept_invite`, `match_chunks_linked`, `next_improvement_seq`). Vector search with
  a **lexical fallback** when no embedding is available.
- **`index.ts`**, the switch: `isSupabaseConfigured()` (checks `NEXT_PUBLIC_SUPABASE_URL` +
  anon key), `createDb(client)`, `getMockDb()`. `apps/web/src/lib/data.ts` picks per request.
- **`id.ts`**: `shortId()` 12-char slug (dash at position 8) used as the **text primary key** for
  content rows (assistants, flows, conversations, …); org/user/invite tables use Postgres `uuid`.

### 4.1 Schema (~84 migrations → ~44 tables)

Migrations run in **filename order**; early ones are numbered (`0001_init` → `0034_agentic_runtime`)
and everything since uses a `YYYYMMDDHHMMSS_` prefix. They reach production through CI
(`scripts/apply-migrations.sh`), tracked **by filename** in `private.applied_migrations`, not
`supabase db push` (see CLAUDE.md §10 for why). Enterprise tables live in a **separate chain**,
`ee/migrations/`, applied by the same applier strictly after the OSS chain; an OSS checkout applies
only the OSS chain. Grouped:

- **Tenancy**: `organizations`, `organization_members` (PK `(org,user)`, `org_role` enum),
  `organization_invites` (token), `profiles` (mirrors `auth.users` for RLS). Helpers:
  `role_rank`, `is_org_member`, `has_org_role`; RPCs `create_organization`, `accept_invite`.
- **Assistants & flows**: `assistants` (text PK; `organization_id`, `model_provider`, `model_id`,
  `style` jsonb, `allowed_domains` text[], `help_desk_settings` jsonb), `flows` (text PK; `actions`
  text[], `custom_message`, `trigger_kind`, `condition_logic`, `conditions` jsonb, `action_settings`
  jsonb, `is_default`).
- **Knowledge (OKF + RAG)**: `knowledge_collections` → `sources` (`kind` file|url|text|website,
  `status`, `config` jsonb, crawl finalizer lease/attempt timestamps) → `concepts`
  (`frontmatter` jsonb, `body` md, `path`, `excluded`) →
  `concept_chunks` (`embedding vector(1536)`, **HNSW** `vector_cosine_ops` index), plus
  `assistant_sources`, the M:N link that decides which Assistant answers from a Source. RPC
  `match_chunks_linked`.
- **Retired tables**: `entities`, `entity_records`, `entity_sync_configs` and `entity_sync_runs`
  held the Entities feature (typed business data exposed as generated chat tools). The feature is
  removed and API Integrations replace it. The tables stay in the schema, unread, because no
  migration drops them.
- **Conversations**: `conversations` (subject member|visitor|sso, optional verified identity claim,
  `metadata` jsonb, `pinned`),
  `messages` (`content` jsonb parts, `flow_id`/`flow_name`, `feedback` −1|0|1).
- **Long-term memory**: `memories` (Organization + SSO subject, fact, source Conversation,
  `embedding vector(1536)`, **HNSW** cosine index). RPC `match_memories`; provider settings store
  the Organization-level `memory_enabled` switch.
- **Provider connections**: `provider_connections` (`type` platform|subscription|api_key|federated,
  `provider`, `encrypted_key`, `config`). `api_key` stores encrypted BYOK secrets; `federated`
  stores only non-secret tenant enterprise config and must have `encrypted_key = null`.
- **Publish**: `publications` (`version`, `config` jsonb snapshot, unique `(assistant, version)`).
- **Help desks**: `help_desks` (`ticketing_integration` jsonb sealed), `support_channels` (`kind`,
  `config`/`form`/`conversation_data`/`availability` jsonb).
- **Improvements**: `improvements` (`seq` per-org human key, status/priority/tags/assignee/due_date),
  `improvement_counters` (monotonic `next_seq`, RPC `next_improvement_seq`),
  `improvement_messages` (M:N improvement↔message), `improvement_proposals` (the compost loop's
  own run records).
- **Agentic layer** (ADR-0006): `skills` + `assistant_skills` (org-authored prompt playbooks,
  attached per assistant), `assistants.tools` jsonb (built-in gating),
  `assistant_api_integrations` (one API catalogue integration per assistant: base URL, sealed
  credential, described endpoints, its own table so a credential can never reach a Publication),
  `conversations.session_state` jsonb (cross-turn tool state), `platform_settings.system_prompt`
  (owner-only; RLS enabled with **zero policies**, so only the service-role client reads it).
- **Quality loop** (§5.5): `assistant_goals` + `assistant_goal_runs` (standing goals and their
  ledger), `answer_verdicts` + `answer_verifier_claims` (the independent verifier's per-message
  verdict and its claim lease), `flow_trust` + `flow_trust_events` (the rolling per-flow trust
  window), `compost_runs` + `compost_claims` (the weekly proposal pass).
- **Operations**: `alerts` (integration health, auto-resolving), `background_jobs` (the durable job
  layer, ADR-0008), `export_jobs` (async report files), `ai_usage` + `usage_daily` + `org_budgets`
  (the token ledger, its rollup and per-org caps), `runtime_events` (turn-level telemetry,
  ADR-0011).
- **Work** (map #1039, `20261009100000_work_management.sql` and its follow-ups): `projects` (with
  the work fields and `visibility`), `project_members` (the seats of a private Project),
  `project_milestones`, `tasks` (`seq` per Project from `task_counters` / `next_task_seq`, a
  fractional `rank`, one subtask level), `task_dependencies`, `task_labels` + `task_label_links`,
  `saved_views`, `work_favorites`, `task_comments` + `task_comment_reactions`, `work_activity`
  (append-only, system writes only), `member_notifications` + `notification_preferences` (system
  writes; 90-day sweep; triggers in `20261228133000` decide recipient, channel and email time, and the
  `deliver_member_mail` job sends), `project_files` (objects in the private `work-files` bucket). Children
  reference `(task_id, project_id)` with `on update cascade`, so moving a Task carries them. The
  read rule is `private.can_read_project`, the write rule `private.can_write_project`.
- **Identity & access**: `sso_connections` (per-org IdP config), `assistant_access` (per-assistant
  grants), `local_connector_devices` / `local_connector_pairings` / `local_inference_jobs`
  (the Preview-only local-CLI relay, ADR-0015).
- **Enterprise chain** (`ee/migrations/`, not in an OSS checkout): `billing_subscriptions`,
  `plan_limits`.

**RLS pattern**: every table has RLS; members read within their org, `editor+` create/update, `admin+`
delete/manage; secret-bearing writes (counters) go through `security definer` RPCs. Encrypted secrets
(`provider_connections.encrypted_key`, `help_desks.ticketing_integration`) are **AES-256-GCM**, sealed
app-side (`@agent-hub/core` `sealSecret`/`openSecret`), Postgres never sees plaintext.

---

## 5. The two-engine runtime  →  see [ADR-0003](adr/0003-two-engine-runtime.md)

There are **two** implementations of "route a message to a Flow", unified behind the
widget/preview entrypoint `runAssistantChat` (`packages/agent/src/engine.ts:233`). Since
spec #194 the deterministic side is a **router only**, action *rendering* has exactly one home,
the runtime's `ACTION_HANDLERS` registry, and the runtime owns the `ChatReplyPart` wire contract
(exported type-only via `@agent-hub/agent/client`):

| | LLM runtime | Deterministic router |
|---|---|---|
| Function | `runAssistantChat` (`packages/agent/src/engine.ts`) | `matchFlow` / `messageFlowCandidates` (`packages/core/src/engine.ts`) |
| Intent routing | `classifyIntent`: **`generateObject` on a cheap classifier model**, flows rendered as a catalog w/ conditions + few-shot examples (`engine.ts:73`) | keyword/token scoring, `MATCH_THRESHOLD = 3`, hardcoded built-in triggers |
| Knowledge | real RAG agent loop (`streamText` + the per-turn toolset, bounded by the search budget, cited Sources, §5.4) | n/a, routing only, never renders |
| Output | streamed ndjson (`text-delta`, `part`) | the matched `Flow` (or null) |
| Used by | `/api/widget/[id]/chat`, `/api/preview/chat` (including no-provider action execution) | classifier fallback (no model / empty candidates / error) |

**How they connect**: `runAssistantChat` resolves a chat model + classifier from the org's
Provider Connections. If **no model is available anywhere**, it routes with `matchFlow` and still
executes the same `ACTION_HANDLERS` registry; `search_knowledge` switches to a real lexical search.
It emits the **same wire events**, so the UI is identical and non-generative effects remain live. If
a model exists, `classifyIntent` routes via LLM and falls back to `matchFlow` only on
empty-candidates/error.

### 5.1 Flow Action handlers (the registry seam)

The LLM runtime does **not** dispatch actions with an inline `switch`, it walks `flow.actions` and
looks each up in **`ACTION_HANDLERS`** (`packages/agent/src/actions.ts`), a
`Record<FlowAction, ActionHandler>`. Each **handler** is one **Adapter**:
`(ctx: ActionContext) => Promise<ActionResult>`: it emits its own wire events via `ctx.emit`, returns
the reply `parts` (for persistence), and may request deferred **effects** or `halt` the flow. **Adding
a Flow Action is one Adapter + one registry entry**, not edits across two engines (the win over the
old double-`switch`; see ADR-0003). The engine wraps each handler in a try/catch, so one failing action
degrades to a fallback part instead of killing the turn.

| Action | Behavior |
|--------|----------|
| `custom_message` | `flow.customMessage` **verbatim** (never model-rewritten) |
| `basic_reply` | The courtesy turn (Basic Interaction, #565): **one** `streamText` call, no tools, no searcher, no second phase, and no `notice`/`thought`/tool events, so `prepareTraceForStorage` returns null and no Thinking panel renders. `actionSettings.basic_reply.message` pins it verbatim (no model call) and doubles as the no-model reply; an empty or failed generation degrades to `DEFAULT_BASIC_REPLY` rather than the engine's generic error copy. Its `text` part is tagged `basic_reply`, which is what keeps it out of the verifier/trust candidate queries and out of `needsWatchEscalation` |
| `search_knowledge` | Generative retrieval turn, the whole loop lives in `agentic-search/` (`runAgenticSearch`): context frame → query understanding → pre-search clarify → deterministic seed/reformulate passes → the model loop over the per-turn toolset → post-search clarify / best-effort caveat → dedup'd `sources`. `escalatePrompt` adds a help-desk button when nothing grounded the answer |
| `suggest_help_desk` | Help-desk button (`helpDeskSettings.contactButtonLabel`) |
| `follow_up_questions` | Up to 3 `suggestedQuestions` |
| `show_button` / `iframe` | Emit if `actionSettings.{show_button.url, iframe.url}` set |
| `improvement` | Silent: requests a `create_improvement` **effect** (creates + links an Improvement to the persisted answer) |
| `api_request` | Full request core (`api-request.ts`): auth (bearer/api-key/basic), headers, query params, body template, template-vars (origin locked to config-time host), JSON-path extraction → template patch, egress-guarded, 10s timeout |
| `send_email` | Requests a `send_email` **effect** delivered through the one email transport (`email.ts` `sendEmail`, Resend HTTP API via `RESEND_API_KEY`+`EMAIL_FROM`; also used by Improvement notifications and the escalation email channel). Reports `{delivered}`/`{reason}`; when unconfigured the handler emits honest "couldn't forward" copy and requests no effect |
| `handover` | Acknowledges + **halts** the origin Flow and returns `handoverTo`; `streamConversationTurn` then runs the same message once through the target Assistant's latest Publication (`runHandoverContinuation` in `handover.ts`, #314) and merges both into one reply. Same Organization only; an unpublished or missing target leaves the ack alone; a handover the target returns is ignored, so it is one hop. The Conversation stays on the origin Assistant |

**Deferred effects** (`ActionEffect` in `types.ts`): handlers stay pure, they *request* effects
(`create_improvement`, `send_email`); the **route** applies them via `applyEffects` (`effects.ts`)
**after** persisting the assistant message, so `improvement` links to the real message id and
`send_email` only fires on a committed turn. Each effect is isolated, a failing effect never breaks
the reply the user already received. This keeps handlers unit-testable (assert *which effect* they
request, with no db).

### 5.2 Conditions & triggers, what actually runs

- **Triggers**: all four fire, through two mirror-image selectors in
  `packages/core/src/engine.ts`: `messageFlowCandidates` (only `message` flows compete for a user
  message) and `proactiveFlowCandidates` (only flows on the fired event, and *every* match runs, in
  position order, because these are announcements rather than answers).
  - The **client reports, the server decides**. `POST /api/widget/[assistantId]/trigger` (and
    `/api/preview/trigger`) take a trigger name, the host page URL, and a reported dwell; flow
    selection re-checks the dwell against each flow's own threshold and the delivery rule against the
    Conversation's `sessionState`, so an under-reported or replayed event changes nothing. The widget
    config advertises which triggers exist so an assistant with no proactive flows arms no listeners.
  - A proactive turn is the same `streamConversationTurn` with a `trigger` discriminant, **no second
    entry point**, so budget/plan gating, telemetry and persistence do not fork. It resolves no model
    (a Notification is verbatim), persists no user message, and writes nothing until it knows something
    will be delivered, so a page view on a site with no proactive flows mints no Conversation.
  - A proactive flow's only permitted action is `notification`, and the reactive catalog is refused on
    it; the pairing (`actionAllowedForTrigger`) is enforced in the flow server action **and** again at
    dispatch. `flows.trigger_settings` holds trigger-scoped config (the Time-on-page dwell).
  - **Insights accounting** (#546): a Notification is not an AI answer, and a Conversation of nothing
    but Notifications is not a Conversation, dropped once, at the top of the population
    (`engagedConversations` in the oracle, `all_conversations` in SQL), so total, resolution rate,
    unique users, breakdowns and even the role filter options inherit it. Delivered nudges get their
    own KPI and chart series instead. `messages.proactive` is a **stored generated column** over the
    reply parts, so the flag cannot drift from the content it describes, and the Inbox list can ask
    the question without shipping message bodies.
  - Still **[target]**: multiple triggers per flow, and the Notification's auto-delete.
- **Conditions** are two mechanisms, split by what each is good at (spec #550). `FlowCondition` is a
  discriminated union of three kinds:
  - **Semantic**: `conversation_context` (w/ few-shot examples) is **fed to the LLM classifier as
    routing context** (`flowCatalogEntry`), it *influences* routing but is **not** a hard gate.
  - **Objective**: `url` (Matches / Contains / Regex) and `schedule` (wall-clock start/end + IANA
    zone) are checkable facts, so they are **checked**: `flowConditionsAllowRouting`
    (`packages/core/src/flow-conditions.ts`) runs inside `messageFlowCandidates`, the one candidate
    filter both `matchFlow` and `classifyIntent` call, so a gated-out flow reaches neither engine and
    the two cannot drift, and inside `proactiveFlowCandidates` as well, so a stored objective
    condition binds on every funnel rather than only the reactive one. Objective kinds are excluded
    from keyword scoring *and* from the classifier
    prompt. The gate is "cannot pass": under **all** one false verdict disqualifies; under **any** a
    flow is disqualified only when every condition returned a false verdict. A defective or
    unevaluatable condition (no page URL in context, uncompilable regex) yields no verdict and
    therefore never disqualifies.
  - URL conditions read the Conversation's **launch URL**, which the embed reports (`?u=` →
    `pageUrl` → `sessionMetadata`) because the chat iframe's own `referer` describes the app origin,
    not the visitor's page. Per-conversation, not per-turn.
  - **User role, External data, Course** remain **[target]**, absent from the model, the runtime
    *and* the picker. The Flow Builder offers exactly the kinds `FlowCondition` can express, so the
    union is the single source of truth for what a Collaborator sees.
  - A **proactive** flow has no conditions at all: the editor offers none, since a
    conversation-context condition has no conversation to read before the first message.

### 5.3 Runtime invariants (must hold; see context.md)

1. Flows are an **authoritative router**: the model picks *which* flow (classification), then the
   flow's actions execute in order, the model never overrides the flow.
2. `custom_message` is **verbatim**.
3. Generative behavior lives **inside** `search_knowledge` (and the Default behavior), never above the
   router.

### 5.4 The agentic layer inside an action → see [ADR-0006](adr/0006-tau-style-runtime-sessions-tools-skills.md)

Everything the model is given, and everything that bounds it, is assembled per turn. Reader-facing
version: [`apps/docs` → Architecture → The agentic model](../apps/docs/content/docs/self-hosting/architecture/agentic-model.mdx).

- **Tool registry** (`tools.ts`): a tool is a spec (name, description, zod input schema, step label,
  `execute`); `buildToolset(ctx)` assembles the turn's AI-SDK ToolSet from the built-ins the
  assistant enables (`assistants.tools.builtIns`) plus, when one is registered, the API catalogue
  triad below. Built-ins: `searchKnowledge` (on
  for every Assistant turn, grounding is an ADR-0002 invariant, and it is the one spec deliberately
  *not* routed through `instrumentAction`: its lifecycle, coverage verdict and budget accounting live in
  the shared search-pass primitive so seeded and model-driven passes cannot drift; the **one**
  exception is a Teammate whose Knowledge Scope is empty, #768, where no search tool is registered
  at all rather than one that always answers "nothing found"), `remember` (default on), `fetchUrl`
  (default **off**, egress is opt-in), and the directly registered `renderTable` (default **off**,
  see below). `instrumentAction()` gives every ordinary spec its
  `tool-start`/`tool-end` events, duration, and **error containment**: a throwing tool returns
  `{error}` to the model and never aborts the turn.
- **The API catalogue integration** (`api-catalog-tools.ts` + `api-integration.ts`, spec #559):
  one integration per assistant, base URL, sealed credential, described endpoint catalogue in
  `assistant_api_integrations`: exposed as **three generic tools** rather than one registered tool
  per endpoint: `getApiDetails` (the catalogue), `viewEndpointDetails` (one contract, described as
  parallel-callable), `queryApi` (a *relative* path, base URL prepended server-side). The model
  substitutes path parameters (`{courseId}`) from the conversation. **The catalogue is the
  allow-list**: `resolveCatalogPath` (`@agent-hub/core`, pure) refuses an undescribed path, an
  absolute URL, traversal or an encoded slash *before* a URL exists, and the resolved URL is
  re-checked against the configured origin and base path, then `egress.ts` applies unchanged.
  A queried endpoint contributes a synthetic Source, so an API-grounded answer cites its provenance.
  This is the **only** way an org reaches its own HTTP API from a turn: the per-endpoint custom HTTP
  tools it replaced (`CustomToolConfig` / `customToolSpec`) were deleted in the contract step. A
  pre-existing `assistants.tools.custom` key is read by nothing and deliberately left in place, the
  runtime ignores it rather than a migration destroying a self-hoster's stored configuration.
- **`renderTable`** (`render-tools.ts` + `reply-components.ts`): a directly registered tool whose
  whole effect is the **Reply Component** it puts in front of the Visitor. `renderTableTool()` gives
  it the full `tool-start`/`tool-end` lifecycle, its panel row and its Simplified-thinking narration; the
  part is emitted *and* handed to a turn-owned collector, so the component persists with the answer
  and the Inbox transcript shows what the Visitor saw. Its props are
  zod-validated, because a reply renders in an iframe on somebody else's page and model-authored
  markup would be an injection surface. Two invariants bound what may join it: nothing grades a
  component (`verifier.ts` reads text, and `verifier.test.ts` locks that as a decision), so it must
  *arrange* retrieved data rather than compute a claim; and it must earn its place against
  markdown, which already renders GFM tables on all three surfaces, so `renderTable` carries per-row
  follow-up prompts, which markdown cannot.
- **Windowed reads** (`windowed-read.ts`): `readApiResponse(handle, from, to)` over a per-turn,
  in-memory response store and `readKnowledgeSource(sourceId, from, to)` over a whole knowledge
  document share one primitive. Each window carries the payload's **total length** and the next
  offset, so a 200k response or a long Source is walked deliberately instead of silently truncated.
  The document reader is scoped to the assistant's own Collections, the widget's Db is service-role,
  so an id the model produced is checked before anything is read.
- **Layered system prompt** (`buildSystemPrompt`, `agentic-search/run.ts`), highest precedence
  first: platform (`platform_settings.system_prompt`, owner-only) → assistant identity +
  `answering_style` → attached Skills → session memory → the turn's retrieval context → flow routing
  context (incl. per-flow answering style / search guidelines, which either layer on the org default
  or replace it).
- **Turn sessions** (`session.ts` + `conversations.session_state`): loaded before the engine runs,
  written back **after** the assistant message persists and only when a tool marked it dirty. The
  `remember` built-in appends capped (20), deduped facts (≤500 chars) that the next turn injects as
  its session-memory layer.
- **Long-term memory** (`memories.ts` + durable `promote_memories` jobs): after a Conversation stays
  quiet for 15 minutes, the classifier tier can extract durable Visitor facts, embed them, remove
  exact duplicates, and cap each Organization/SSO subject at 200. The first turn of a later
  Conversation injects up to five relevant facts; a memory-search tool supports later recall.
  Extraction and recall are disabled by default and never run for anonymous Visitors.
- **Bounds**: `MAX_SEARCH_PASSES = 6` `searchKnowledge` calls per turn, counted specifically, so
  non-search tools cannot consume retrieval budget, plus a bounded manual gather-step loop as
  the runaway guard, per-call timeouts and response caps, and explicit handling for a refusal
  (`finishReason === "content-filter"` / raw `refusal`; never retried on another provider), a
  `length` truncation, and a gate that ends the loop before any text streamed (clarify, or a
  coverage-aware best-effort caveat).
- **Egress** (`egress.ts`): the one policy gate for every model- or admin-supplied URL, validation
  at DNS-resolution time, connections pinned to the validated addresses, every redirect hop
  re-validated, and one indistinguishable message for "blocked" vs "down".

The [harness implementation map](harness-implementation.md) describes ordered tool batches,
whole-request context admission, durable Flow continuations, Channel approvals, failure settlement,
and production-path replay tests. It also records the DeepSeek study and the remaining limits.

The [Teammate execution design](teammate-execution.md) adds persistent OpenBot computers,
admin-governed internet/terminal access, inbound and outbound AG-UI adapters, and Chat SDK
transports for Slack, Telegram and Microsoft Teams. It records the OpenDots research, protocol
boundaries, tenancy rules and deployment limits. Setup is in the
[Teammate execution runbook](runbooks/teammate-execution.md).

### 5.5 The scheduled quality loop (nothing grades its own homework)

Generation is the fast path; grading is out-of-band, on one nightly tick
(`/api/cron/verify-goals`, in this order):

| Pass | Module | What it does |
|---|---|---|
| Standing goals | `goal-runner.ts` + `goals.ts` | Replays due goals headlessly through the real engine against the assistant's latest Publication, empty history, nothing persisted. Grading is a **pure function** of the reply parts, if it can't be checked in code, it isn't a goal expectation. Raises/auto-resolves a per-goal Alert |
| Answer verifier | `verifier.ts` | Re-reads recent generative answers with deliberately narrow input, question, answer, and the cited Concepts' content re-fetched at grade time; never the answering model's prompts or tool traces. One verdict per message |
| Flow trust | `trust.ts` | Rolling pass rate over the last `TRUST_WINDOW = 50` graded signals per (Assistant, Flow), verdicts + explicit Visitor feedback. ≥20 runs at ≥95% → `auto`; <10 runs or <90% → `watch`; between → `queue`. Trust is losable by construction |
| Compost | `compost.ts` | Weekly per assistant: turns the window's failures into **at most three** proposals (faq / flow_adjustment / answering_style / standing_goal), each landing as an `AI proposal`-tagged Improvement. Nothing is ever auto-applied |

The one runtime behavior tiers have today: a `watch`-tier flow's generative answers always offer the
human exit ramp (`needsWatchEscalation`, pure and deduplicated against escalate-on-ungrounded). A
missing tier reads fail-open (changes nothing); an *absent* trust row reads as `watch`, because
absence of history must never grant more autonomy than a measured flow.

---

## 6. Widget chat request flow (end-to-end)

```
Browser (WidgetChat)
  │  POST /api/widget/{assistantId}/chat  { visitorId, conversationId?, collectionId?, message }
  ▼
Route handler (app/api/widget/[assistantId]/chat/route.ts, maxDuration 300s, CORS via allowed_domains)
  │  1. load latest Publication snapshot (NOT live config), resolve connections
  ▼
Conversation Turn module (packages/agent/src/turn.ts → streamConversationTurn)
  │  2. verify the Widget subject and optional identity claim; get/create the matching conversation
  │     and append the Visitor message
  │  3. runAssistantChat({ assistant, flows, connections, message, history, searchKnowledge, emit })
  │        emit → ndjson: turn, flow, notice*/thought*/tool-*, text-delta*, part*, done
  │  4. persist assistant message (content parts, flow_id/flow_name), applyEffects, emit done
  ▼
Browser renders stream incrementally; feedback via POST /api/widget/{id}/feedback
```

Steps 2–4, the **Conversation Turn** (see context.md), live in one module,
`packages/agent/src/turn.ts`: verified-subject threading, get-or-create conversation, history assembly,
Knowledge and memory-tool wiring,
user/assistant message persistence, deferred-effects application, and the ndjson stream framing
(`NDJSON_HEADERS` + one JSON `RuntimeEvent` per line). The two chat entrypoints are thin adapters
over this seam and differ only in what they feed it.

Companion widget endpoints: `GET /config` (public published config), `GET /conversations`
(visitor history by `visitorId`), `POST /feedback`. All four widget routes enter through
**`resolveWidgetContext`** (`lib/widget-db.ts`): it resolves the latest Publication, derives CORS
from its allowed domains, and returns the uniform `{"error":"not_published"}` 404, routes are thin
adapters over it (plus a shared `widgetOptions` preflight). **Allowed domains are enforced in two
places, because CORS alone refused nothing** (the Widget is an iframe on this origin, so its own
requests are same-origin): the middleware puts a per-Assistant `frame-ancestors` policy on
`/widget/{id}` (`lib/widget-frame-policy.ts`; the page is static per Publication and cannot set a
header itself; the list is kept in memory for up to 60 seconds per Assistant, and the last one read
is used while the database does not answer), and `resolveWidgetContext` answers 403 `origin_not_allowed` to a foreign `Origin` the
list does not cover, as do chat and trigger for a launcher-reported page outside it
(`requireAllowedPage`). An empty list allows every website. The host rules are
`packages/core/src/allowed-domains.ts`. Publication resolution is **cached**
(`getLatestPublicationCached`, `unstable_cache` tagged per assistant) and invalidated by
`invalidatePublication()` at the moment of Publish, widget requests don't pay a Postgres round-trip
for a snapshot that only changes on Publish. Demo/mock mode bypasses the cache (deterministic
offline reads, ADR-0003). **Preview** uses `POST /api/preview/chat`,
session-gated, subject_type `member`, and it **re-reads live flows/connections each message** (so
editor changes take effect immediately, unlike the widget which is pinned to the Publication).

---

## 7. Knowledge & RAG pipeline (OKF → chunks → pgvector) → see [ADR-0002](adr/0002-knowledge-as-okf-bundles.md)

Ingestion (server actions in `actions.ts` are thin adapters; runtime in `packages/agent/src/`):

- **Extraction seam** (`packages/agent/src/extract.ts`, unit-tested): the **Extractor** registry
  (`EXTRACTORS`, keyed by input kind, same pattern as `ACTION_HANDLERS`) turns raw input into
  `{name, text}`: `text` passthrough, `url` (fetch + **cheerio** HTML→text with entity decoding,
  block-boundary spacing, and `<title>` as the Source name), `file` (`unpdf` for PDF, `mammoth` for
  DOCX, plain text). Server actions call `extractSourceText` and never parse anything inline.
- **Ingestion Jobs** (`packages/agent/src/jobs.ts`, unit-tested): the OKF pipeline and website crawls run
  **off the request path**. `enqueueIngestJob` is the in-process deferred adapter (Next `after()`);
  the `ingest_source` handler, drained by `runDueJobs`, rehydrates everything from the `Db` (the
  payload is JSON-serializable on purpose, so a queue-backed adapter can replace `enqueueIngestJob`
  without touching callers). Progress and
  failures land in the Source `status` lifecycle (`processing` → `ready`/`error`), which
  `KnowledgeClient` polls (3s `router.refresh()` while any Source is processing).
- **Sources** by kind: `text`, `url`, `file`, `website` (configured crawler provider + a persisted
  resolved provider/run identity → one Concept per page; `recrawl` replaces the prior pages), plus
  **FAQ** Concepts (`createFaqAction`,
  `frontmatter.type = "FAQ"`). The cron claims crawls atomically with a renewable lease; a
  least-recently-attempted partial index bounds each sweep and prevents a widget poll from
  finalizing the same crawl concurrently.
- **Website crawl safety** (`packages/agent/src/crawl-target.ts`, `pinned-fetch.ts`): every provider rejects
  non-HTTP(S), credentialed, loopback/private/link-local/metadata, and privately-resolving start
  targets before submission. Local also revalidates every redirect, enforces same-origin traversal,
  pins connections to the public DNS answer that passed validation, limits responses to 5 MB, and
  has page plus total deadlines. The remote providers (Apify, Crawl4AI) receive the validated
  hostname and resolve it in their own network; remote DNS pinning is therefore outside this
  process's boundary. Crawl4AI credentials are server-only and redacted from any Source error,
  Alert, or telemetry.
- Each Source becomes **Concepts** (OKF markdown + YAML frontmatter), then chunked and
  **embedded**. `concepts.excluded` drops a page from retrieval without deleting it.
- **Verbatim, not rewritten** (ADR-0025): a file or pasted-text Source is stored as its own words,
  the pass-through `Document` Concept(s) from `sourceConceptDrafts`, split only at
  `MAX_CONCEPT_BODY_CHARS`. No model runs at ingestion. Crawled pages and FAQs were already
  verbatim or hand-written. The old model rewrite (`okf-enricher/...` Concepts plus a
  `Source Text` companion) survives only on Sources not yet re-ingested;
  `enqueueVerbatimReingests`, behind the manual `/api/cron/reingest-verbatim` route, rebuilds them
  from their companions through the ordinary generation swap.
- **OKF v0.2 frontmatter** (`packages/core/src/okf.ts`, exported by `@agent-hub/core`): every
  Concept we write stamps `generated: { by, at }` in the actor convention
  (`process:okf-ingest-passthrough`, `process:website-crawl`, `human:<userId>`, …) and `sources: [{ id,
  resource, title }]` naming what it derives from; accepting a Suggested Fix stamps `verified`.
  Consumers derive trust tier / staleness / last-change only through `trustTier`,
  `conceptStatus`, `isStale`, `conceptGeneratedAt`, the last of which falls back to the legacy
  v0.1 `timestamp` on pre-upgrade rows (no backfill; see ADR-0002's v0.2 update for why).
- **One write seam** (`packages/agent/src/ingest.ts`): every route that lands knowledge,
  file or text source (`ingestSource`), crawled page (`crawlWebsiteSource`), FAQ (`createFaqAction`),
  goes through **`persistConcept`** (create Concept + `embedConcept` index, title-prefixed). The
  website route owns the whole Source status lifecycle, so a config/crawl/ingest failure lands in
  exactly one `error` update (no double-catch). `chunkMarkdown` + `persistConcept` are unit-tested.
- **Embeddings** (`packages/agent/src/embeddings.ts`): fixed `DIMS = 1536`, **zero-padded** so every provider
  shares one pgvector column + HNSW index (cosine is unaffected by padding). Model preference:
  OpenAI `text-embedding-3-small` → Google `text-embedding-004` → **null ⇒ lexical fallback**
  (Anthropic has no embeddings API).
- **Retrieval**: `match_chunks_linked(assistant_id, collection_id, query_embedding, k)` cosine
  search, scoped by the **assistant↔source link table** rather than by Collection (#733/#741,
  Collections are org-owned, so membership says nothing about which Assistant answers from a
  Source); the lexical fallback narrows through the same link set in SQL. Results resolve to
  **Concept → Source** so replies cite named Sources, never opaque chunks.
- **Rerank** (`packages/agent/src/rerank.ts`, ADR-0025): `buildKnowledgeSearcher` and the
  Teammate's `buildCollectionSearcher` ask the index for `RERANK_CANDIDATES = 20` and return the
  `KNOWLEDGE_SEARCH_LIMIT = 6` that `voyage/rerank-2.5` ranks highest, through the AI Gateway on
  the platform `AI_GATEWAY_API_KEY` only (never a Provider Connection). The stage reorders and
  truncates the index's own results, so citations and every consumer see the same shape, and
  `similarity` stays the retrieval score. It fails open to the index's order on a missing key, a
  provider error or a 1.5 s timeout; five consecutive failures per Organization raise a `system`
  Alert that the next reranked search clears. Each call meters a `rerank` usage row on the query
  embedding's spenders. The 20 candidates come from `searchChunks`, so they carry its per-Source cap
  (3) and cosine floor, which the offline bench did not have.

> The 1536-dim padding is a deliberate trade-off (one shared index vs. cross-model similarity caveats
> and a costly future dimension migration); rationale kept inline here rather than as its own ADR. The
> invariant lives in `padEmbedding` (`embeddings.ts`, exported + unit-tested, incl. cosine-preservation).

**Citation rendering** is one shared component, `CitationList` (`components/chat/citation-list.tsx`),
used by the widget, the admin Preview, and the Inbox transcript. Since citations always resolve to a
Concept → Source (ADR-0002), the chip that displays that shape lives in one place; the three surfaces
differ in theming/interactivity for other reply parts but not for citations.

---

## 8. Providers, models & secrets -> see [ADR-0007](adr/0007-retire-subscriptions-federated-credentials.md)

- **Provider Connections** (`provider_connections`): `platform` (our keys), `api_key`
  (BYOK, encrypted, validated live on connect via `packages/agent/src/validate-key.ts`), and `federated`
  (tenant-billed keyless enterprise auth; no stored secret). Legacy `subscription` rows are retired
  and never resolve as hosted credentials. Local demo Preview invokes authenticated Codex/Claude
  CLIs directly. Hosted Preview uses a signed desktop connector: the server queues an opaque model
  invocation, the paired Member's connector claims it, invokes the official CLI locally, and returns
  only the model result plus provider-reported token counts. Local default-model selection is source-qualified and
  a local override is accepted only for a provider verified by that Member's relay. Credentials remain
  on the Member's device. The generic macOS `.pkg` installs a per-user LaunchAgent;
  the Windows NSIS `.exe` installs under `%LOCALAPPDATA%` and registers only per-user
  `HKCU` startup/uninstall entries, without administrator elevation. Both pair after
  install to the current Member + Organization. If a deployment has neither a
  configured signed-asset URL nor a bundled binary, the authenticated route emits
  a small per-user setup ZIP for the selected OS instead of a JSON error (ADR-0015).
- **Resolution** (`packages/agent/src/models.ts`): `resolveProviderCredential(provider, connections, resolution)`
  returns a credential capability (`api_key`, `platform`, or provider-specific federated capability)
  instead of assuming every connection is an API key string. BYOK wins, then federated, then platform
  env fallback. `resolveProviderKey` remains only as a compatibility wrapper for static-key callers.
  Google Vertex federated runtime uses Vercel OIDC + GCP WIF through `packages/agent/src/google-vertex.ts`.
  Anthropic WIF and Azure OpenAI are modeled in `ProviderConnection.config` for follow-up adapters;
  Azure OpenAI is distinct from direct OpenAI because it has endpoint, deployment and Entra config.
  `getChatModel(provider, modelId, connections, resolution)` and
  `getClassifierModel(provider, connections, resolution)` return AI-SDK clients. Model catalog
  (`packages/agent/src/catalog.ts`): Anthropic `claude-opus-4-8` / `claude-sonnet-5`;
  OpenAI `gpt-5.1` / `gpt-5.4-mini`; Google `gemini-3.5-flash` / `gemini-3.5-flash-lite` /
  `gemini-2.5-flash-lite`. The **classifier** uses a cheap model tier per provider (Sonnet 5 /
  `gpt-5.4-mini` / `gemini-3.5-flash-lite`), resolved separately from the answer model and metered
  separately in the usage ledger. Retired ids (`claude-haiku-4-5`, `gpt-5.1-mini`,
  `gemini-3.1-flash-lite`) live in `RETIRED_MODELS`: an Assistant still saved with one runs its
  successor, and pricing keeps their rows so recorded usage keeps its price.
- **The fourth provider family**: `openai_compatible` (#436), any server speaking the OpenAI API.
  It has **no static catalog**: the model ids live on the connection config (or the
  `OPENAI_COMPATIBLE_*` env fallback, so a self-host runs fully local with zero in-app config), and
  its API key is optional because many local servers ignore auth. `resolveOpenAiCompatibleCredential`
  therefore treats "a connection exists" as BYOK rather than "a key is stored".
- **Cross-provider fallback** (`resolveChatModel`): when the assistant's configured provider has no
  credential, another provider answers at its **cheap tier** (`FALLBACK_MODEL`), flagged
  `usedFallback`. Degrading to the keyword engine instead is deliberately *not* the behavior, the
  system prompt would silently stop applying. The keyword router is reached only when no provider
  anywhere resolves.
- **Secrets**: AES-256-GCM via `@agent-hub/core` (`packages/core/src/crypto.ts`), key from `APP_ENCRYPTION_KEY`. Sealed
  values: BYOK keys, ServiceNow ticketing creds (`clientSecret`/`password` are redacted before any
  payload reaches the client, see `help-desks/[deskId]/page.tsx`).

---

## 9. Publishing model (immutable snapshots)

`publishAssistantAction` captures a **`Publication`**: a versioned, immutable jsonb snapshot of the
assistant config + all flows + collection references. Snapshots published before the Entities
feature was removed still carry an `entities` key, and the runtime ignores it. The
snapshot's field selection lives in one
tested place, **`buildPublicationConfig(assistant, flows, collections)`** (`packages/db/publication.ts`),
so a newly-added `Assistant` field can't silently be omitted from new Publications (a unit test asserts
the captured key set). The widget always serves the **latest** Publication (`/widget/[id]` and
`/api/widget/[id]/*` read the snapshot, not the live row), so admin edits are invisible to end users
until the next publish; `republishAction` restores an older snapshot as a new version. Both publish
actions call `invalidatePublication(assistantId)` (`lib/widget-db.ts`) so the per-assistant
Publication cache is busted exactly when a new version exists, "latest" stays exact without
re-querying per request. Rationale
(safety/rollback vs. staleness) is captured here rather than a separate ADR because the README already
states it.

### 9.1 Email as a channel

An Assistant can also take email, where the deployment sets `INBOUND_EMAIL_*`. It has no Publication and
runs no Conversation Turn. `POST /api/email/inbound` checks the Svix signature, then `receiveEmail`
(`packages/agent/src/inbound-email.ts`) stores a Conversation with `metadata.origin: "email"`. Ids come from
the provider's email id, so the provider's retry is the only queue. A Member's reply is saved first and then
sent through `OperationPorts.inboundEmail`, and later events move its status. Three tables hold the email
side: `email_addresses`, `email_threads` (reply tokens, readable by no Member) and `email_messages`; the
service role alone writes them. Operations and limits: [`docs/runbooks/inbound-email.md`](runbooks/inbound-email.md).

---

## 10. Extension seams (where to plug in)

| Add a… | Steps |
|--------|-------|
| **Flow action type** | 1) add to `FlowAction` union (`packages/core/src/types.ts`); 2) optional per-action config in `FlowActionSettings`; 3) add one **Adapter** + register it in `ACTION_HANDLERS` (`packages/agent/src/actions.ts`), the single home for action rendering (spec #194; the offline/no-model path runs the same registry); if it has a post-commit side effect, add an `ActionEffect` kind (`types.ts`) + a case in `effects.ts`; 4) extend the `ChatReplyPart` union (`runtime/types.ts`) if the action renders a new part shape; 5) add builder UI in `flow-builder.tsx` + catalog in `lib/flow-actions.ts`. |
| **Flow condition kind** | Add the member to the `FlowCondition` union in `packages/core/src/types.ts`. **Objective kind** (a checkable fact): add its evaluator + completeness rule to `packages/core/src/flow-conditions.ts`, the gate in `messageFlowCandidates` and the Flow Builder's validation both read it, so there is one rule; if it needs a new input, extend `FlowRoutingContext` and thread it from `turn.ts`. **Semantic kind** (a judgement): teach `flowCatalogEntry` to render it. Then add the picker entry in `apps/web/src/lib/flow-conditions.ts` and a card branch in `flow-builder.tsx`. No migration, `flows.conditions` is unconstrained JSONB. |
| **Trigger** | Add to `FlowTrigger` (`types.ts:16`); the *message* path only routes `message` flows, non-message triggers need a client event + a new runtime entry to fire them. |
| **Knowledge source kind** | Add to `SourceKind` (`types.ts:358`) + a config shape; add one **Extractor** to `EXTRACTORS` (`packages/agent/src/extract.ts`) for its raw-input→text step; if it needs its own pipeline (like `website`), add an `IngestJob` kind (`packages/agent/src/jobs.ts`); add a server action; retrieval already flows through chunks. |
| **Tool** (agent-facing capability) | Add a `RuntimeToolSpec` in `packages/agent/src/tools.ts` and, if it should be gateable, a `BUILT_IN_DEFAULTS` entry + the Tools & Skills toggle. `instrumentAction()` supplies lifecycle events, error containment and Thinking-panel progress for ordinary specs; `renderTableTool()` is registered directly because it owns that lifecycle itself. No engine edit is needed. An org can also reach its own HTTP API with no deploy by describing endpoints in its **API integration** catalogue; an MCP-style client would slot in as a tool *provider*, spreading its list into what `buildToolset` returns. |
| **Provider** | Add to `Provider` union + `MODEL_CATALOG` (`catalog.ts`); wire the AI-SDK client in `buildModel` (`models.ts`) and, if the family has no fixed catalog, teach `configuredModelId` where its model id comes from (+ embeddings if available). |
| **Runtime public capability** | The chat runtime is a **deep, gray-box module** (ADR-0005/ADR-0018): add the capability inside `packages/agent/src/` freely, then decide if it's public, if so, export it from the right barrel (`index.ts` server / `client.ts` client-safe / `local-providers.ts` provider CLIs) **and** update `interface.test.ts`. Consumers import one of those three specifiers; an internal (`@agent-hub/agent/<file>`) is not in the `exports` map, so it does not resolve. |
| **A fact the runtime needs from Next** | Never import `next/*` into `packages/agent`. Add a port to `host.ts` with a default that keeps the runtime correct unwired, export `registerRuntimeHost`'s new field through the barrel, update `interface.test.ts`, and register the Next implementation in `apps/web/src/instrumentation.ts`. |

**Golden rule** (context.md invariant): new generative behavior belongs **inside an action**
(like `search_knowledge`), never above the router.

**Runtime module boundary** (ADR-0005, amended by ADR-0018): the runtime is the `@agent-hub/agent`
package, exposing exactly three entry points, `@agent-hub/agent` (server), `@agent-hub/agent/client`
(client-safe) and `@agent-hub/agent/local-providers` (provider CLIs). Its `exports` map declares only
those, so a deep import into internals **does not resolve** in `tsc` or the bundler; the barrels'
export shape is locked by `interface.test.ts`. Read the barrels to learn what the runtime does; open
internals only to change behavior.

The package is **framework-free**, no `next/*` import anywhere in it. The two facts it needs from its
host are ports in `packages/agent/src/host.ts` (the cached platform-prompt read, and running work
after the response), registered by `apps/web/src/instrumentation.ts` and defaulted so the runtime
stays correct unwired. (Security sealing lives in `@agent-hub/core` and improvement-email templates in
`apps/web/src/lib/notify.ts`: deliberately *outside* the runtime, since they aren't chat.)

---

## 11. Environment & running

- **Zero-config demo**: with no Supabase env, the app runs on the mock `Db` + demo session (seeded
  org/assistants). Chat uses the deterministic engine unless an LLM key is present.
- **Full stack**: set `NEXT_PUBLIC_SUPABASE_URL` + anon key (+ service role where needed),
  `APP_ENCRYPTION_KEY` (secret sealing), provider keys (`ANTHROPIC_API_KEY` etc. as platform keys or
  via org BYOK), and optionally `APIFY_API_TOKEN` for Apify website crawls. Local crawling needs no
  crawler credential. Apply `supabase/migrations/*` in order;
  `seed.sql` loads the demo org + 8 assistants.

---

## 12. Status snapshot (what actually runs today)

- **Live**: multi-tenant admin (all ten SETUP sections, Preview/General/Knowledge/Flows/Tools &
  Skills/Goals/Help Desks/Style/Authentication/Publish), LLM widget runtime (classifier routing +
  Agentic Search + streaming), OKF knowledge (text/url/file/website/FAQ) with pgvector + lexical
  fallback and a rerank stage (ADR-0025), Publications, Inbox, Insights overview, Improvements,
  Alerts, provider connections (platform + BYOK + federated + OpenAI-compatible), 4-role RBAC + RLS.
- **Agentic layer** (§5.4): per-turn tool registry (`searchKnowledge` on unless a Teammate has an
  empty Knowledge Scope, `remember` on, `fetchUrl` and `renderTable` opt-in,
  plus the API catalogue triad and the two windowed readers when an integration and a document
  reader are wired; a Teammate turn adds its granted-action tools, the two memory writes and, with
  colleagues to name, `referToTeammate`),
  opt-in SSO long-term-memory promotion and recall, org Skills layered into the prompt and
  snapshotted into Publications, turn sessions with a `remember` memory layer, and the bounded
  search budget. **[target]** an MCP tool *provider*, the registry seam exists, the client does not.
- **AI Teammates** (spec #767, effort 1): the Assistant's internal sibling, org-level agents Members
  chat with in a Teammates section. A Teammate is configuration over the same chat runtime, so there
  is no second engine: a persona prompt layer, a Knowledge Scope of Library Collections **and
  individual Library Sources** (websites, files, FAQs, unioned into one search by
  `buildCollectionSearcher` and deduplicated back to one top-k), action
  grants, and a three-layer document memory (User / Agent / Project), projected onto the runtime's
  `Assistant` shape by `teammateRuntimeAssistant`. What runs today: the entity with visibility +
  soft delete + per-Member roster hiding, scoped chat with citations, grant rows with a capability
  ceiling and an explicit approval-bypass (the one ADR-0017 relaxation), granted domains as tools
  that leave a card in the transcript, the three memory layers with history and revert, Projects,
  Routines on an hourly cron (`/api/cron/run-routines`) with a failure Alert that auto-resolves, and
  1:1 referral handoff cards. Teammate turns run on org Provider Connections, or the Member's own
  personal subscription for their own attended turns (ADR-0007 as amended), never on somebody else's
  and never unattended. Teammate conversations are excluded from the Insights Visitor population.
- **Teammate channels** (spec #778, effort 2): a named thread holding N Members and N Teammates, its
  own entity owning its own messages, because a Conversation is single-subject by construction and a
  roster on it would make the widget, Inbox, Insights and export reads each ask whether a row is a
  group. What runs today: channel CRUD and roster (any Member opens one; the creator or an admin
  renames, removes and closes it), mention-only activation resolved against the roster (which is what
  makes the channel the perimeter, an outside name is ordinary text), autonomous agent-to-agent
  chains capped at 10 turns and 2 per Teammate by pure functions in `core` counted from the
  transcript, a `system` marker in the thread when a cap or a failed turn stops one, the shared
  transcript component with per-author rendering, a 0..1 Project binding that is both shared context
  and where the decision-writing tool points, unread badges with mention-only highlighting, and
  group access through the Teammates workspace. The former Inbox Groups pages redirect to `/inbox`. `streamChannelChain`
  reuses the 1:1 turn (persona, Knowledge Scope search, granted actions, memory layers) with the two
  #776 departures: the User memory layer is the chain-starter's only, and the Project layer can be two
  documents. Chains run on org Provider Connections only, and the same budget/activation/plan gates a
  Conversation Turn applies are read once per chain. The domain rides the same registry discipline as
  the rest: nine `/api/v1` routes, `ciele channels …`, the `manage_channels` MCP tool, and a
  Developer Panel claim. Posting is the one thing with no machine route, because a message starts a
  chain of model turns; the pinned Db enforces it rather than a comment. **[target]** Routines
  posting into a channel, and a channel export (the message-level JSON export assumes a
  single-subject Conversation).
- **Quality loop** (§5.5): standing goals, the independent answer verifier, per-flow trust tiers, and
  the weekly compost pass, all on one nightly cron. `watch`-tier escalation is the only tier-driven
  runtime behavior so far.
- **Editions**: one codebase; `packages/agent/src/ee.ts` is the single edition-gating registry and OSS ships
  inert no-op defaults (metering allows every call, billing reports no subscription). The public
  mirror simply omits the enterprise tree, and a nightly cron auto-cuts a release out of whatever
  landed that day (`.github/workflows/auto-release.yml` → `oss-release.yml`).
- **Tests**: offline Vitest suites, ~120 colocated `*.test.ts` files across `apps/web` and
  `packages/` (plus the `deploy/` compose contract): see the coverage list in §1 (`pnpm test`).
- **Ingestion**: extraction behind the `EXTRACTORS` registry (cheerio HTML→text, PDF, DOCX, plain
  text) and the pipeline running off the request path as **Ingestion Jobs** (in-process `after()`
  adapter; queue adapter is a later swap). The Knowledge UI polls Source status while processing.
- **Flow Actions**, all 11 now dispatch through the handler registry (`actions.ts`): `improvement`
  (creates + links an Improvement, via a deferred effect), `api_request` (full config: auth/headers/
  query/body/JSON-path/template-vars, egress-guarded), `handover` (acknowledge + halt, then one
  hop into the target Assistant's latest Publication for the same message, `handover.ts`),
  `send_email` (deferred effect via the **Resend** email transport; honest copy when unconfigured).
- **Basic Interaction** (#565): a built-in Flow, first in priority, whose one action `basic_reply`
  answers conversational courtesy in a single model call, no retrieval, no tools, no trace, so no
  Thinking panel. Ships in `DEFAULT_FLOWS` and is backfilled onto existing Assistants at
  `min(position) - 1` (no existing row is touched). Counted as an AI answer; excluded from the
  verifier, the trust ledger and watch-tier escalation because it cites nothing. Selection is
  two-tier: `basicInteractionFlow` (`packages/core/src/basic-interaction.ts`) short-circuits Intent
  Classification from **one** call site above the chat-model branch, so both engines share the
  decision and a courtesy turn costs **zero** routing calls; the classifier catalogue backstops
  whatever the predicate misses. The predicate's shared normaliser/stopwords live in
  `packages/core/src/text.ts`: moved out of the keyword router rather than duplicated.
  Live widgets pick it up on the next **Publication**, snapshots are immutable by design.
- **Socratic flow**: a built-in, disabled-by-default message Flow on every Assistant. Its
  conversation-context examples distinguish requests to produce academic work from requests
  for deadlines, summaries, or study plans. When enabled, it searches knowledge and guides
  the student with questions instead of completing the work. New Assistants get it from
  `DEFAULT_FLOWS`; the migration backfills existing Assistants.
- **Escalation & desks**: the escalation email channel sends for real and reports non-delivery to
  the widget (mailto fallback); **"AI recommended help desk"** is live, the turn resolves the
  selected desks and a cached classifier pick attaches `helpDeskId` to escalation chips. The
  `api_endpoint` channel submits its form too: `escalateConversation` (`apps/web/src/lib/escalation.ts`)
  POSTs it to the configured URL through the egress-guarded request core in
  `packages/agent/src/api-request.ts`. Of a channel's Conversation Data toggles only `fullChatHistory`
  is read; `chatSummary`, `userData` and `metadata` are stored and shown but inert.
- **FAQ quick replies** answer with the curated FAQ Concept body **verbatim** (no model call,
  cited), via `Db.findFaqConcept` + a Conversation Turn short-circuit.
- **Retrieval hardening**: `searchChunks` tops up partial vector results with lexical matches
  (null-embedding chunks are never masked); `match_chunks_linked` filters `concepts.excluded` in SQL.
- **[partial]**: `handover` lasts one turn, the Conversation stays on the origin Assistant; embedding
  failures still degrade silently to null embeddings with no Alert/backfill (#312); `ticket` and
  `salesforce_chat` channels render info-only in the widget (`toEscalationChannel` in
  `apps/web/src/lib/escalation-desks.ts` returns no target for them), and no ticket is created on
  escalation.
- **[stored-but-inert]**: non-message triggers; rich condition types (role/url/course/schedule).
- **⬜ out of scope**: the reference's education modules, AI Tutor and AI Feedback have no SETUP
  section and no `study_mode`/`h5p` flow actions. (Style and Authentication, previously listed here as
  disabled, are live sections now, see §2.3.)
- **provider connections**: API keys remain supported; hosted consumer subscription credentials are
  retired (see ADR-0007). Per-Member local subscriptions can resolve only for Preview through the
  direct local adapter or paired connector relay; Widget resolution excludes them (ADR-0015). Federated/keyless
  auth is implemented for Google Vertex runtime and modeled for Anthropic WIF + Azure OpenAI follow-up
  adapters. Platform-plan billing (Stripe) is the remaining tier.
- **Enforced deep modules**: `packages/db` (the `Db` seam, contract-tested) and `packages/agent`
  (three declared `exports` entries make deep imports unresolvable, surface locked by
  `interface.test.ts`: ADR-0005/ADR-0018) are the two modules whose interfaces the tooling enforces;
  the rest of `apps/web` composes over them.

- **Internal Notes** on a Conversation run end to end in the console and nowhere else. They live in
  `conversation_notes`, outside every read of `messages`; operations in
  `packages/ops/src/conversation-notes.ts`, card in `apps/web/src/components/inbox/conversation-notes.tsx`.
  A mention goes out through the `workLog` port to the Members the `membersWhoCan` port names.

- **Presence** in the Inbox (who else has the Conversation open) is one beat every 20 s, or 8 s in
  company, from `apps/web/src/lib/presence/presence.ts` to `POST /api/presence`. The database function
  `touch_member_presence` checks access, writes the caller's row and answers the others in one statement.
  Nothing else can read `member_presence`. `presence.touch` in `packages/ops/src/presence.ts` declares
  `effect: "read"`, so a beat writes no audit row.

- **Contacts** are made by the database: triggers of `20261228160000_contacts.sql` link an SSO
  Conversation on insert, or when its verified email arrives, and `escalateConversation` links a typed
  email through `identify_conversation_contact`. A failure is a warning, never a stopped chat. Every
  count is an aggregate over `contact_conversations` as the caller, so RLS limits it to the Assistants
  they may open. The mock repeats the rules in `packages/db/src/contacts.ts`, held by the contract
  suite. Operations in `packages/ops/src/contacts.ts`, console only.

- **Conversation triage** (status, priority, Labels, assignee) is columns on `conversations`, written
  only by `triage_conversations` and by the triggers of `20261227140000_conversation_triage.sql`:
  they guard who writes, stamp the times, open on an escalation, a wait or a takeover, and reopen on
  a Visitor message. The mock runs the same rules (`settleConversationTriage` in core) and the
  contract suite holds the two together. Operations in `packages/ops/src/conversation-triage.ts`.

- **Response Targets** are rows in `response_targets` with their due time already computed.
  `escalateConversation` starts them (`startDeskResponseTargets` in `packages/ops`), and two triggers
  of `20261227150000_response_targets.sql` end them: the first operator message, and the close. No job
  runs, because late is `due_at < now` at read time (`packages/core/src/response-targets.ts`).

- **Work section** (#1061-#1070): Projects and Tasks run end to end in the console (List, Board,
  Table, Calendar, Timeline, Saved Views, comments, Member Notifications, files) and over
  `/api/v1`, `ciele tasks`, the `manage_tasks` MCP tool and the Teammate `tasks` grant. Rules live
  in `packages/core/src/work.ts` and `work-view.ts`, operations in `packages/ops/src/tasks.ts`,
  `task-comments.ts`, `project-files.ts`, `projects-work.ts`, `member-notifications.ts` and
  `work-reads.ts`; the activity log and notifications are written through the `workLog` port,
  objects removed through the `workFiles` port, and an Improvement whose linked Tasks are all
  done moves to In review through the `improvementSettlement` port (ADR-0027). The shell
  patterns of spec #1060 ship beside it (#1071-#1074): the keyboard layer (`?`, `G` sequences,
  `N`/`P`, `[`, `/`, Cmd/Ctrl+Enter, one binding table in `components/shell/shell-hotkeys.ts`),
  Find over Tasks and Projects with match highlighting and recent searches, the offline banner,
  the in-shell 404, a document title per page, Monday weeks, the Roles matrix, multi-address
  invites and `toast.undo()`.

Keep this section honest: it's the fastest way for a new contributor (human or agent) to know what to
trust versus what to build.

### Platform reporting

The enterprise edition hosts global reporting at `/insights/admin` in the web app. The Insights layout resolves the `platformAdmin` capability and appends **Admin** only for explicit Owner/Admin Members of the designated Organization. The page authorizes again before each global read. `platform_admin_organization` stores one immutable Organization ID and is service-role-only; naming an Organization Ciele grants no access.

Cross-Organization reporting uses a separate privileged read path, without widening the tenant-scoped `Db` contract. Closed UTC days come from the durable usage rollup and today comes from the live ledger. Shared pricing distinguishes total estimated cost from platform-funded cost. The public edition returns no access or report.
