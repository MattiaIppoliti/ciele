# Agent Hub

Multi-tenant SaaS admin platform where each company configures, tests and publishes its own AI assistants (chatbot widgets embeddable on the company's websites).

Every term below is encoded as a type in **`@agent-hub/core`** (`packages/core/src/types.ts`), and the
pure functions that derive facts from those terms live beside them (ADR-0019). Add the term here
first, then the type.

## Governance

**Audit log entry**:
An append-only record of a configuration operation. It records the Organization, time,
operation, effect, affected entity identifiers, actor snapshots, surface and outcome, and,
when the operation describes its own change, a readable target and each changed field
before and after. It never stores operation inputs, credentials or Visitor text. Owners
and Admins read it; entries expire after the Organization's audit retention period
(default 180 days) and Organization offboarding removes them.

**Assistant access override**:
A Member's access to one Assistant: Denied, Viewer, Editor or Admin, replacing their
Organization Role for that Assistant. Clearing it restores the Organization Role.
Owners always retain access. A Member's API keys and attended agents inherit that
Member's restrictions; changing an override is a consequential operation.

**Member assistant scope**:
Whether a Member reaches every Assistant (`all`, the default) or only the Assistants
they have an access row for (`selected`). For a selected Member an Assistant with no
row reads as Denied, so a new Assistant stays hidden until it is added. Owners are
never limited.

## Language

**Organization**:
A tenant company with its own isolated workspace of assistants and members.
_Avoid_: company, azienda, workspace, tenant (in code)

**Platform Organization**:
The single Organization designated by deployment staff to review usage and estimated costs across all Organizations. Explicit Owner/Admin Members see the final **Admin** tab in Insights. The designation uses its immutable ID, not its editable name; it does not widen ordinary Organization queries.

**Assistant**:
A configurable AI chatbot owned by one Organization, edited in the admin and published as a widget.
_Avoid_: agent, agente, bot, chatbot (as entity name)

**Member**:
A person (Supabase Auth user) belonging to one Organization with exactly one Role.
_Avoid_: user (ambiguous with widget end users), account

**Role**:
A named set of **Capabilities** an Organization gives to a Member, an invitation or an API key
(ADR-0028). Six are built in, **Owner, Admin, Editor, Support Agent, Viewer, Data Viewer**; every
one but Owner can be edited, and custom Roles can be created. Owner holds every Capability and is
locked. A Role is available at Organization level, Assistant level, or both. Each Role also has a
**tier**, the ladder Role (`admin`, `editor`, `support_agent`, `viewer`, `owner`) its highest
Capability sits at, kept only where a tier is the rule by design (runtime tables, oversight
reads); everything else, RLS included, checks the Capabilities. A Role given on one Assistant
replaces the Organization Role there for the Assistant-level Capabilities, up or down.
_Avoid_: permission level, group

**Capability**:
One thing a Member may do, named `area:action` (`flows:edit`, `inbox:operate`), from the catalogue
in `packages/core/src/capabilities.ts`. Every Operation declares one, or `member` for a Member's
own things. A Capability may require others (`flows:edit` requires `flows:view`), and one,
`personalSubscriptions:manage`, belongs to Owner alone.
_Avoid_: permission, scope, right

**Voice settings**:
Per-Assistant configuration for microphone transcription and AI-generated answer playback. Each capability selects a model from a connected Google, OpenAI or ElevenLabs provider; playback also selects a voice. Disabled by default and frozen into the Publication. Audio input becomes a draft before the Visitor sends it through normal Flow routing.
Voice input and output have separate language preferences, both defaulting to Auto. Input Auto detects the spoken language without translating the transcript. Output Auto answers in the latest input's language; an explicit output language guides generative replies and playback. Configured verbatim Flow messages remain unchanged. Playback selects one of three compatible voices.

**API Key**:
An Organization-scoped credential (`ciele_sk_…`) for programmatic access (CLI, MCP server, public API). Minted by an Admin+ Member, it acts with a Role capped at its creator's; only the secret's hash is stored, and revocation keeps the row for audit.
_Avoid_: token (ambiguous with invite tokens and LLM tokens), PAT

**Knowledge Collection**:
A named group of knowledge, anchorable in chat as context and represented as an OKF bundle. Owned by the Organization (PRD #726); each org has a default "Knowledge Library" Collection that hub-created items land in. It says nothing about which Assistant answers from a Source, the column that used to name an owning assistant is gone (#741), so **an assistant-scoped read narrows by the Assistant Knowledge Link, never by collection membership**.
_Avoid_: course (education-specific label), folder, dataset

**Source**:
An original artifact (file, URL, crawled website, pasted text, FAQ, or imported Application item) from which Documents are derived; cited in chat replies. Every knowledge item on the hub is a Source, a FAQ's question is its Source name, the answer stays on its Document.
_Avoid_: Document (that is the stored unit *under* a Source, not the Source itself), attachment

**Library**:
The org-level knowledge page (`/library/[tab]`, sidebar label **Library**): every Source across all Assistants in per-kind tabs (Websites / Files / Applications / FAQs), with linked-assistant chips, filters, add flows, and Direct access management. Renamed from "Knowledge Hub" so the sidebar stops showing two rows called Knowledge, the per-Assistant SETUP section keeps that name. Its one ambiguity is deliberate: "Library" is the page, while "Knowledge Library" is the default Collection the page writes into.
_Avoid_: knowledge bank (reference-platform phrasing), hub (the shipped label is Library)

**Application Connection**:
A read-only authorization to one external content system. OneDrive, Google Drive, Box and Dropbox Connections are owned by the Member who authorized them, within that Organization; every other provider's Connection is owned by the Organization. It stores sealed credentials and provider account metadata, but no Assistant scope. A Connection can back several Application Imports; a Member-owned Connection never makes its credentials available to another Member, even when an Import materializes Organization knowledge from it.
_Avoid_: integration (too broad), account (ambiguous), connector (the adapter in code)

**Application Scope**:
One selectable place in an external account, as its provider lists it now: a site, space, project, repository, folder, channel, category or language. An Import stores the scopes its editor picked (its *selected scopes*) with the provider coordinates that listing returned, so nothing a caller sends decides where Ciele reads.
_Avoid_: resource, path, filter

**Application Import**:
A configured content selection on one Application Connection, linked to one Knowledge Collection and zero or more Assistants. It owns the sync cadence, provider-specific selection, checkpoint, status, and run history. Each remote item it discovers becomes an Application Source.
_Avoid_: sync (the operation), connection (the authorization), data source

**Application Source**:
A Source materialized from one remote item found by an Application Import. Its stable mapping retains the provider remote ID, canonical URL, revision, and last-seen time so later syncs update the same Source and preserve citations.
_Avoid_: imported document, mirror, cache

**Connector**:
The provider adapter that lists and normalizes remote content for an Application Import. Connectors perform read-only API calls and return provider-neutral artifacts; the common sync service owns Source persistence, Assistant links, ingestion, checkpoints, retries, and run reports.
_Avoid_: Application Connection (stored authorization), plugin

**Connector Action**:
The Flow Action that runs one catalogued operation (a ServiceNow record, a Salesforce query, a Slack message, a Drive file) against a connected system through an Application Connection the Organization holds; a Member-owned Drive connection may back it only on the operator surfaces (Preview, Teammate chat) and only for its owner, and Publish refuses such a Flow. It is the *write* counterpart of a Connector: the same Connection, a different catalogue, and the only way a Flow reaches those systems. Its settings name the Connection and the catalogue key, never a credential, so a Publication snapshot carries none. In the console palette it is the **Connector** category, one tile per provider.
_Avoid_: integration action, webhook (that is the **HTTP Webhook** gate), API request (the generic HTTP action with its own credential)

**Human Review**:
The Flow Action that stops a turn and asks named Members for a decision by email (from the Editor's own Microsoft 365 mailbox) or Slack (the Organization's bot), then continues the Flow only on approval. A linear gate, not a branch: rejected or expired halts with a configured message. Its request is a **Review Request**. The Preview simulates it (nothing sent, decided inline); a Teammate chat has no Flows and never reaches it.
_Avoid_: approval branch, escalation (that reaches a Help Desk), manual step

**Review Request**:
One approval a Human Review raised: the Conversation, the Flow and the action index it stopped at (the resumption cursor), the assignees, the Inputs schema, and its status, pending → approved | rejected | expired. Created by the runtime, closed exactly once by the first assignee's (or an Owner/Admin's) decision or by the clock, then resumed by a durable job. Decided through a signed link that opens a console page, never by parsing a reply.
_Avoid_: ticket, task, approval record

**HTTP Webhook**:
The Flow Action that sends a **subscribe** call to another system, stops the turn, and continues the Flow when that system calls back a signed address the subscribe call carried (`{{webhook.callbackUrl}}`). The same gate shape as a Human Review, closed by an anonymous caller holding the address instead of by a Member. An **unsubscribe** call, resolved at subscribe time so an edit to the Flow during the wait cannot move it, fires on every exit (callback or timeout) before the Flow continues. A subscribe call that fails halts the Flow at once. Its row is a **Webhook Subscription**. The Preview sends the subscribe call for real; an inbound HTTP Flow may not contain one, because it has no Conversation to resume into.
_Avoid_: callback action, listener, API request (the one-call action), hook

**Webhook Subscription**:
One awaited callback an HTTP Webhook raised: the Conversation, the Flow and the action index it stopped at, the resolved subscribe and unsubscribe calls, the expiry, and its status, pending → received | expired | failed (the subscribe call was refused). Created by the runtime before the subscribe call goes out, because the callback address names the row; closed exactly once by the first callback or by the clock, then resumed by a durable job. A second callback is acknowledged and changes nothing. Members read it in the Inbox; no Member writes it.
_Avoid_: webhook (alone, that is the action), registration, hook

**Outbound Webhook Subscription**:
An Organization's URL subscribed to named events. Ciele sends signed JSON through the durable job ledger, with one stable event id across retries. Owner and Admin Members manage the URL, event selection and paused state in Settings → Webhooks. Its signing secret is shown once. Payloads contain event metadata, never message text or escalation form values. This is separate from a **Webhook Subscription**, which waits for an HTTP Webhook callback inside a Flow.
_Avoid_: HTTP Webhook (the callback gate), callback subscription, integration action

**Webhook Delivery**:
One event sent to one Outbound Webhook Subscription, with its attempts, last response status and delivery time. A failed delivery retries for up to 24 hours; terminal failure raises an Alert, cleared by the next successful delivery to that subscription.

**Flow Continuation**:
The remaining actions of a Flow paused for Human Review, an HTTP Webhook, a Wait or the Visitor's choice in a Branch, using the Flow definition and accumulated values admitted before the pause. Ordinary edits apply to new executions; an explicit disable or unpublish stops pending continuations, and resumed actions remain subject to current authorization.
_Avoid_: replay (repeats earlier work), restart (begins a new execution), background turn

**On HTTP request**:
The fifth **Flow Trigger** (`http_request`): another system calls a Flow of a published Assistant at its own endpoint, authorized by an Organization API key, and holds the socket for the answer. Its **Flow Run** has no Conversation: no Visitor, no transcript, no Intent Classification (the URL names the Flow) and no conditions. The request reaches the actions as template variables (`{{request.body}}`, `{{request.query.*}}`, `{{request.header.*}}`, never the credential headers). It may run only the doing actions plus a **Response**; the two gates (Human Review, HTTP Webhook) are excluded because there is nowhere to resume to.
_Avoid_: webhook trigger, endpoint Flow, API trigger

**Internal event**:
The sixth **Flow Trigger** (`internal_event`, "When an event happens"): something that happened in the product, such as an escalation, a low rating or a failed knowledge sync, starts a Flow of the Assistant it belongs to. The events are the outbound webhook ones, one catalogue. The run is a background job with no Conversation Turn, no Visitor, no conditions and no model, it never repeats a step, and it uses the latest Publication while the live Flow is on. Improvement cannot follow "An improvement is created", because the Flow would start itself.
_Avoid_: automation, system trigger, event hook

**Response**:
The Flow Action (`respond`) that answers an On HTTP request run: a status code, optional headers and an optional body, each accepting template variables. It ends the Flow, because what a caller has been told cannot be changed by a later action. A Flow that ends without one answers 204; a Flow whose action fails before one answers 500. Meaningless on any other trigger.
_Avoid_: reply (that is the Assistant's), HTTP response (in UI), return

**Flows Agent**:
The system Teammate the console creates once per Assistant to build and edit that Assistant's Flows from the Flow Canvas. An ordinary Teammate to the runtime (persona layer, Conversations, grants, provider routing), marked `system_kind = flows_agent` and bound to its Assistant so the roster and the referral picker leave it out. Its one grant is the **flows** domain, whose two hand-back tools (`flows.draft`, `flows.propose`) validate a change and return it to the canvas; the Editor's unsaved draft takes it as one Undo step and Save stays the Editor's act. It never writes a Flow row.
_Avoid_: copilot, assistant builder, a second chat runtime

**Ciele AI**:
The Organization's default AI layer: one system Teammate per Organization (`system_kind = ciele_ai`), created the first time anybody opens Chat, and the thing `/teammates` opens on. It can be renamed and configured, never deleted, hidden or made private. It has no grants of its own: its three platform tools (list, describe, run) reach the admin platform's operations with the **chatting Member's own Role**, the same boundary an API key of theirs would have, and every **consequential** operation waits on the approval card. Its Knowledge Scope is every Collection the Member can read, resolved per turn.
_Avoid_: copilot, assistant (an Assistant is the widget), a second chat runtime

**Consequential operation**:
An operation that declares `effect: "consequential"` on itself: it removes or withdraws something, lifts a protection (a legal hold, a retention window), changes who may see or do what, reaches Visitors, or spends real money. Every operation declares one of `read`, `write` or `consequential`, and the `Operation` type requires it. Ciele AI waits for the Member's confirmation before each consequential call, and the tool itself refuses one nobody confirmed; a Teammate's curated catalogue offers none. Every operation also declares `agents`: `offered` to Ciele AI, or `withheld` with the reason.

**Assistant Knowledge Link**:
The M:N row tying one Assistant to one Source, what makes the Source answer for that Assistant. Replacing the set takes effect immediately in retrieval (knowledge is live, never snapshotted into Publications). Carries the per-assistant Direct access flag.
_Avoid_: share, subscription

**Direct Access**:
Per-(assistant, file) flag, default off: on, chat users can open the cited file's original from the AI chat via a short-lived signed URL; off, the file is still cited inline but the link stays hidden.
_Avoid_: public file, download toggle

**Document**:
One OKF v0.2 markdown document (YAML frontmatter + body) inside a Knowledge Collection, the unit the agent reads, links and cites, and the unit the console counts (`7 Documents`). Its frontmatter carries provenance and trust: `generated` (who wrote it), `verified` (who confirmed it), `sources` (what it derives from). **Concept** is the same thing in OKF's own vocabulary, so the format keeps that word where it speaks: `ConceptFrontmatter`, the `concepts` / `concept_chunks` tables and the functions over them (ADR-0002, amended 2026-09-20).
_Avoid_: page, note, chunk

**Actor**:
The OKF identity string on `generated.by` / `verified[].by`: `<producer>/<version>` for an agent, `human:<id>` for a person, `process:<id>` for an automated process. Build them with `okfActor`, never by hand, the `human:` prefix is what distinguishes a human review from a machine one.
_Avoid_: author, user (both ambiguous across the three forms)

**Trust tier**:
The level derived from a Document's `verified` field, unverified, machine-confirmed, or human-reviewed. Derived at read time, never stored, and advisory only: it never gates retrieval.
_Avoid_: confidence, score, credibility (OKF records signals, not verdicts)

**Publication**:
An immutable, versioned snapshot of an Assistant's config (General, Flows, Knowledge references, model) created by Publish; the live widget always serves the latest Publication. Rollback = republishing a previous one.
_Avoid_: deploy, release, version (alone)

**Widget**:
The embeddable chat UI (floating launcher button or iFrame) served on a customer website, always backed by a Publication.
_Avoid_: plugin, floater (in code), chatbot

**Visitor**:
An anonymous end user of a published widget, identified by a persistent `visitor_id` in the host site's localStorage (no login at day one; SSO is a later phase).
_Avoid_: user (ambiguous with Member), student, customer

**Conversation**:
A persisted chat thread between one Visitor (or Member, in Preview) and one Assistant, optionally anchored to a Knowledge Collection; listed in the History sidebar.
_Avoid_: chat, session, thread

**Shared Chat**:
A link a Member makes to one of their own Conversations with a Teammate or Ciele AI, for signed-in
colleagues of the same Organization to read. It is a row that points at the Conversation and says up
to when it was shared, never a copy: a later message stays private until the Member adds it, and a
deleted one is gone from the link. The reader gets the words, the tables and the Sources they may
open, never the trace, the actions or a composer. It ends when the Member stops it, deletes the chat
or leaves. Private Teammates' chats cannot be shared.
_Avoid_: public link, snapshot, export, group (that is a **Teammate Channel**, which people work in)

**Context Hint**:
A parameter the host page passes to the embedded widget (e.g. which Knowledge Collection to anchor), how the "Current course" chip gets pre-filled.
_Avoid_: page context, metadata

**Deep Search**:
A composer mode that gives the agent loop more iterations and multi-hop navigation of the OKF graph (index → linked Documents → Sources), knowledge-only, never the open web.
_Avoid_: web search, research mode

**Provider Connection**:
An Organization's configured way to reach an LLM. Current types are Platform plan (bundled models), API key (BYOK, encrypted), and Federated (tenant-billed keyless enterprise auth such as Google Vertex, Anthropic WIF, or Azure OpenAI). Legacy Subscription rows are retired and never power runtime traffic.
_Avoid_: integration, LLM config

**Flow**:
A rule attached to an Assistant that starts on a **Flow Trigger** and executes an ordered list of Flow Actions. A message-triggered Flow is matched to an incoming user message by Intent Classification; a proactively-triggered one starts on a client event, with no message to match.
_Avoid_: workflow, intent

**Flow Trigger**:
The event that starts a Flow: **User sends a message** (the reactive path), one of the three **proactive** events, **On page load**, **Time on page** (after a configured dwell), **Chat opens**, **On HTTP request** (another system calls the Flow), or an **Internal event** (**When an event happens**). Exactly one per Flow. A proactive Flow needs no Intent Classification and runs a single **Notification**; an inbound HTTP Flow needs none either and answers with a **Response**; an event Flow needs none and runs in the background.
_Avoid_: event (alone), hook

**Flow Action**:
One step a matched Flow executes: search knowledge, custom message, basic reply, suggest help desk, follow-up questions, notification, and the doing actions (API request, Connector Action, send email, improvement, **create task**), the two gates (**Human Review**, **HTTP Webhook**), **Branch**, **Wait** and **Response**. Create task adds a Task to an active, Organization-visible Project and runs only where nobody chats (On HTTP request and Internal event). Which actions a trigger may run is one rule (`actionAllowedForTrigger`), applied at save and again at dispatch.
_Avoid_: step, tool

**Flow Action Step**:
An individually configured occurrence of a Flow Action, with its own stable identity. Copying it preserves its configuration and creates another identity; legacy Flows share settings by action type until individual occurrences are materialized.

**Branch**:
A Flow Action that decides which **Path** runs. It asks its Paths in order when the Flow reaches it, and the first whose rules match is taken. Rules read template variables, values earlier actions extracted, and live business hours, and it then produces nothing the Visitor sees. In the **Visitor's choice** mode it asks a question with a button per Path instead, and the Visitor's next message decides.
_Avoid_: condition (that decides whether the whole Flow runs), split, switch

**Path**:
One named outcome of a Branch and the Flow Action Steps that belong to it; **Otherwise** is the one that runs when no other matches, and does not exist when the Visitor chooses. A step outside every Path runs whichever was taken. A Path holds no Branch of its own.
_Avoid_: lane (the drawing), arm, route

**Wait**:
A Flow Action that pauses the Flow for a set time, one minute to seven days, and then goes on at the first check after it. It never goes on early. It ends without a message when the Flow was stopped, when a Member holds the Conversation, or when the Visitor wrote again and its settings say so.
_Avoid_: delay, timer, sleep

**Flow Run**:
The record of one time a published Flow ran, whatever triggered it: its steps with state and duration, the first failure and why, and the Conversation it belongs to when there is one. It never holds what the Visitor wrote or what a step sent. A run paused on a gate is one row that the resumed turn finishes. Kept 30 days; the Preview and Teammate turns write none.
_Avoid_: execution, workflow run

**Flow Test**:
One run of the Flow on the Editor's screen, unsaved edits included, with a sample they typed. It goes through the real routing and the real steps, but a step with an effect is described unless its switch is on for that one test, and a gate never waits. It leaves no Conversation, no Flow Run and nothing in Insights, only an audit entry and the model usage.
_Avoid_: dry run, simulation, Preview (that is the chat)

**Flow Template**:
A shipped starting point for a new Flow; opening one stores nothing. It fills the Editor's unsaved draft and leaves blank what only the Organization knows. A copy of an existing Flow opens the same way and is not a template.
_Avoid_: preset, recipe

**Assistant Availability Check**:
An independent request to a published Assistant's configuration endpoint. Observed uptime is the proportion of checks that return a valid configuration. Slow responses remain available but degraded. Unmeasured intervals are unknown. This does not measure generative-answer availability.

**Basic Interaction**:
The built-in Flow, first in priority, that answers conversational courtesy, a greeting, a thanks, a farewell, an acknowledgement, rather than an information need. Its single Flow Action, **Basic reply**, produces one generated sentence or two with no retrieval, no tools and no citations; a configured message pins the wording and skips the model. Counted as an AI answer, never graded (nothing was cited, so there is nothing to grade against).
_Avoid_: small talk (in UI), chitchat, greeting flow

**Notification**:
The proactive Flow Action: an unprompted in-widget message from the Assistant, delivered when a proactive Flow Trigger fires. Verbatim like a custom message, bounded by a delivery rule (once per Conversation / once per Visitor / every time), and the only action a proactive Flow may run. Distinct from an **Alert**, which is an operational health notice for admins, that term's `_Avoid_: notification` guidance is about not calling Alerts notifications, and does not reserve the word.
_Avoid_: alert, push, banner

**Default behavior**:
The locked, always-last Flow that handles any message no other Flow matches.
_Avoid_: fallback flow (in UI)

**Intent Classification**:
The cheap LLM call that identifies matching enabled Flows and routes to the highest-priority one (top-to-bottom configured order; replaces keyword matching with the same `matchFlow` seam).
_Avoid_: routing model, matcher

**Decision**:
One `evaluate` call of the **decision model**: a state (text or JSON) plus a **question map** (typed questions, `choice` / `score` / `boolean`, each with criteria and a confidence threshold) returning one typed answer per question with probabilities, never prose. Answered by Jev (TypeSafe, calibrated confidence, platform key only) or, with no key, by the AI SDK adapter over the Organization's classifier model, `calibrated: false`, in which case thresholds degrade to "accept the choice". Metered as one `decide` row in the usage ledger under the provider `typesafe` (a `UsageProvider`, deliberately not a `Provider`). A decision chooses a path and never destroys information: below threshold, today's path runs. The **pre-flight** is the decision that runs once per Visitor message before Intent Classification (spec #948).
_Avoid_: evaluation (alone), classification (that is the LLM call), judgment

**Thinking Steps**:
The user-visible trace of what the runtime did for a reply (classify → search → generate), expandable in the chat UI.
_Avoid_: reasoning, chain of thought (in UI)

**Chat Attachment**:
A file shared for one Conversation, available to its follow-up questions until the participant
removes it. It never becomes a Knowledge Source. Starting or opening another Conversation
clears the current attachments, including files still being read.
_Avoid_: Source (permanent knowledge), upload (the operation).

**Conversation Turn**:
One user message and everything the runtime does to answer it: get-or-create the Conversation, persist the user message, route through the flow engine, persist the reply with its flow markers, apply deferred effects, stream Thinking Steps + reply. One module (`packages/agent/src/turn.ts`) owns it; Widget and Preview are thin adapters over it.
_Avoid_: exchange, round, request (alone)

**Extractor**:
One adapter in the Source text-extraction registry (`packages/agent/src/extract.ts`) that turns one
SourceKind's raw input (pasted text, a URL, uploaded file bytes) into plain text + a display name,
ready for OKF enrichment. Adding an ingestable kind = one Extractor + one registry entry (same
pattern as Flow Action handlers).
_Avoid_: parser (an implementation detail), converter

**Ingestion Job**:
A JSON-serializable unit of deferred knowledge-ingestion work (draft verbatim Documents → persist → embed,
or a website crawl) executed off the request path (`packages/agent/src/jobs.ts`); progress and failures are
tracked by the Source status lifecycle (`processing` → `ready`/`error`), which the Knowledge UI polls.
_Avoid_: background task, queue item (adapter detail)

**Rerank stage**:
The step between the index and the model in every knowledge search: the hybrid index returns 20
candidate passages and a reranking model picks the 6 the model reads (ADR-0025). It only reorders;
a failure leaves the index's order.
_Avoid_: re-ranking engine, second search

(Retired with ADR-0025: **Knowledge Graph**, **Knowledge Engine** and **Retrieval Trace**, the
Graph engine's terms. Every Assistant retrieves the same way.)

**Suggested Fix**:
A drafted, human-approved knowledge-improvement proposal attached to an Improvement (a draft FAQ
Document + rationale + Source refs), generated by Ciele from the flagged answer and the Member's
description. Accepting it writes a real Document; the loop never auto-edits a tenant's knowledge.
_Avoid_: suggestion, recommendation, auto-fix

**AI Teammate**:
An org-level AI colleague Members chat with inside the console: a persona (name, title, standing
role) rendered as a system-prompt layer over the same chat runtime the Assistant uses, plus a
Knowledge Scope, an owner, and a visibility. The Assistant is the public widget; the Teammate is its
internal sibling, it has no Publication or public widget, and never speaks to a Visitor.
_Avoid_: bot, coworker, internal assistant, agent (all ambiguous with Assistant)

**Execution Configuration**:
An admin-controlled choice of the native Ciele or registered AG-UI **Harness**, public internet
access, and **Teammate Computer** capabilities. It does not grant Ciele operations or credentials.
An external harness executes its own tools; AG-UI carries messages, tool receipts and state,
without transferring Ciele Action Grants.

**Teammate Computer**:
An isolated persistent browser profile and workspace belonging to one Organization and Teammate.
Browser, files and terminal are separate opt-in capabilities. Members allowed to use that Teammate
share its computer. It is not the Member's desktop or the web server's shell.

**Standing Role**:
A Teammate's job description in the Member's own words ("you draft release notes from our changelog
Sources"). Derived into the persona prompt layer at turn time, so an edit applies to the next turn:
a Teammate has no Publication and therefore no republish.
_Avoid_: system prompt (that is the platform layer), instructions, persona (that is the whole layer)

**Teammate Template**:
A starting point Ciele ships for a new Teammate: a name, a title, a Standing Role, Starters, and the
Action Grants and Routines it suggests. It fills the create form and nothing else. What the Member leaves in the
form is what is created, and the Teammate does not remember which template it came from.
_Avoid_: preset, role (that is a Member's), persona

**Starter**:
One short line under a Teammate's empty chat, at most four per Teammate. Selecting one fills the
message box and does not send it. An Organization Skill has one starter line of its own, shown after
the Teammate's.
_Avoid_: suggestion, prompt, quick reply (that is the Widget's button)

**Knowledge Scope**:
What a Teammate may search, chosen from the Library: whole **Knowledge Collections**, plus
individual **Sources** (a website, a file, an FAQ) named one at a time. The two are a union, and a
Source already inside a scoped Collection adds nothing. An empty scope is a deliberate
configuration, not an unfinished one: the turn registers no knowledge-search tool at all, which is
how a pure-persona Teammate (a copywriter, a rubber duck) never claims an organizational fact it
cannot cite.
_Avoid_: knowledge base, binding

**Action Grant**:
One row saying an AI Teammate may act in one domain (improvements, knowledge, inbox, flows). The row *is*
the grant: there is no enabled flag, absence is refusal, and revoking deletes. Written by admins
only, one rung above the Editor who may edit the Teammate's persona.
_Avoid_: permission, scope (that is the Knowledge Scope), capability (that is the ceiling), role

**Action Ceiling**:
The furthest inside *any* granted domain a Teammate may go, set per Teammate and defaulting to
`edit`. It caps; it never grants, an ungranted domain stays shut at every ceiling, and the ladder
stops at `edit`; publish and Organization administration are never available to a Teammate.
Not a **Capability**: it caps the *tier* of the Capability an Operation declares. It was the
"Capability Ceiling" until map #1164 gave the word Capability one meaning.
_Avoid_: max role, permission level, tier

**Approval Bypass**:
The per-Teammate flag letting a Teammate accept its own **Suggested Fix**, the one amendment to
ADR-0017's human-accept invariant. False by default, never implied by a grant, and inert without the
knowledge Action Grant, because accepting writes a Document.
_Avoid_: auto-approve, trusted mode, autonomy

**Memory (knowledge)**:
One standalone sentence a **Document** said, kept beside that Document with the verbatim `quote` it
rests on and OKF `generated` provenance. Keyed to the page, `(Source, document path)`, not to the
Document's row, so it survives the re-crawl that replaces the row it was read from. A Member
**forgets** one, which is a state (`forgottenAt`) and not a delete: the text and its evidence stay,
and a restore clears it. Live means `forgottenAt is null`, one rule written once
(`isKnowledgeMemoryLive`). ADR-0024.
_Avoid_: fact, insight, note, summary (a **Summary** is the whole Document in short, a Memory is one
sentence), erase (that word is the destructive act on a subject Memory, ADR-0023)

**Memory Document**:
One of three markdown documents injected whole into an AI Teammate's prompt, size-capped: the
**User layer** (one per Member, shared across every Teammate they talk to), the **Agent layer**
(one per Teammate, its distilled learnings) and the **Project layer** (one per Project). Every
write keeps a history entry with who, when, what and the body it replaced, so any write can be
reverted. Deliberately not the embedding-recall Memory the widget keeps for Visitors.
_Avoid_: memory (unqualified), context, notes, profile

**Project**:
The org-owned container of a piece of work: its **Tasks**, files, **Milestones** and **Saved
Views**, plus one Memory Document that gives the decisions made about the work a home outliving the
conversation they were made in. It carries a key (`WEB`) that prefixes its Tasks' keys, a status
(Planning / In progress / At risk / On hold / Completed, a report that changes nothing else), a
**Lead**, start and target dates, a colour, an icon, and an access setting: visible to the whole
Organization, or **private** to its listed Members (and to Owners and Admins). Archiving hides it and
everything in it and stops its decisions reaching any prompt; deleting it deletes its work. A
Teammate, a Teammate Channel and an Improvement may point at one.
_Avoid_: workspace, initiative, folder, board (that is one of its views), space

**Task**:
A unit of work inside exactly one Project, done by people: a title, a markdown description, one of
five statuses (Backlog / To do / In progress / In review / Done), a priority (Urgent / High / Medium
/ Low / No priority), at most one **Assignee**, start and due dates, an estimate in minutes,
**Labels**, an optional recurrence, and a place in its Project's manual order. Its key is the
Project's key and a number (`WEB-12`); moving it to another Project gives it a new number there. A
Task may name the one **Improvement** it resolves, and the one Assistant **Conversation** it came
from: set at creation, shown only to people who can open that Conversation, and emptied when it is
deleted while the Task keeps its words. Archived Tasks leave every view and can be
restored; deleted ones are gone.
_Avoid_: ticket, issue (that is an **Improvement**), todo, card (that is how the Board draws it),
work item. Not a **Routine** (a Teammate's standing instruction), a **Review Request** (an approval a
Flow waits on) or a **Job** (a unit of the durable runtime ledger)

**Subtask**:
A Task whose parent is another Task in the same Project, one level deep: it has its own status,
assignee and due date, and travels with its parent when the parent moves or is archived. "Convert to
task" removes the parent.
_Avoid_: checklist item, child issue

**Dependency**:
"Blocked by": a Task names another Task in the same Project it cannot finish before. No cycles; a
Task moved to another Project loses its dependencies.
_Avoid_: link, relation, prerequisite

**Assignee**:
The one Member (at least an Editor) a Task is given to, or nobody. The record allows an **AI
Teammate** instead, which the console does not yet offer. A Conversation has one too: a Member who may
triage it. That says whose work it is, never who answers the Visitor (a **Takeover** does).
_Avoid_: owner (a Teammate's owner is someone else), responsible

**Lead**:
The Member who answers for a Project as a whole. Informational; it grants nothing.
_Avoid_: owner, manager, admin

**Meeting**:
A record inside one Project of a conversation between people: a title, a day, the Members who were there
and the names of others, a summary, up to twenty decisions, and at most one **transcript**. Whoever reads
the Project reads it. The Tasks created from it name it and outlive it, and so do the decisions copied to
the Project's Memory Document. Its transcript alone is deleted by retention.
_Avoid_: call, recording (Ciele keeps none), event, note, Conversation (that is with a Visitor or a Teammate)

**Label**:
An Organization-wide name and colour attached to Tasks and Conversations to group and filter them,
managed by Editors.
Distinct from an Improvement's free-text **tags**.
_Avoid_: tag (the Improvement's), category

**Milestone**:
A named date on a Project, drawn on its Timeline.
_Avoid_: deadline, goal, release

**Saved View**:
A named filter, sort and layout (list, board or table) saved on a Project, shown as an extra tab to
everyone who can see the Project.
_Avoid_: filter, preset, perspective

**Favorite**:
A Member's star on a Project or a Task; personal, never shown to anyone else. Starred Projects list
in the sidebar.
_Avoid_: pin (a Conversation's), bookmark

**Comment**:
A Member's (or Teammate's) markdown note on a Task, with `@` mentions and reactions; its author may
edit or delete it.
_Avoid_: message (a Conversation's or a channel's), reply, note

**Work Activity**:
The append-only record of what happened to a Project and its Tasks: who (a Member, or a Teammate
acting for one), what changed, when. Feeds the Activity tabs and Member Notifications.
_Avoid_: audit log, history, feed, events

**Member Notification**:
A notice addressed to one Member: something was given to them, someone mentioned them, or something
they answer for needs a look. It points at exactly one Task, Conversation, Improvement, Alert, stopped
action or export, and answers to one **notification event**, which the Member switches on or off in
the app and by email. Persisted with a read state, triaged on the Notifications
page, and arriving in the console's notification stack. Distinct from a **Notification** (the
Visitor-facing Flow Action) and an **Alert** (an org-wide health notice, which can raise one for each Member who may resolve it).
_Avoid_: notification (unqualified), inbox (that is Visitor Conversations), alert, activity

**Routine**:
A standing instruction plus a preset cadence (daily / weekly / monthly, at a chosen UTC hour) that
an AI Teammate carries out unattended. Max 5 per Teammate. A run is due when its last run predates
the current *slot*, so a drifting cron tick produces one run per period and never a backlog. Every
run persists a Conversation in its author's thread, marked as unattended; a failure raises an Alert
that clears on the next success.
_Avoid_: schedule, cron, job, automation, task

**Routine Template**:
A ready instruction and schedule Ciele ships for a Routine, with the Action Grants it needs. It fills
the form and is not linked to the Routine afterwards. Each one names a single report or operation,
which decides what the run reads, so the model only writes the text.
_Avoid_: preset, built-in routine

**Referral**:
An AI Teammate handing a request to a colleague better placed to answer it, as a card in the
transcript naming the target, the reason and a context summary. **Human-mediated**: the target never
speaks in the origin conversation and nothing runs until the Member clicks. Only org-visible
Teammates are ever named, and the target answers on its own grants and Knowledge Scope, inheriting
nothing from the origin.
_Avoid_: handover, transfer, escalation (that is the Assistant's Help Desk), delegation, routing

**Teammate Channel**:
A named thread holding several **Members** and several **AI Teammates**, owning its own messages. A
Teammate speaks only when a message names it with `@`, and it can name others in the channel, which
is how one question fans out to the specialists who should answer it. Invite-based: a channel a
Member is not in does not exist for them, and Owner/Admin oversight is a separate read in the Inbox.
It is not a **Conversation**: a Conversation has exactly one subject and one Assistant or Teammate.
_Avoid_: room, group chat, thread (unqualified), conversation, Support Channel (that is a Help Desk's)

**Chain**:
Everything one human message sets off in a **Teammate Channel**: the Teammates it named, the ones
they named, and so on. Capped at 10 Teammate turns and 2 per Teammate, counted from the transcript
so a retry cannot restart the budget; hitting a cap leaves a visible marker in the thread. Every turn
in a chain records the Member whose message started it as the invoker.
_Avoid_: fan-out (that is the behaviour, not the unit), cascade, run, session, loop

## Relationships

- An **Organization** owns many **Assistants**; every Assistant belongs to exactly one Organization
- An **Organization** has many **Members**, each with exactly one **Role** (Owner | Admin | Editor | Viewer); at least one Owner exists
- An **Assistant** owns many **Flows**; exactly one of them is the **Default behavior**
- A **Flow** starts on exactly one **Flow Trigger** and executes one or more **Flow Actions** in order
- An **Assistant** owns many **Knowledge Collections**; a Collection contains **Sources** and the **Documents** derived from them; chat can be anchored to one Collection
- An **Organization** has many **Provider Connections**; each **Assistant** selects the provider+model it runs on
- **Subscription** Provider Connection rows are retired. After an Organization owner opts in, a Member may use a personal Claude/ChatGPT subscription only for that Member's Preview through the local connector; published Widget traffic uses Platform, API-key, or Federated Provider Connections.
- A **Visitor** has many **Conversations** with one Assistant; a Conversation may be anchored to one **Knowledge Collection** (via **Context Hint** or the composer chip)
- Publish creates a **Publication**; a **Widget** serves the latest Publication, admin edits are visible only in Preview until the next Publish
- An **Organization** owns many **AI Teammates**; a Teammate belongs to exactly one Organization, has one owner **Member**, and answers only Members, never Visitors
- A **Teammate**'s **Knowledge Scope** names zero or more **Knowledge Collections** and zero or more **Sources**; the two are searched as a union, and zero of both means the turn has no knowledge-search tool
- A **Conversation** belongs to exactly one of an **Assistant** or a **Teammate**, never both, never neither
- A **Teammate** holds zero or more **Action Grants**, at most one per domain, under one **Action Ceiling**; with no grant it can only talk
- An **Organization** owns many **Projects**; a **Teammate** attaches to 0..1 of them
- A **Project** owns many **Tasks**, **Milestones** and **Saved Views**; every Task belongs to exactly one Project; a private Project lists the **Members** who may see it
- A **Task** has 0..1 parent Task (one level), 0..N **Dependencies** inside its Project, 0..N **Labels**, 0..1 **Assignee** (a Member, or a Teammate, never both) and 0..N **Comments**
- A **Task** resolves 0..1 **Improvement**; an Improvement may be resolved by many Tasks
- A **Task** names 0..1 Assistant **Conversation** it came from; a Conversation may be named by many Tasks
- A **Member** has many **Favorites** and **Member Notifications**, each visible only to that Member
- A **Teammate** owns 0..5 **Routines**; a Routine run acts only on that Teammate's **Action Grants**, with no invoking **Member**
- A **Teammate** may **refer** a Member to any org-visible Teammate; the continuation is a second **Conversation** carrying a summary, and each of the two points at the other
- Each **Member**, each **Teammate** and each **Project** owns at most one **Memory Document**; a document belongs to exactly one of the three, never two
- An **Organization** owns many **Teammate Channels**; a channel holds one or more **Members** and zero or more **Teammates**, binds 0..1 **Project**, and owns its own messages, never **Conversations**
- A channel message names zero or more participants; only a named **Teammate** takes a turn, and only one already in the channel
- Day-one Widget channels: Website floater (script snippet) and iFrame; campus channels (Teams, SharePoint, WordPress, …) come later

## Runtime invariants

- Flows are an **authoritative router**: Intent Classification picks the Flow, then its Flow Actions execute in order, the LLM never overrides them. A proactive **Flow Trigger** consults no model at all: the fired event selects the Flows.
- `custom_message` and **Notification** output is **verbatim**, never paraphrased by a model.
- Generative behavior (agent loop with knowledge/deep-search tools, Thinking Steps) lives **inside** `search_knowledge` and the Default behavior, not above the router.
- In a **Teammate Channel**, activation is **mention-only**: an unnamed Teammate never speaks, there is no default responder, and a name outside the channel resolves to nobody. Each turn acts on that Teammate's own **Action Grants** and **Knowledge Scope**; a channel escalates no capability.

## Example dialogue

> **Dev:** "If the professor's **Flow** has a `custom_message`, can the model reword it to fit the conversation?"
> **Domain expert:** "Never, the router picks the Flow via **Intent Classification**, and `custom_message` goes out verbatim. Only `search_knowledge` and the **Default behavior** generate text, and there the **Thinking Steps** show what the agent did."

## Scope (current phase)

**In:** Organizations + 4-role RBAC (Supabase Auth) · multi-provider agent runtime (authoritative Flow router + agent loop in `search_knowledge`/Default behavior, TypeScript, native tool-use) · Knowledge Collections as OKF bundles with pgvector RAG and Source citations · Conversations/History for anonymous Visitors with Context Hints · snapshot-based Publish with Website floater + iFrame · per-message 👍/👎 feedback · minimal Style (brand colors, logo, floater position) · Deep Search (knowledge-only).

**Out (explicitly, for later phases):** AI Tutor · AI Feedback section · full Help Desks configuration (`suggest_help_desk` keeps a single configurable link) · widget Authentication/SSO · campus channels (Teams, SharePoint, MyDay, CampusGroups, Kaltura, Google, WordPress) · billing/plans · consumer subscription reuse in published Widgets (see ADR-0007).

**Out within proactive Flow Triggers** (the rest of them ship): multiple triggers per Flow ("Add trigger") · conditions on a proactive Flow · Notification auto-delete · a separate notification inbox (a nudge lands in the Conversation; the launcher only badges itself) · delivery anywhere but in-widget.

## Flagged ambiguities

- "agente" (spoken wording) vs **Assistant**, resolved: **Assistant** is canonical in code, DB, APIs and docs; "agente" may appear only as an Italian UI label.
- "aziende univoche" resolved to **Organization**: one shared SaaS platform, tenant isolation via RLS, not one deployment per company.
- "Team" resolved to nothing: there is no group-of-Members entity (#1052). People on a piece of work are a private **Project**'s Members; an AI colleague is a **Teammate**. Do not name a feature "team".

## Additional language (full product surface)

These terms extend the vocabulary beyond the current-phase core, to cover the complete product
surface (see [`CLAUDE.md`](CLAUDE.md) for the exhaustive feature map and [`agents.md`](agents.md)
for runtime behavior).

**Help Desk**:
An Organization-level escalation destination with a description the AI uses to decide when to
recommend it; owns Support Channels and links to the Assistants that may offer it.
_Avoid_: department, queue.

**Business hours**:
An Organization-owned, named weekly schedule in an IANA timezone. It has several opening windows
per weekday, including overnight windows, and associated Holidays. One schedule is the
Organization's default. Support Channels and Flow Schedule conditions reference its live definition.

**Holiday**:
A named local calendar date or inclusive date range that closes a Business hours schedule for
whole days. A yearly Holiday repeats its month/day range, including ranges across New Year.

**Support Channel**:
One escalation method on a Help Desk, type is Email, Phone number, Live chat, Create a ticket,
External link, Salesforce Chat Handover, API endpoint, or Live operator, each with its own Form,
Conversation Data selection, and Availability. **Live operator** keeps the Visitor in the Widget:
choosing it puts the Conversation in a **waiting** state (no turns run) until a Member takes it over
from the Inbox Waiting view, or until its wait timeout (default 5 minutes, derived from when the
wait started) hands it back to the AI.
_Avoid_: contact, route.

**Ticketing Target**:
The Organization-owned Application Connection (Salesforce or ServiceNow) a Help Desk's "Create a
ticket" Support Channel files through, plus, for ServiceNow, the table and the requester-email
column. It names a Connection and holds no credential. A filed record (a Salesforce Case, a
ServiceNow record) is stored on the Conversation as its **escalation ticket**.
_Avoid_: ticketing integration (the retired password-grant ServiceNow registration it replaces).

**Escalation**:
The act of handing a Conversation off from the AI to a Help Desk / human, optionally collecting a
form and attaching conversation data; may open a ticket in a connected system.
_Avoid_: handoff (reserved for assistant-to-assistant **Handover**), transfer.

**Takeover**:
A Member answering a live Conversation directly from the Inbox. While the Member holds it, a
Visitor message is saved and starts no Conversation Turn (no Flow routing, no model call, no
proactive trigger); the Member's replies are **operator messages**, shown with their name and never
counted as AI answers (Insights, Answer Verdict, Trust Tier and feedback read AI answers only).
**Release** hands the Conversation back to the AI. Only one Member holds a Conversation at a time.
Neither an Escalation (nothing leaves Ciele) nor a Handover (no second Assistant).
_Avoid_: handoff, transfer, live chat (that is a Support Channel type that links out).

**Response Target**:
How fast a Help Desk's team should answer a Visitor who asked for a person in the chat: a **first
reply** within a time, and the Conversation closed (**solve**) within a time, counted all the time or
by one Business hours schedule. When the wait starts, each target becomes a clock with a fixed due
time on the Conversation. Whether it is late is read from the clock, never stored. Only the Live
operator Support Channel starts one.
_Avoid_: service level, deadline, timer

**Conversation Status**:
Where a Conversation stands as work for a person: `open` (a person has something to do), `closed`
(done), or none (the Assistant handles it). An Escalation, a wait and a Takeover open it, and a new
Visitor message opens a closed one again. Sorting a Conversation by status, priority, **Labels** and
**Assignee** is triage; nothing of it reaches the Visitor.
_Avoid_: resolved, pending, ticket state. Not the state of a **Takeover** (held, waiting)

**Suggested Task**:
A Task the AI proposes from a Conversation, an Improvement, a Project's description or pasted text, for
the Member who asked to review. It is never stored: the Member creates it as an ordinary **Task**, or it is gone.
_Avoid_: draft task, proposal (a **Suggested Fix** is stored, this is not)

**Conversation Summary**:
What the Visitor wants, what was answered and what is still open, written by the AI when a Member
asks for it in the Inbox. One per Conversation, shared by its readers, out of date once a newer
message arrives, and deleted when retention deletes any of its messages. Not the **Chat summary** an
Escalation carries to a Help Desk, and not a Document's **Summary**.
_Avoid_: recap, digest, notes

**Internal Note**:
What a Member writes to colleagues about one Conversation, in the Inbox's Details column. Read by
Members who may view that Conversation, changed by its author only, and frozen under legal hold. It
is never a message: no Visitor, model, export, escalation or API reads one, and it moves neither the
Conversation's last activity nor its message count. A mention in one raises a **Member Notification**
that never carries its words.
_Avoid_: comment (a Task's), message, private reply

**Contact**:
A person behind Visitor Conversations: somebody who signed in through SSO, or who typed an email in a
Help Desk form. The database makes one and links its Conversations, a signed-in person by their
subject, a typed email for that one Conversation alone. It is not an identity: a typed email is
unverified, nothing is granted from it, and no Visitor, model or API reads a Contact. It carries a
name, fields and notes the team writes, and erasing it deletes its Conversations and memories too.
_Avoid_: customer, lead, user, profile. Not a **Member**, and not a **Support Channel**'s contact details

**Email Address**:
The one address, on the deployment's own mail domain, whose mail becomes Conversations of one Assistant.
Ciele names it, a Member who may publish turns it on. Off, it takes no new email, and replies in
existing threads still arrive.
_Avoid_: mailbox, support address (that is the customer's own, which forwards to this one).

**Correspondent**:
The one address the replies of an email Conversation go to: the Reply-To of the first email, else its sender.
Only their mail continues the thread. It proves nothing about who they are, so it is never a Visitor's
`userEmail`, and it makes no **Contact**.
_Avoid_: sender (a website form sends for somebody else), contact, customer.

**Operator Draft**:
A reply the AI proposes to the Member who holds a Conversation, at their request, written from the
transcript and the Assistant's knowledge. Its Sources are shown to the Member only. It is never a
message until that Member sends it, and then it is an ordinary operator message.
_Avoid_: suggested reply, AI answer (nothing the Visitor reads came from the AI unreviewed).

**Improvement**:
A problem record about answer quality (status/priority/tags/assignee, `IMP-n`) carrying its
evidence, the flagged AI message(s), and at most one Suggested Fix. Created by people ("Improve
Answer", a manual item) and by nine producers, each of which attaches a recurrence to the existing
*open* item (open: neither Done nor Archived) instead of filing a duplicate. Work that a Suggested
Fix cannot close goes on a **Task** that names it; when every such Task is Done the Improvement
moves to In Review, and a person closes it (ADR-0027). The console names the stages **Triage → Fix →
Validate → Resolved**, with **Archived** outside active work; the stored and API statuses stay
`to_do`, `in_progress`, `in_review`, `done` and `archived`. Resolution is a Member decision, not
proof that a widget passed a test: that proof is an **Improvement Validation**. A Project groups
the work; it never stands in for the linked Conversation as evidence or decides which Assistant a
correction affects.
_Avoid_: ticket (reserved for external ticketing), issue, task (the work that resolves it).

**Improvement Validation**:
Append-only evidence that an Improvement's correction holds: a Member's own check of the customer
widget (pass or fail), or a synthetic replay of up to three questions against the Assistant's
latest Publication and live knowledge. Each record carries a fingerprint of that Publication and
knowledge, so it reads as stale once either changes. It never moves the Improvement's status; a
Task being Done and a passing validation are separate facts, and a person still closes the item.
_Avoid_: verification (a status), test result (a replay checks only the stated text and citations).

**Alert**:
A system-raised operational health notice (e.g. an integration whose credentials stopped working)
that persists until an admin resolves it or it auto-clears.
_Avoid_: notification, warning.

**Trash**:
Where a deleted Assistant, Flow, Help Desk, Source, Teammate or Project file stays for 30 days, out of
reach of every other surface, until a Member restores it or it is deleted for good. A restored thing keeps its id. What
retention deletes never goes there.
_Avoid_: archive (an archived thing is still there), recycle bin, soft delete.

**Transcript Retention**:
An Organization's window, in days, after which the nightly sweep deletes a Conversation whose last
activity is older than the window, transcript and all. Null means keep forever. Distinct from the
older trace retention, which strips only the Thinking trace and keeps the transcript.
_Avoid_: purge policy, TTL.

**Legal Hold**:
A per-Conversation flag that exempts it from Transcript Retention while a preservation obligation
applies. Placed and released by a Member who can manage members; the sweep skips held rows by
construction.
_Avoid_: pin (that is the Inbox's ordering flag), lock.

**Object Access Event**:
One row on the append-only ledger recording an attempt to read a private object (a knowledge
original or an analytics export): who asked, from where, and what happened. `served` and `aborted`
mean bytes moved (all of them, or some before the caller cancelled); `refused` is an authorization
or policy no; `failed` is our side breaking. Written by the service role, readable by admins.
_Avoid_: download log, audit log (generic).

**Retention Sweep Event**:
One row on the append-only audit recording a retention tick for one Organization: which policy ran
(transcripts or traces), its window and cutoff, and how many rows it removed, or the error. Carries
no personal data, which is what lets it outlive the transcripts it describes.
_Avoid_: sweep log.

**Triage Evidence**:
The verdict persisted on a file Source when its bytes were checked before parsing: the scanner name,
the rule-set version, the sha256 of the exact bytes the parser read, and when. Only `clean` is ever
stored, because a refused file never becomes a Source.
_Avoid_: scan result, virus check.

**Course / LMS Connection**:
A live integration with a Learning Management System (e.g. Moodle, Canvas) that syncs Courses as
Knowledge and enables LTI publishing; each Course carries an indexing Status.
_Avoid_: class, integration (generic).

**Study Mode / Study Exercise**:
An opt-in Tools & Skills capability that creates up to five knowledge-grounded questions.
When enabled, it supplies a settings-owned Flow. Composer commands route directly to that
Flow; ordinary-language study requests can select it through Intent Classification.
The Flow has no separate enable switch. Its settings link opens Tools & Skills.
A Study Exercise uses a fixed Generative UI catalogue: multiple choice, true/false,
drag-the-words (one missing word per question), or flashcards with a typed answer.
The runtime keeps the answer key server-side and persists each checked answer in the
Conversation. Inbox shows completed and incomplete attempts. This capability is in scope;
an external H5P player and the broader AI Tutor module remain out of scope.
_Avoid_: game, activity (generic).

**Quick-reply Button (starter button)**:
A configurable launcher button on the welcome screen with a typed action (Send Text, Role-Play,
Escalation, …); reorderable, capped per assistant.
_Avoid_: chip, shortcut (Insights uses "shortcut button clicks" for these).

**Dynamic Field**:
A per-user data value (from SSO profile or imported User data) interpolated into messages for
personalization.
_Avoid_: variable, merge tag.

**Analytics API**:
A public, org-scoped HTTP API (base path `/analytics`) for pulling Insights data programmatically,
authenticated by **API keys** minted in Organization → API Keys.
_Avoid_: export, webhook (that is the **HTTP Webhook** Flow Action; this API pushes nothing).

**API Integration**:
An Assistant's one configured external HTTP API: a base URL, one sealed credential, and an
**Endpoint Catalogue**. The only way an Organization's own API is reachable from a Conversation
Turn: the model discovers it, reads endpoint contracts, and queries relative paths that the
runtime prepends to the base URL. Its own table, never part of `assistants.tools`, so the
credential can never travel into a Publication snapshot.
_Avoid_: custom tool (the retired per-endpoint shape), connector (the knowledge adapter, and the
Connector Action that runs a catalogued operation over an Application Connection).

**Endpoint Catalogue**:
The admin-described list of endpoints inside an API Integration, each with its purpose, path
(with `{placeholder}` path parameters), required/optional parameters and response keys. The
catalogue is the egress allow-list: a model-substituted path is validated against it **before**
any outbound request, and a path it does not describe never reaches the network. A queried
endpoint is a citable Source.
_Avoid_: schema (too generic), OpenAPI spec (it is hand-described, not imported).

**Windowed Read**:
Reading a large payload deliberately in character ranges instead of receiving a truncation: the
model asks for `(from, to)` against a stored handle (an API response) or a Source id, and every
window returns the total length plus the next offset so a long document is walked, never
silently cut.
_Avoid_: pagination (that's rows), chunking (that's the embedding layer).

**Reply Component**:
A typed component an Assistant may render inside a reply, chosen by the model from a **closed**
catalogue the chat clients ship and filled from the tool call's own arguments (validated, squared
and capped before it exists). The model never supplies markup: a reply renders in an iframe on
somebody else's page. Two rules bound the catalogue. Nothing grades a Reply Component, the answer
verifier reads text, so an entry must *arrange* what the turn retrieved and never compute a new
claim. And an entry must earn its place against markdown, which already renders tables in answer
text, so it has to carry something text cannot: today, rows the Visitor can tap to ask a follow-up.
Streamed as it is written, then persisted with the answer, so the Inbox transcript shows what the
Visitor saw.
_Avoid_: generative UI (the technique, not the thing), widget (that's the whole chat surface),
card, block

**Turn Trace**:
The persisted, structured form of a Conversation Turn's Thinking Steps, reasoning thoughts and
tool calls folded from runtime events by one shared function, stored on the assistant message
(capped, redacted, truncation flagged rather than silent). Reasoning text is Role-gated;
tool rows are visible to any Role that can read the Inbox. Always stored structured, the flat
bracketed export string is a serialization produced at export time, never the storage format.
_Avoid_: chain of thought (in UI), log, AgenticTrace (the export serialization only).

**Turn Timings** (`TurnTimings`):
The wall-time measurements on a Conversation Turn's runtime event: wait unions, individual model
and tool durations, time to first output, and process CPU. A **Turn Trigger** (`TurnTrigger`)
distinguishes a live interaction from API, Channel and unattended work. **Ingest Timings**
(`IngestTimings`) measure parsing, chunking, embeddings and persistence for one ingestion attempt.
Process CPU is an upper bound; unrelated work can share the same process.

**AI Usage Ledger**:
One row per model call the runtime makes (stage `classify` / `generate` / `embed` / `verify` /
`goal_eval` / `compost`), attributed to Organization, Assistant, Conversation, message and the
**resolved** provider/model; written post-commit, never blocking a turn. Feeds the org's daily
token **Budget** (notify raises an Alert; block pauses AI answers with the escalation offer, and
queued work that calls a model waits for the next UTC day).
_Avoid_: billing, metering (generic).

**Credit**:
One euro cent of **estimated** platform cost, the unit the managed edition's plan allowances are
denominated in, derived from the **AI Usage Ledger** and from crawled pages through one rate table.
Denominating an allowance in cost rather than in tokens or pages is what keeps a plan's margin
independent of which model an Organization runs. Never a billed amount: no provider gives Ciele a
per-call cost feed, so every credit figure is a projection.
_Avoid_: token, quota, point.

**Metered Resource**:
One of the three kinds of work the platform funds and therefore caps separately, **AI** (routing,
answers, verification, scheduled AI work), **Embeddings** (knowledge indexing and query vectors),
and **Scraping** (pages fetched by a crawler). Disjoint: every metered unit belongs to exactly one,
so an exhausted crawl budget never stops answering. Each carries a monthly allowance from the plan
and a weekly ceiling that guards against spending the month in days.
_Avoid_: category, bucket, dimension.

**Standing Goal**:
An admin-authored golden question on an Assistant with deterministic expectations (not the
fallback, cites a Source, expected Source URL, must-contain fragments), re-verified on a schedule
against the latest Publication; a failing Goal raises an auto-resolving Alert. Flaky Goals are
**quarantined**, never deleted.
_Avoid_: test, check (generic).

**Guardrail**:
One entry in an Assistant's ordered list of checks around every Visitor turn. An **input**
Guardrail (length limit, moderation, regular expression, topic restriction) reads the Visitor's
message before any Flow routes it, and the first that blocks ends the turn on its own reply; a
`log` Guardrail only records the hit in the turn trace. A **stream** Guardrail hides the text a
model writes between two markers, on the wire and in the saved message alike. A **masking**
Guardrail (PII masking, at most one per Assistant) rewrites what the model sees: personal data in
everything the turn sends to a model provider becomes a typed placeholder (`[EMAIL_1]`), and the
placeholders in what comes back are restored, so the Visitor, the tools and the transcript keep the
real values; it neither blocks nor logs. Travels in the Publication snapshot. Never applied to
Teammate turns or to verbatim Message text.
_Avoid_: filter, policy, moderation (one type of Guardrail, not the concept).

**Answer Verdict**:
The independent verifier's one-line judgment (pass/fail + reason) on a generative answer, graded
fresh-context from (question, answer, cited Document content) by a cheap-tier model; one Verdict per
message. FAILs create/increment Improvements; Verdicts feed the Trust Tier.
_Avoid_: rating (reserved for Visitor 👍/👎 feedback), score.

**Trust Tier**:
The earned autonomy level of an (Assistant, Flow) pair, `auto` / `queue` / `watch`, a rolling
pass rate over recent Verdicts and explicit feedback, materialized nightly. `watch` answers always
offer Escalation; a demotion into `watch` raises an auto-resolving Alert.
_Avoid_: grade, rank.

**Compost**:
The weekly pass that digests an Assistant's failure exhaust (failed Verdicts, 👎, escalations,
refusals, Goal violations, demotions) into at most three **proposed** Improvements (tagged; human
accepts or archives, never auto-applied). A clean week is recorded, not silent.
_Avoid_: auto-fix, retro.

**Developer Panel**:
The docked panel in the admin console that shows the current page's programmatic surface (its
/api/v1 operations as CLI, cURL and MCP snippets carrying the page's own ids), titled after the
domain it presents ("Flows API"). Present only where the page has an /api/v1 domain behind it; the
Role each snippet names is the Role an **API key** must carry, never the Role of the Member reading it.
_Avoid_: API drawer, code sidebar, developer mode.

**Dashboard**:
The console page of cards one Member arranged for themselves: which cards, their order and their size. It
only repeats what other pages own, follows the person across Organizations, and lists a card only when
their Role opens the page behind it.
_Avoid_: home page, and "dashboard" for an Insights page (Costs, Observability) or for the Assistants list.

**Start page**:
The page the console opens on, Assistants or the Dashboard, chosen by each person per browser. Home and the
console address lead to it.
_Avoid_: home page, landing page.

## Functional surface index

Nine assistant SETUP sections: **General, Knowledge (Websites/Courses/Applications/Files/EdTech
Support Guides/FAQs), AI Tutor, AI Feedback, Flows, Help Desks, Style, Authentication, Publish**,
plus five org areas, **Assistants, Help Desks, Inbox, Improvements, Insights**, and **Alerts**.
Full per-screen detail and the ✅/🟡/⬜ build-status map live in [`CLAUDE.md`](CLAUDE.md); the
Flow router, condition types, action catalog, and knowledge loop live in [`agents.md`](agents.md).

## Scope note (revised)

The In/Out scope above reflects the **current build phase**, not the full target. The full target
surface is broader, AI Tutor (Study Mode/H5P), AI Feedback (grading), full Help Desks with typed Support
Channels + ticketing, Authentication (SSO/OIDC + User data), LMS/Course integration, Improvements
tracker, Alerts, richer Publish channels (LTI, campus portals, pop-up), and the full Flow action
catalog (Button/Iframe/API request/Send email/Handover/Study Mode/H5P). Treat the "Out (for later
phases)" list as *sequenced*, not *excluded*; `CLAUDE.md` §11 ranks the highest-leverage gaps.

### Message Reaction

A **Message Reaction** is an emoji attached by a Member or Visitor to an AI reply.
Several actors can add the same emoji. Each actor has at most one emoji per reply; choosing another replaces it.
Its actor identity and display name come from the verified session, or the widget
subject. Social reactions are separate from answer-quality feedback and never
change grading or resolution metrics. In a group, only current participants can
read or change reactions; a participant can remove only their own reaction. Inbox readers can see the emoji and its author without assigning it a sentiment or quality score.

## MCP Server Connection

An **MCP Server Connection** registers an external Streamable HTTP MCP server for one Organization. It holds a public URL and discovered tool definitions; its optional bearer token lives in a separate sealed credential store. Each tool policy (Run freely, Ask first or Off) belongs to a reviewed definition hash. A changed definition is suspended until an Admin reviews it again. Teammates select registered servers. An Assistant Publication selects only Run freely tool names and hashes, never credentials. Remote results are untrusted tool output and are not knowledge Sources.

**Assistant Bundle**:
A versioned, portable configuration of one Assistant, including its Flows and Skills. It excludes credentials and Visitor data. Import creates a new Assistant and reports destination references that need setup.

**Export Schedule**:
An Organization's recurring Insights report definition. Its **Export Schedule Cadence** selects a weekly weekday or monthly calendar day at a UTC hour. Each due slot creates one export and notifies current Member recipients after the file is ready.

**Presence**:
Which Members have the same Conversation open at this moment, and who of them is writing a reply or an
Internal Note. It informs and never locks: a takeover stays the one lock. It is kept for 90 seconds, has
no history, and reaches no Visitor, model, export, API key or audit record. A Member who hides does not
see others either.
_Avoid_: online status, last seen, Available (see **Operator Presence Lease**)

**Operator Presence Lease**:
The short interval during which an operator's Available status remains effective. An active console renews it. Closing the console or losing the session stops renewal. A heartbeat cannot revive an explicit Away status.
