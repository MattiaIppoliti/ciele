# packages/agent, `@agent-hub/agent`

The chat runtime, as a deep module with a real package boundary (ADR-0005, as amended by
ADR-0018). ~110 files.
Read `src/index.ts`, `src/client.ts` and `src/local-providers.ts` first, their header comments
*are* the module overview, and every export is annotated with why it is public. Only open internals
when you are changing behaviour.

**Framework-free by contract.** Nothing here imports `next/*`. The facts the runtime needs from
its host are ports in `src/host.ts`, registered once at startup (apps/web does it from
`src/instrumentation.ts`) and all defaulted so the runtime stays correct unwired:

- `getPlatformSystemPrompt()`, default: the shipped `DEFAULT_PLATFORM_PROMPT`. apps/web registers a
  tagged, cached, service-role read of the owner's stored override.
- `scheduleAfterResponse(work)`, default: **drop it**. Every caller has already written a durable
  job-ledger row and cron drains it, so an unregistered host costs first-response latency, never
  work. apps/web registers Next's `after()`.
- `allowRelaxedEgress()`, default: **false** (strict: no plain HTTP, no loopback for
  tenant-configured outbound requests). apps/web relaxes it for `next dev` and for Vercel
  preview/development only. It is tested **positively**: `VERCEL_ENV` is unset everywhere that is
  not Vercel, so the old `VERCEL_ENV !== "production"` read an absent variable as a dev signal and
  relaxed the policy on every self-host, Docker and Desktop install.

## Commands

```bash
pnpm --filter @agent-hub/agent test           # vitest run, minus **/*.security.test.ts
pnpm --filter @agent-hub/agent test:security  # the *.security.test.ts suites, their own turbo task
pnpm --filter @agent-hub/agent typecheck      # tsc --noEmit
```

Single test file: `pnpm --filter @agent-hub/agent exec vitest run src/engine.test.ts`.

## Orientation

- `turn.ts`: `streamConversationTurn`, the single entrypoint for answering a message.
- `channel-turn.ts`: `streamChannelChain` (#778), everything one message sets off in a Teammate
  channel. A loop over a queue, not a recursion, because the caps are properties of the chain; the
  caps and the mention resolver themselves are pure functions in `@agent-hub/core`, so "the eleventh
  turn never runs" is asserted with an injected `runTurn` and no provider.
- `engine.ts`: flow routing + action execution; `actions.ts`, the action handler registry.
- `agentic-search/`, `retrieval.ts` (the one searcher factory), `rerank.ts`, `embeddings.ts`, retrieval.
- `ingest.ts` / `extract.ts` / `jobs.ts`, knowledge ingestion and the durable job layer.
- `scheduled.ts`: one function per cron tick (`sweepDueRecrawls`, `finalizeDueCrawls`); the cron
  endpoints in apps/web are auth-and-serialize adapters over these.
- `tools.ts` / `catalog.ts` / `models.ts`, tool registry and the provider/model catalog.
- `render-tools.ts`, the `renderTable` schema and part builder. `tools.ts` registers
  `renderTableTool` directly with the same lifecycle, panel row and Simplified-thinking narration as
  an instrumented action, and its arguments stream to the client as `tool-input-delta` so the
  component materializes.
  `reply-components.ts` (client-safe) is the **one** normalizer, the caps and the squaring rule that
  the zod schema, the part builder, the Inbox export and the live client's provisional render all
  share; three copies of that rule had already diverged once. `partial-json.ts` (client-safe, zero
  imports) parses the streamed accumulation into props; `component-text.ts` flattens a component
  back to text for the Inbox export.
- `local-subscriptions.ts` / `local-subscription-model.ts`, provider CLIs as an inference backend
  (ADR-0015), published through the `./local-providers` barrel.
- `inbound-email.ts`: email as Conversations. It runs no turn, and it never logs an address, a subject or a text.
- `egress.ts`, `trust.ts`, `redact.ts`, `pinned-fetch.ts`, the outbound-request guardrails.
- `pii-masking.ts`: the PII masking Guardrail's runtime (#1078). A turn opens a masking scope;
  `buildModel` puts the masking middleware on every language model, and the masker lives in
  core's `pii.ts`. Work after a turn (the Verdict, Suggested Fix, Compost, memory promotion,
  feedback triage) opens its own scope through `withPostTurnMasking` (#1080).
- `operator-draft.ts`: the reply proposed to the Member who holds a Conversation: one search and one
  structured call beside the turn, never through it, so nothing is saved and no Flow runs.
- `gated-call.ts`: the one door for a model call outside a turn: admitted, masked and metered, on
  Organization or platform keys only. Its test fails on a file that calls the AI SDK another way
  (`OWN_GATE` lists the exceptions with a reason). Queued work passes a refusal to `postponeRefused`:
  the ledger runs the job again the next UTC day, attempt given back, and fails it after a week.
  The two summaries, `task-suggestions.ts` (Tasks proposed to a Member, which
  stores nothing and restores masked values as neutral wording) and `meeting-notes.ts` go through it.
  A meeting transcript is sent whole, never through `clipMiddle`, with its own larger capacity.
- `conversation-summary.ts`: the escalation's Chat summary and the Inbox's Conversation Summary, on
  one admitted, masked and metered classifier call.
- `untrusted-content.ts`: the per-turn prompt fence and the persistence signal scanner (#801);
  `tools.ts`, `api-catalog-tools.ts`, `memories.ts` and `agent-learnings.ts` consume it.
- `host.ts`: the host ports above. `ee.ts`, the enterprise capability registry.
- Capacity, two modules that answer different questions. `rate-limit-retry.ts` is the middleware
  `buildModel` puts on every hosted model: a 429/529 is retried with full jitter and, once the budget
  is spent, becomes a `ProviderRateLimitedError`, which is deliberately not an `APICallError` so the
  AI SDK's own retry does not multiply it. `turn-concurrency.ts` is the slot a turn takes before its
  first model call (Postgres leases, shared across instances) and **fails open**, unlike
  `spend-admission.ts`. Both surface on the wire as an `error` event carrying `code`, which is the
  only thing a client may read as "try again in a few seconds".

## Rules

- **Adding a public capability is two edits, not one**: export it from the right barrel, `index.ts`
  (server), `client.ts` (client-safe: type-only or pure static data), `local-providers.ts` (provider
  CLIs), *and* update the expected export set in `interface.test.ts`. The test fails otherwise,
  that is the point (ADR-0005).
  - The exception, stated so nobody has to re-derive it: `interface.test.ts` locks **value**
    exports only (types erase at runtime, see its header). A type-only widening, a new
    `export type`, or a method added to an existing capability interface, needs no edit there.
    Widening the value surface always does.
- **Do not import `next/*` or anything from `apps/web`.** If the runtime needs a fact only the host
  knows, add a port to `host.ts` with a default that keeps the runtime correct.
- **Domain types come from `@agent-hub/core`, data-access operations from `@agent-hub/db`**
  (ADR-0019). Pure domain logic, flow routing, OKF derivations, the Insights oracle, belongs in
  `core`, not here: this package is the *runtime*, not the vocabulary.
- `client.ts` must stay free of the AI SDK and anything server-only; a client component importing it
  should not pull server code into the bundle.
- Inside `src/`, files compose across internals freely, the boundary applies to consumers, and it is
  enforced by the `exports` map (a deep import does not resolve), not by a lint rule.
- `custom_message` (the Message action) is **verbatim**: `resolveTemplate` fills in template
  variables (`{{user.name}}`, `{{review.amount}}`) and no model touches the text. Generative behaviour belongs in
  `search_knowledge`, the Default behavior flow, and `basic_reply`, and nowhere else (see
  `agents.md`). `basic_reply` is the deliberate third: it generates, but it is the *only* generative
  action that never retrieves, so it must never assert a fact about the organization. A new action
  that wants to generate needs an argument for why it is not one of these three.
- Citations resolve to a Concept → Source, never an opaque chunk (ADR-0002).
- **Every request to a model provider is masked under an active PII masking scope.** A language
  model built by `buildModel` gets this through its middleware. Anything else that sends text to a
  provider (an evaluation model, an embedding, a reranker, a raw `fetch`) passes that text through
  `maskOutbound` or `maskOutboundValue` from `pii-masking.ts`. Outside a scope both are the
  identity, so the call costs nothing when masking is off. When you hand a model text from
  knowledge or a tool, seed it with its origin first (`seedOutbound`, or `piiOrigin` on a
  `RuntimeToolSpec`). The trace's per-origin counts read nothing else: a value you forget to seed
  is still masked, but counted as `other`. A job that sends Conversation text to a model after the
  turn wraps the call in `withPostTurnMasking`, which throws when the guardrail cannot be read:
  catch that and skip the call, never retry it unmasked. `turn.pii.test.ts` tags each request a
  turn sends by kind and asserts every kind ran, so a masked path that stops running fails it; a
  new provider it does not fake is invisible to it, so add the fake with the call.
- Published widget traffic runs only on Platform/API-key Provider Connections. A Member's own
  personal subscription runs only on their own internal surfaces, the Assistant Preview and their
  own Teammate chat turns (ADR-0001, ADR-0007 as amended by #769); `mayUsePersonalSubscription`
  in `models.ts` is the one predicate that decides it.

## Tests

Colocated and split by concern (`ingest.crawl.test.ts`, `ingest.security.test.ts`, …). Anything named
`*.security.test.ts` asserts SSRF/egress containment, a failure there is a security regression.
`test` excludes those files; `test:security` runs them, and `pnpm verify` and CI run it as a
separate turbo task so the failure is a job of its own.

`vitest.config.ts` caps `maxWorkers` and raises `testTimeout`: this suite and apps/web's are both
~56 files and turbo runs them concurrently, so an unbounded pool oversubscribes the CPU and trips
the default timeout on tests that assert behaviour, not speed.

```bash
pnpm --filter @agent-hub/agent test
```

## Related docs

`docs/agentic-chat-runtime.md`, `agents.md`, ADR-0003 (two engines), ADR-0005 (deep module +
package boundary), ADR-0006 (tools/sessions/skills), ADR-0015 (local CLI connections),
ADR-0017 (Suggested Fix; its graph half is superseded), ADR-0025 (verbatim chunks, rerank).
