# @ciele/cli

The `ciele` CLI, manage your Organization from the terminal, against the
SaaS or a self-hosted deployment. Built on `@ciele/client`; every command
runs the same operations the admin app runs.

## Install

Until the first npm release, build and install the standalone tarball:

```bash
pnpm --dir packages/cli pack --pack-destination ./dist
npm install --global ./packages/cli/dist/ciele-cli-*.tgz
```

After publication, install the same artifact with
`npm install --global @ciele/cli`.

The published package contains a standalone executable; it does not require a
Ciele checkout or workspace dependencies.

## Setup

Mint an API key in **Settings → API Keys** (admin+; the key acts with the
role you give it), then:

```bash
# SaaS
ciele login --key ciele_sk_…

# Self-hosted, the base URL is remembered by login
ciele login --key ciele_sk_… --base-url https://ciele.your-campus.example

ciele whoami
ciele doctor
```

Credentials resolve in order: `--api-key` flag → `CIELE_API_KEY` env →
`~/.ciele/config.json` (written by `login`, `0600`). Base URL: `--base-url`
→ `CIELE_BASE_URL` → config → the SaaS. CI needs only the two env vars.

Every command takes `--json` for machine-readable output. Exit codes:
`0` ok · `1` server error · `2` usage/rejected input · `3` auth.

## Commands

### Assistants

```bash
ciele assistants list [--limit 20] [--all]
ciele assistants get <id>
ciele assistants create --title "Campus bot" [--nickname …] [--description …]
ciele assistants update <id> --file patch.json      # any AssistantPatch field
ciele assistants update <id> [--title …] [--answering-style …]
ciele assistants duplicate <id>        # config + flows; knowledge stays
ciele assistants delete <id> --yes
```

### Flows (the router)

```bash
ciele flows catalog                    # triggers, actions, condition kinds, pairing
ciele flows draft --file patch.json --summary "add a refund branch"
ciele flows validate <assistantId> --file flow.json --rationale "own flow"
                                       # both check without storing; they show the
                                       # human-review action inserted before a
                                       # Connector write
ciele flows runs <flowId> --limit 20   # recorded runs; --state failed|waiting
ciele flows list <assistantId>
ciele flows get <id>                   # full router config as JSON
ciele flows create <assistantId> --name "Fees intent" [--description …]
ciele flows create <assistantId> --file flow.json   # full FlowInput body
ciele flows update <id> --enabled false
ciele flows update <id> --file patch.json           # trigger/conditions/actions
ciele flows reorder <assistantId> --ids f2,f1,f3    # Default stays last
ciele flows delete <id> --yes                       # Default behavior refuses
```

### Knowledge

```bash
ciele collections list <assistantId>
ciele sources list <collectionId>
ciele sources add-text <collectionId> --name "Handbook" --text "…"
ciele sources add-text <collectionId> --file ./handbook.txt
ciele sources add-url  <collectionId> --url https://example.edu/fees
ciele sources add-file <collectionId> --file ./syllabus.pdf
ciele sources add-org --url https://example.com/help --assistants a1,a2
                                       # no collectionId: the org Knowledge Library
ciele sources get <id>                 # poll status: processing → ready
ciele sources recrawl <id>             # website sources only
ciele sources delete <id> --yes
ciele faqs add <collectionId> --question "When is tuition due?" --answer "October."
ciele faqs import <collectionId> --file ./faqs.csv   # question,answer per row
```

### Publish

```bash
ciele publish status <assistantId>
ciele publish create <assistantId>                  # new immutable snapshot
ciele publish restore <assistantId> <publicationId> # roll back
ciele publish remove <assistantId> --yes            # take the widget offline
```

### Inbox

```bash
ciele conversations list [--assistant <id>] [--limit 50] [--cursor …]
ciele conversations get <id>           # transcript; trace only for admin+ keys
ciele conversations export <id> [<id>…] --out export.json   # 29-field records
ciele conversations pin <id>
ciele conversations feedback <id> --text "Needs review"
ciele messages feedback <messageId> --value -1
ciele conversations delete <id> --yes
```

### Improvements

```bash
ciele improvements list
ciele improvements get <id>
ciele improvements update <id> --status in_progress --priority high \
  --assignee <userId> --due 2026-09-01 --tags billing,urgent
# --priority none / --assignee "" / --due "" clear the field
```

### Long-term memory

```bash
ciele memories status
ciele memories enable                         # admin+ key
ciele memories subjects
ciele memories list <subjectId>
ciele memories delete <memoryId> --yes
ciele memories wipe <subjectId> --yes         # complete subject erasure

ciele sso status
ciele sso identity email                      # admin+; resets validation
ciele sso identity none                       # clear the identity claim
ciele sso validate                            # admin+; restore valid status
```

### AI Teammates

```bash
ciele teammates list
ciele teammates provision --name "Triage" --grants improvements \
  --routine "Triage new feedback:daily:8"    # persona + grants + routines, one call
ciele teammates create --name "Ops" --title "Support triage"
ciele teammates grants <teammateId>          # what it may do; empty = answers only
ciele teammates set-grants <teammateId> --domains improvements,knowledge
ciele teammates set-grants <teammateId> --domains ""   # revoke everything
ciele teammates routines <teammateId>
ciele teammates add-routine <teammateId> --instruction "Triage new feedback" --cadence daily --hour 8
ciele teammates update-routine <routineId> --enabled false
ciele teammates delete-routine <routineId> --yes
ciele channels oversight                     # admin: every channel, seated or not
ciele channels oversight-read <channelId>
```

`set-grants` replaces the whole set and needs an admin-tier key: arming an agent
is a rung above renaming one. Five routines per teammate.

### Projects and memory

```bash
ciele projects list
ciele projects create --name "Q4 migration"
ciele projects get <id>                       # the project + its memory document
ciele projects set-document <id> --file notes.md --note "after review"
ciele projects update <id> --archived true    # keeps the record; delete does not
ciele teammates memory <teammateId>           # what this teammate has learned
ciele teammates set-memory <teammateId> --file memory.md --note "corrected"
```

There is no command for your *own* memory layer, on purpose: a key acts as the
member who minted it, so an endpoint there would expose that member's private
document. Edit it in Settings → Memory.

### Tasks

```bash
ciele tasks list --project <projectId> --status to_do,in_progress
ciele tasks list --label <labelId> --due-from 2026-11-01 --due-to 2026-11-30 --q "brief"
ciele tasks list --improvement <improvementId> --cursor <nextCursor>
ciele tasks create --project <projectId> --title "Draft the launch brief" --due 2026-11-02
ciele tasks get <id>                          # the task, its subtasks and blockers
ciele tasks update <id> --status in_review --assignee <userId>
ciele tasks update <id> --json '{"labelIds":["<labelId>"],"blockedBy":["<taskId>"]}'
ciele tasks update <id> --archive               # --restore brings it back
ciele tasks comment <id> --body "Ready for review"
ciele tasks labels
ciele tasks create-label --name "Bug" --color red
ciele tasks update-label <labelId> --color amber
ciele tasks delete-label <labelId> --yes        # every task loses it; the tasks stay
ciele projects milestones <projectId>
ciele projects set-milestones <projectId> --json '[{"name":"Launch","date":"2026-11-02"}]'
ciele tasks delete <id> --yes                 # takes subtasks, comments and files
```

A key reads the projects its member can read and comments as that member, so a
private project's tasks are absent rather than refused.

### Help desks, reusable configuration, and alerts

```bash
ciele help-desks list
ciele help-desks create --name "Student services" [--description "…"]
ciele help-desks update <id> --first-reply-minutes 5 --solve-minutes 240 --target-hours <businessHoursId>   # response targets; none turns one off
ciele help-desks add-channel <deskId> --file channel.json
ciele help-desks reorder-channels <deskId> --ids channel-a,channel-b
ciele help-desks set-ticketing <deskId> --connection <connectionId>

ciele skills list
ciele skills create --file skill.json
ciele assistants set-skills <assistantId> --ids skill-a,skill-b
ciele goals list <assistantId>
ciele goals create <assistantId> --file goal.json
ciele alerts list
ciele alerts resolve <alertId>
```

### Organization, access, SSO, and providers

```bash
ciele organization get
ciele organization update --file organization-patch.json
ciele members list
ciele members set-role <userId> --role editor
ciele members remove <userId> --yes
ciele invites list
ciele invites create --role viewer [--email person@example.edu]
ciele api-keys list
ciele api-keys create --name automation --role editor  # secret shown once

ciele sso connection
ciele sso connect --file entra-connection.json
ciele sso disconnect --yes
ciele providers list
ciele providers create-api-key --file provider.json
ciele providers create-compatible --file provider.json
ciele providers create-federated --file provider.json
ciele providers set-embedding <connectionId|auto>
ciele api-integrations get <assistantId>
ciele api-integrations set <assistantId> --file integration.json
```

## Running from the monorepo

`node packages/cli/bin/ciele.mjs …`: the bin runs the TypeScript sources
via Node's type stripping (Node ≥ 22.6; unflagged from 23.6). `pnpm --filter
@ciele/cli build` produces the same standalone executable shipped to npm.
