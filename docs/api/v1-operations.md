# /api/v1 operation catalogue

The v1-perimeter operation catalogue (#620, spec #617). One row per operation in
`@ciele/ops`; this file is the source of truth the API routes, the CLI commands
and the MCP tools all mirror. A domain slice extends this table in the same PR
that ships its operations.

**Connection architecture & diagrams**: [`connections.md`](connections.md).
**Hooking up an AI client** (Claude Code, Cursor, Copilot, Codex, …):
[`connect-ai-clients.md`](connect-ai-clients.md).

**The machine-readable contract (#626)** is `GET /api/v1/openapi.json`, built
from the endpoint registry in `apps/web/src/lib/api-v1/openapi.ts`, request
bodies render from the same zod schemas the operations validate with, and a
drift test fails CI when the registry and the route files diverge.
`@ciele/client` (packages/client) is the typed TypeScript client the CLI and
MCP server share; it mirrors the registry method-for-method.

Columns:
- **Capability**: the Role gate, identical on both surfaces
  (`member` < `edit` < `publish`/`manageMembers`/`manageApiKeys` < `changeRoles`).
- **Beyond Db**: work the operation does besides Db calls, i.e. what a thin
  HTTP wrapper must carry along (ports, jobs, sealing, storage, network).
- **Route**: the /api/v1 surface, all under key auth (#619) except where noted.

## Assistants (shipped, #620)

| Operation | Capability | Route | Beyond Db |
|---|---|---|---|
| `assistants.list` | member | `GET /api/v1/assistants` | |
| `assistants.get` | member | `GET /api/v1/assistants/{id}` | |
| `assistants.create` | edit | `POST /api/v1/assistants` | |
| `assistants.update` | edit | `PATCH /api/v1/assistants/{id}` | |
| `assistants.delete` | publish | `DELETE /api/v1/assistants/{id}` | moved to the Trash through `ports.trash` (30 days); its Conversations are deleted now |
| `assistants.duplicate` | edit | `POST /api/v1/assistants/{id}/duplicate` |, (multi-step Db orchestration: config, Skills, Flows) |
| `assistants.ask` | member | `POST /api/v1/assistants/{id}/ask` | one Conversation Turn on the latest Publication via the `askAssistant` port (see below) |

Not extracted (web-only for now): avatar upload (`uploadAssistantAvatarAction`,
multipart + object storage; joins the catalogue when the Files/storage story
lands in the Knowledge slice).

## Flows (shipped, #621)

| Operation | Capability | Route | Beyond Db |
|---|---|---|---|
| `flows.catalog` | member | `GET /api/v1/flows/catalog` | reads no Db; derived from `flow-schema.ts`'s own zod enums and its pairing from `actionAllowedForTrigger`, so the catalogue cannot describe a Flow the create call would refuse. `events` lists what `triggerSettings.internalEvent.type` may be and the `{{event.*}}` values of each |
| `flows.list` | member | `GET /api/v1/assistants/{id}/flows` | |
| `flows.get` | member | `GET /api/v1/flows/{id}` | |
| `flows.create` | edit | `POST /api/v1/assistants/{id}/flows` | trigger/action pairing rule (#541); structural config schema in `flow-schema.ts` (#837), loose on unknown keys so an older client's patch never strips a newer build's field |
| `flows.update` | edit | `PATCH /api/v1/flows/{id}` | pairing rule on the stored pair |
| `flows.delete` | edit | `DELETE /api/v1/flows/{id}` | moved to the Trash; Default behavior locked (409) |
| `flows.reorder` | edit | `POST /api/v1/assistants/{id}/flows/reorder` | Default pinned last by the adapter |
| `flows.draft` | edit | `POST /api/v1/flows/draft` | stores nothing; returns the patch after the pairing rule and the human-review gate inserted ahead of a Connector write (#841), which is the only way to see that insertion before saving |
| `flows.propose` | edit | `POST /api/v1/assistants/{id}/flows/validate` | the same, for a whole Flow |
| `flows.http.runs` | member | `GET /api/v1/flows/{id}/runs` | every recorded run of a published Flow, newest first, 30 days; `state`, `limit` and `offset` filter it. Preview and Teammate turns write none |
| `flows.agent.thread` | member | `GET /api/v1/assistants/{id}/flows-agent/thread` | the key minter's own thread, `?flowId=` omitted means the new-Flow canvas |
| `flows.agent.conversation` | member | `GET /api/v1/assistants/{id}/flows-agent/conversations/{conversationId}` | |

## Knowledge (shipped, #622)

| Operation | Capability | Route | Beyond Db |
|---|---|---|---|
| `knowledge.collections.list` | member | `GET /api/v1/assistants/{id}/collections` | |
| `knowledge.sources.list` | member | `GET /api/v1/collections/{id}/sources` | |
| `knowledge.sources.get` | member | `GET /api/v1/sources/{id}` | status poll |
| `knowledge.sources.add` | edit | `POST /api/v1/collections/{id}/sources` | extraction + original storage at the surface; ingestion job via `enqueueIngest` port |
| `knowledge.org.sources.add` | edit | `POST /api/v1/knowledge/sources` | resolves the org Knowledge Library, then delegates to `knowledge.sources.add`; the only add path for a caller holding an Assistant id and no Collection |
| `knowledge.sources.delete` | edit | `DELETE /api/v1/sources/{id}` | moved to the Trash (an `application` Source is deleted for good), and the caller needs the Capability on every linked Assistant (409) |
| `knowledge.faqs.create` | edit | `POST /api/v1/collections/{id}/faqs` | OKF persist via `persistFaq` port |
| `knowledge.faqs.import` | edit | `POST /api/v1/collections/{id}/faqs/import` | CSV parsing at the surface; indexed paths + CSV provenance |
| `knowledge.sources.recrawl` | edit | `POST /api/v1/sources/{id}/recrawl` | crawl restart via `restartCrawl` port |
| `knowledge.search` | member | `POST /api/v1/knowledge/search` | the runtime's searcher factory via the `searchKnowledge` port (see below) |

### Search and ask from outside

Two doors for a third-party client, split by whether it brings its own model.

- **`knowledge.search`** (`manage_knowledge` action `search`, `ciele knowledge search`) returns
  the six reranked passages a widget would cite, with their Document, Source and URL, and **no
  answer**. It goes through the runtime's one searcher factory by the `searchKnowledge` port,
  because retrieval embeds and reranks in the runtime and chunk search is not on the org-pinned
  view. Without `assistantId` it searches the whole Library. It creates no Conversation, so it
  stays out of the Inbox and Insights by construction, and read-only MCP allows it.
- **`assistants.ask`** (`manage_assistants` action `ask`, `ciele assistants ask`) runs the real
  turn on the latest Publication and drains it server-side through `answerConversationTurn`,
  the `consumeTurnStream` fold the widget, Preview and Inbox share, returning
  `{answer, sources, flowName, conversationId}`. Its subject is `member` = the key's creator,
  the Preview's subject, so Insights leaves it out (ADR-0010); `metadata.apiKeyId` marks it, and
  the Inbox labels it "API key" (hidden by default with the other staff traffic, like the
  Preview). A `conversationId` continues a thread only when that key started it: the turn checks
  the subject, which every key a Member mints shares with the Member's own Preview, so the port
  also compares `metadata.apiKeyId`. No `keyResolution`, so Organization connections only, and
  the spend is attributed to the key. An unpublished Assistant is a 409; read-only MCP refuses
  it, because it writes a Conversation. The route, and `/api/mcp`, which waits on it, set
  `maxDuration = 300`.

Both are budgeted per key by `perKeyThrottle` (`apps/web/src/lib/api-v1/throttle.ts`): 60
searches and 20 questions a minute. That budget is per key **per instance** (the in-process
limiter of `lib/rate-limit.ts`), so a key is never refused below it but a warm fleet can admit
more; the shared ceiling on model turns is the runtime's Postgres-backed turn concurrency.

## Publish (shipped, #623)

| Operation | Capability | Route | Beyond Db |
|---|---|---|---|
| `publish.status` | member | `GET /api/v1/assistants/{id}/publish` | |
| `publish.publish` | publish | `POST /api/v1/assistants/{id}/publish` | snapshot build (pure); widget cache via `invalidatePublication` port |
| `publish.unpublish` | publish | `DELETE /api/v1/assistants/{id}/publish` | cache invalidation |
| `publish.republish` | publish | `POST /api/v1/assistants/{id}/republish` | cache invalidation |

## Inbox (shipped, read-only, #624)

| Operation | Capability | Route | Beyond Db |
|---|---|---|---|
| `inbox.conversations.list` | member | `GET /api/v1/conversations` | |
| `inbox.conversations.get` | member | `GET /api/v1/conversations/{id}` | trace served only to Roles clearing the reasoning gate (#557) |
| `inbox.conversations.export-read` | member | `POST /api/v1/conversations/export` | 29-field row building at the surface; reasoning gate by Role, never a flag |

## Insights (session routes, outside `/api/v1`)

The dashboard's own reads are browser routes authenticated by the signed-in
session, not by an API key, so they are not operations and take no key:

| Route | Who | What |
|---|---|---|
| `GET /api/insights?from=&to=&aggregate=…` | a Member whose Role includes `insights:view` | the cached overview for a filter set (five minutes per Organization and filter, ADR-0005 amendment) |
| `DELETE /api/insights` | a Member whose Role includes `insights:view` | expires the Organization's cached overview; the next read recomputes it. Same gate as GET on purpose: the cache is shared by the roster, and a Member can already force a miss by changing a filter |
| `GET /api/insights/dashboard` · `GET /api/insights/availability` | a Member whose Role includes `insights:view` | the Costs and Observability view, and the availability samples. A Member limited to some Assistants gets only their rows; usage that belongs to no Assistant is left out for that Member (`apps/web/src/lib/insights/assistant-view.ts`) |

All of them answer `401` without a session and `403` without the Capability (`apps/web/src/lib/insights/access.ts`). The pages, the two export actions and the export download ask for the same Capability.

## Teammates (shipped, #768, #770, #772)

The persona and its transcript shipped with #768; governance and unattended work
did not reach `/api/v1` until this table's second half, so a key could create a
Teammate that could answer questions and do nothing else.

| Operation | Capability | Route | Beyond Db |
|---|---|---|---|
| `teammates.list` | member | `GET /api/v1/teammates` | visibility filter, the key acts as its minter |
| `teammates.get` | member | `GET /api/v1/teammates/{id}` | |
| `teammates.create` | edit | `POST /api/v1/teammates` | `starters` holds at most 4 lines of 200 characters; raises a `knowledge` Alert for a scope naming a deleted Collection |
| `teammates.update` | edit | `PATCH /api/v1/teammates/{id}` | same scope check on an edited scope |
| `teammates.delete` | edit | `DELETE /api/v1/teammates/{id}` | moved to the Trash (30 days): it answers nothing more, its Conversations stay readable |
| `teammates.thread` | member | `GET /api/v1/teammates/{id}/conversations` | the *minter's* own thread, not everyone's |
| `teammates.conversation` | member | `GET /api/v1/teammates/{id}/conversations/{conversationId}` | |
| `teammates.grants.list` | member | `GET /api/v1/teammates/{id}/grants` | domains + ceiling + bypass as one governance view |
| `teammates.grants.set` | **manageMembers** | `PUT /api/v1/teammates/{id}/grants` | whole-set replace; revokes land before adds, so a half-failure holds fewer capabilities and not more |
| `teammates.routines.list` | member | `GET /api/v1/teammates/{id}/routines` | |
| `teammates.routines.create` | edit | `POST /api/v1/teammates/{id}/routines` | cap of 5, refused here with a sentence and by a trigger underneath |
| `teammates.routines.update` | edit | `PATCH /api/v1/routines/{id}` | reached through its Teammate's own edit rule |
| `teammates.routines.delete` | edit | `DELETE /api/v1/routines/{id}` | |
| `teammates.provision` | edit | `POST /api/v1/teammates/provision` | the one composite: create → grant → schedule, in that order because nothing rolls back across those tables and every partial outcome of *that* order is safe. Re-checks `manageMembers` before the grant step: surfaces check capabilities before `run`, so a composite calling an inner `run` would otherwise skip its gate |

**Channel oversight** (#778, story 15) rides the Channels domain:
`GET /api/v1/channels/oversight` and `/channels/oversight/{id}`, both
`manageMembers`. Separate paths rather than a flag on the ordinary reads,
because a flag on a read is how an oversight surface quietly becomes the default
one; `GET /channels` stays the key minter's own roster and answers `not_found`,
never "forbidden", for a channel they are not seated in.

**Console-only, and deliberately.** Each of these is a decision, not a gap, so
that nobody closes one by mistake:

| Operation | Why it has no route |
|---|---|
| `memory.me.get` / `.write` / `.revert` | The User memory layer's RLS is `member_id = auth.uid()` and nothing else, admins included, and a key acts as the Member who minted it: an endpoint would hand anyone holding the key that Member's private document. Its operations derive the member id from the context and take none as input, which is what keeps that a property rather than a promise. |
| `teammates.hide` / `.unhide` | A preference on one Member's own roster. `requireRosterOwner` refuses a key outright and says so in the message, so there is nothing for a route to call. |
| `channels.read` / `channels.mentions` | Per-Member seat state (a read marker, an unread list). Over a key they would answer for whoever minted it, which is a confusing thing for a key to do and the same objection that keeps `memory.me.*` out. |
| `channels.messages.post` | A message starts a bounded chain of model turns, which belongs to the streaming console surface rather than to a request/response API. |
| `inbox.conversations.summarise` | Spends model credit to write a summary for the Inbox. A key holder can already read the transcript and summarize it with their own model, and a stored summary is in `metadata.summary` of `GET /api/v1/conversations/{id}`. |
| `inbox.conversations.digest` / `improvements.gaps` / `tasks.overdue` | The dated, shortened reads behind the ready Routines, sized for one model answer. A key reads the same rows in full from `GET /api/v1/conversations`, `/improvements` and `/tasks`. |
| `tasks.suggest` | Spends model credit to propose Tasks a Member reviews on screen, and stores nothing. A key holder can read the same source, use their own model and create each Task with `POST /api/v1/tasks`. |
| `meetings.*` | A transcript is what colleagues said in a room, and a key would carry it out of the Organization. Ciele AI may read and change Meetings with the asking Member's own Role, except writing the notes and copying decisions to the Project. Teammates get none of it. A Task's `meetingId` is a plain id. |
| `inbox.notes.*` | Internal notes are what colleagues write to each other about a Visitor. The console is their only reader, so no key, CLI, MCP client, Teammate or Ciele AI can carry one out, and `GET /api/v1/conversations/{id}` never contains them. |
| `presence.touch` | Who has a Conversation open right now, between colleagues in the console. A key is nobody who can be somewhere, and the answer would say where a Member is. |
| `emailAddresses.*` | Set on an Assistant's Publish page, and only where the deployment receives email. Answering has no route either, so a key could open an address and never read or answer what arrives. |
| `inbox.conversations.emails` / `.emailFile` / `.resendEmail` | The email side of a Conversation, for the Member who answers it. Takeover and reply have no route, so neither has this. The text of each email is in the messages of `GET /api/v1/conversations/{id}`. |
| `chats.shares.*` | A link to a Member's own Teammate chat. A share belongs to a signed-in person, and an Organization key has none, which is also why thread preferences have no route. The table is hidden from the org-pinned `Db`, and `chats.shares.` is excluded from Ciele AI and Teammates, because an agent never widens who reads a chat. |
| `contacts.*` | Personal data about the people who write to the Organization. A Member limited to some Assistants sees a Contact only through the Conversations they may open, and that rule lives in RLS. An API key runs on the service role, where RLS does not apply, so a route would first need the same rule in `withMemberAssistantAccess`. The three tables are hidden from the org-pinned `Db`, and `contacts.` is excluded from Ciele AI and Teammates. |
| `inbox.responseTargets.list` | The Inbox reads the clocks of the rows it shows. A key sets the targets with `PATCH /api/v1/help-desks/{id}` and reads the result in Insights. |
| `inbox.conversations.triage` / `inbox.triage.options` | Sorting the Inbox is work people do in the console, and Ciele AI does for a Member with their own Role. A key reads the result: `GET /api/v1/conversations` and `/{id}` carry `triage`. |
| `flows.test` | Runs the unsaved draft on an Editor's screen, spends model credit, and can send for real the steps they turn on for that one test. An agent that edits Flows hands the draft back to the canvas, and a person tests it there. |
| `teammates.referral.start` | The accept half of a deliberately human-mediated flow (#773): the tool emits a card and stops, and a Member clicks. A key that could accept its own referrals is the autonomous agent-to-agent chain #773 refused; that belongs to channels. |

Two more are console lifecycle rather than API surface, and they are the last
of the unexposed list:

| Operation | Why it has no route |
|---|---|
| `flows.agent.ensure` | Creates the Assistant's system Teammate as a side effect of opening the canvas. A key calling it would mint a system Teammate for a UI nobody opened. |
| `flows.agent.adopt` | Re-tags the canvas's null-tagged conversations onto the Flow a Save just created. It is a step *inside* that save, not an operation with a life of its own. |

## Projects and memory layers (shipped, #771)

Three memory layers exist; two of them reach `/api/v1`. The **User** layer does
not, and that is a decision rather than a gap: its RLS is `member_id = auth.uid()`
and nothing else, admins included, and an API key acts as the Member who minted
it, so an endpoint would hand anyone holding the key that Member's own document.
Its operations derive the member id from the context and take none as input,
which is what keeps that true rather than merely intended.

| Operation | Capability | Route | Beyond Db |
|---|---|---|---|
| `projects.list` | member | `GET /api/v1/projects` | |
| `projects.get` | member | `GET /api/v1/projects/{id}` | serves the row **and** its memory document with history: for a Teammate they are one thing |
| `projects.create` | edit | `POST /api/v1/projects` | |
| `projects.update` | edit | `PATCH /api/v1/projects/{id}` | `{archived:true}` is the move that keeps the record |
| `projects.delete` | edit | `DELETE /api/v1/projects/{id}` | decisions cascade, attached Teammates detach |
| `projects.document.write` | edit | `PUT /api/v1/projects/{id}/document` | whole-body replace; the previous body lands in the append-only history as `body_before`, which is what makes a revert a restore |
| `teammates.memory.get` | member | `GET /api/v1/teammates/{id}/memory` | the Agent layer with its history |
| `teammates.memory.write` | edit | `PUT /api/v1/teammates/{id}/memory` | the Teammate's own edit rule: a wrong learning is corrected by whoever maintains it |

Console-only, deliberately: `memory.me.get` / `.write` / `.revert` (the User
layer, above) and `revertMemoryDocument`, which is a console affordance on a
Member's own screen and which no route reaches.

## Work: Projects' Tasks (shipped, #1061-#1069)

The Project row itself grew the work fields (key, status, lead, dates, colour,
icon, visibility) and the routes above carry them. Visibility is the read rule:
a key acts as the Member who minted it, so a private Project that Member is not
seated in is absent from every list and `not_found` by id, never "forbidden".
The Role decides the actions (#1047): a Viewer key reads and comments, an
Editor key writes.

| Operation | Capability | Route | Beyond Db |
|---|---|---|---|
| `projects.milestones.list` | member | `GET /api/v1/projects/{id}/milestones` | |
| `projects.milestones.set` | edit | `PUT /api/v1/projects/{id}/milestones` | replaces the list; a row sent back with its id is kept and edited |
| `tasks.list` | member | `GET /api/v1/tasks` | `?projectId`, `?assignee`, `?status=a,b`, `?label`, `?dueFrom`/`?dueTo`, `?q`, `?improvementId`, `?includeArchived`, `?limit`/`?cursor`; `{data, nextCursor}`; subtasks included |
| `tasks.create` | edit | `POST /api/v1/tasks` | idempotent; numbers the Task through `next_task_seq`; `workLog` port for activity and notifications |
| `tasks.get` | member | `GET /api/v1/tasks/{id}` | subtasks, labels, blockers, the linked Improvement, the Project's member ids |
| `tasks.update` | edit | `PATCH /api/v1/tasks/{id}` | `{patch, labelIds, blockedBy, position, projectId, archived}`; a dependency cycle is refused; `projectId` moves and re-keys it; `archived` archives or restores it with its subtasks; a Teammate assignee is refused; completing the last open Task linked to an Improvement moves it to In review through the `improvementSettlement` port |
| `tasks.delete` | edit | `DELETE /api/v1/tasks/{id}` | consequential: subtasks, comments, files go; the `workFiles` port removes the objects |
| `tasks.comments.list` | member | `GET /api/v1/tasks/{id}/comments` | with reactions |
| `tasks.comments.create` | member | `POST /api/v1/tasks/{id}/comments` | mention tokens `@[Name](member:<id>)` notify; authored as the key's Member |
| `taskLabels.list` | member | `GET /api/v1/task-labels` | |
| `taskLabels.create` | edit | `POST /api/v1/task-labels` | one name per Organization, case-insensitive |
| `taskLabels.update` | edit | `PATCH /api/v1/task-labels/{id}` | rename or recolour |
| `taskLabels.delete` | edit | `DELETE /api/v1/task-labels/{id}` | consequential: every Task loses it, the Tasks stay |

Console-only, deliberately: `tasks.archive` (a machine caller archives through
`PATCH` with `archived`), `tasks.bulkUpdate` and `tasks.undoComplete` (the
console's multi-select and Undo affordances), comment edit, delete,
restore and reactions (a Member's own words and gestures), Saved Views and
Favorites (a tab and a star in one Member's console), Member Notifications (a
row addressed to one Member and written only by the system Db), and project
files (`files.*`: the bytes move through `/api/work-files/{id}` and a signed
upload, never through a key). The Teammate `tasks` grant offers `tasks.list`,
`.get`, `.create`, `.update`, `.comments.list` and `.comments.create`, and
leaves delete, archive and the bulk update out by name.

## Improvements (shipped, #625)

| Operation | Capability | Route | Beyond Db |
|---|---|---|---|
| `improvements.listPage` | member | `GET /api/v1/improvements` | |
| `improvements.get` | member | `GET /api/v1/improvements/{id}` | |
| `improvements.update` | edit | `PATCH /api/v1/improvements/{id}` | assignment/closure emails via `notifyImprovementUpdate` port |

Creation (`Improve Answer` flows) stays web-only for now, it fans out into
Suggested-Fix drafting.

The update body takes `status` and `priority` as their enums only. A priority
is cleared by sending `"none"`, the column's default; `null` is refused with
422, because the column is `not null` and Postgres would refuse it anyway, as a
500 (#1043).
