# Shared project, release 1: both people's agents in one project — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The friend's agents add questions, notes and plans to a project the owner shares. Every card, step and answer says whose it is. An agent can't change the other person's steps, and only the asker's person can answer an approval.

**Architecture:** The owner's Mac keeps the one project. Each card, plan and step gets a `person` column (NULL means the owner). The question and plan tools move into one core (`src/inbox-tools.ts`) that takes a writer person. The owner's stdio server calls that core with NULL. The hub's guest viewer calls it with the guest's person, from a new guest route. On the friend's Mac, the stdio server sends a joined project's calls over a Unix socket to its own app. The app holds the pairing secret and forwards each call to the hub. A small mirror table on the friend's Mac lets the hooks and watchers wake on hub answers.

**Tech stack:** TypeScript (Node, better-sqlite3, zod, Hono), Electron main in CommonJS, vitest, happy-dom tests for the page.

**Spec:** `docs/superpowers/specs/2026-12-10-shared-project-design.md` (approved 2026-12-11). Read it before any task. Release 1 is "Both people's agents in one project". Requests, Accept, Stop and auto-accept are releases 2 and 3 and are out of scope.

## Global constraints

- Everything stays inside Tailscale, on the existing remote entry (`src/viewer-remote.ts`). No new listener reachable from the network.
- The friend's agents are off until the owner turns them on, for each project (`agents` in the guest's remote.json entry). An update must not turn them on.
- A person is a Tailscale login. Its id is `p_` plus 16 random lowercase hex characters, kept in the hub's `people` table. Ids, never logins, go into any API answer, page or agent result.
- The person is taken from the pairing that passed the gate (`remoteGuestOf(incoming)`), never from the request body.
- Limits for each guest person: at most 50 open questions, 60 writes and 120 reads (`pending`, `board_get`) a minute, and the same field lengths as the agents' `flag` and board tools.
- File paths on the friend's cards are never opened, linked or copied on the owner's Mac. The friend's `repo_root` is always NULL on the hub.
- GitHub lookups for the friend's cards happen only for repositories the owner's own cards and plans use in that project. A friend's inferred repo outside that set is stored as NULL. An explicit `issue` outside it is refused with a reason.
- Public repository: no real names, hosts, tailnet or account names. Fixtures are studio, laptop, owner@example.com, friend@example.com, "Friend", and the project "garden".
- Tests and runs keep state in a temp directory. Set `AGENT_INBOX_DB` to a file under `mkdtemp(join(tmpdir(), 'ai-'))`, because a Unix socket path must stay under 104 bytes. Never touch `~/.agent-inbox`.
- Never `rm` (move to a trash folder), never `bash -c` or `sh -c`, never `pkill`, `killall` or `kill` by pattern. Stop only a recorded pid after `ps -o pid=,command= -p <pid>`.
- Every new module the stdio server imports goes into `STDIO_GRAPH` in `test/prstate.test.ts`. Nothing in that graph may do network I/O except `node:net` to the local socket (Task 3.2).
- Before each PR: `npm run typecheck`, `npm test`, and the unslop-code skill on the touched files.

## Review focus

1. **A whole-plan write from an agent started before the update.** It must not delete or change the friend's steps. Task 1.2's trigger and test cover this.
2. **The friend's app is closed, or the owner's Mac is off.** The friend's tool must say so and save nothing on either Mac. It must never fall back to the friend's own Inbox. Task 3.3 covers this.
3. **A call that reached the hub when its answer was lost.** One retry with the same call id must not save it twice. Tasks 2.2 and 3.1 cover this.
4. **A guest pressing an approval's button, or posting to the route directly.** It must be refused on the server, not only hidden on the page. Task 1.3 covers this.
5. **A second paired Mac of the same friend.** Both Macs are one person: same name, same steps, same limits. Task 2.1 covers this.

---

## PR 1: whose it is, and who answered (hub, no new screens)

Merges on proof. Nothing is released before PR 4.

### Task 1.1: people and person columns

**Files:**
- Modify: `src/store.ts` (`runMigrations`, `insertItem`, `ensureBoard`, the row INSERTs in `upsertBoard`/`updateBoardRow`, `ROW_COLUMNS`, `Item`, `Board`, `BoardRow`)
- Test: `test/store-person.test.ts` (new)

**Interfaces:**
- Produces:
  - Table `people(id TEXT PRIMARY KEY, login TEXT NOT NULL UNIQUE, name TEXT, updated_at TEXT NOT NULL)`.
  - `upsertPerson(db, login: string, name: string | null): string`: returns the id, lowercases the login, keeps the id stable.
  - `listPeople(db): Array<{ id: string; name: string | null }>`.
  - `personName(db, id: string | null): string | null`.
  - Columns (all TEXT, NULL is the owner): `items.person`, `boards.person`, `board_rows.person`, `items.reply_by`, `board_rows.annotation_by`, `board_rows.handled_by`.
  - `NewItem.person?: string | null`. `Item`, `Board` and `BoardRow` all carry `person`. `Item` also carries `reply_by`, and `BoardRow` carries `annotation_by` and `handled_by`.

- [ ] Write tests:
  - `upsertPerson` returns the same id for `Friend@Example.com` and `friend@example.com`, and updates the name.
  - A new item, board and row default to `person: null`.
  - `insertItem({..., person: 'p_0123456789abcdef'})` reads back with that person.
  - Migrating a database made by the previous schema keeps every row with `person: null`.
- [ ] Run `npx vitest run test/store-person.test.ts`. Expect FAIL.
- [ ] Add the columns with `ensureColumn` and the table with `CREATE TABLE IF NOT EXISTS`, before `migrateSnapshotDomains`. Then check whether the snapshot triggers need the new columns.
- [ ] Run it again, plus `npx vitest run test/store*.test.ts`. Expect PASS.
- [ ] Commit `store: people, and whose each card, plan and step is`.

### Task 1.2: an agent keeps its own steps (store rules)

**Files:**
- Modify: `src/store.ts`: `upsertBoard`, `updateBoardRow`, `advanceBoardRow`, `archiveBoard`, `resolveItem`, `answerItem`, `listPending`, `listPendingRows`, `listUnansweredBoardRows`, `listSessionQuestions`.
- Test: `test/store-ownership.test.ts` (new)

**Interfaces:**
- Consumes: Task 1.1.
- Produces:
  - `person?: string | null` (default `null`) on `UpsertBoardInput`, `UpdateRowInput`, `AdvanceBoardRowInput`, and on `resolveItem`'s and `answerItem`'s options. It also goes on `archiveBoard(db, boardId, rev, person = null)`.
  - `listPending` and `listPendingRows` take `opts.person` (default `null`) and return only that person's items and rows.
  - Errors use one class, `NotYoursError extends Error`, with `owner: string | null`. The message says whose the step or card is: "This step is Friend's. Leave it, or ask Friend." The owner is called "the owner".
  - `resolveItem` and `answerItem` return `{ ok: false, reason: 'not_yours' }` instead of throwing.

- [ ] Write tests. Owner is `null`, and the friend is `p_f` with the name "Friend".
  - `upsertBoard` as the friend on the owner's plan adds the friend's row. The owner's rows stay as they were, in their positions, and the plan's `stream`, `agent`, `session`, `repo` and `repo_root` don't change.
  - A whole-plan `upsertBoard` as the owner that omits the friend's row keeps that row. One that sends it with a changed `note` throws `NotYoursError`. One that sends it unchanged passes.
  - Positions: the writer's rows fill the slots the other person's rows don't hold, in the order sent. New rows go at the end.
  - `updateBoardRow` and `advanceBoardRow` on the other person's row throw `NotYoursError`. On a new label, they create the row as the writer's.
  - `archiveBoard`: the friend can't archive the owner's plan. The owner can archive any plan.
  - `resolveItem` and `answerItem` on the other person's item return `not_yours`.
  - `listPending(db, 'garden')` excludes the friend's question. `listPending(db, 'garden', { person: 'p_f' })` returns only the friend's. The same holds for `listPendingRows`.
  - **Agents started before the update:** a raw `DELETE FROM board_rows WHERE id = <friend's row>` leaves the row there. The store's own delete of the friend's row, when the friend's whole-plan write omits it, removes it.
- [ ] Run `npx vitest run test/store-ownership.test.ts`. Expect FAIL.
- [ ] Implement:
  - Add `board_rows.removing INTEGER`.
  - Add the trigger `keep_other_persons_rows BEFORE DELETE ON board_rows WHEN OLD.person IS NOT NULL AND OLD.removing IS NOT 1 BEGIN SELECT RAISE(IGNORE); END`.
  - The store's own delete sets `removing = 1` first, in the same transaction.
  - Skip `ensureBoard`'s restamp when the writer isn't the plan's person.
  - Archiving a plan archives every row with it, as today.
- [ ] Run `npx vitest run test/store*.test.ts test/hook*.test.ts test/mcp*.test.ts`. Expect PASS.
- [ ] Commit `store: an agent keeps its own steps; the database keeps them from older agents`.

### Task 1.3: answers say who gave them; only the asker's person approves

**Files:**
- Modify:
  - `src/store.ts`: `replyItem`, `annotateItem`, `annotateBoardRow`, `markRowHandled` and `clearRowHandled` take `by: string | null` and write `reply_by`, `annotation_by` or `handled_by`.
  - `src/viewer-remote.ts`: export `remoteGuestOf(incoming): RemoteGuest | null` beside `remoteDeviceOf`.
  - `src/viewer.ts`: the four answer routes and their handled and undo routes.
- Test: `test/answer-person.test.ts` (new), and extend `test/remote-guest-scope.test.ts`.

**Interfaces:**
- Produces:
  - `answererOf(c): string | null`, in `src/viewer.ts`. It returns NULL on the loopback app and for the owner's paired devices, and `upsertPerson(guest.login, guest.name)` for a guest.
  - Refusal JSON `{ ok: false, reason: 'not_yours' }` with status 403 when all of these hold:
    - the target is an open question with `action_owner === 'approval'`, or a blocked row with `action_owner === 'approval'`;
    - the route is `reply` or `annotate` (items), or `annotate` or `handled` (rows);
    - `answererOf(c) !== target.person`.
  - A note on a non-question item, and a note on a row that isn't blocked, are never refused.

- [ ] Write tests through the real scoped viewer with a guest pairing, as `test/remote-guest-scope.test.ts` does:
  - A guest's reply to the owner's decision is saved with `reply_by` set to the guest's person id.
  - A guest's reply to the owner's approval gets a 403 with `not_yours`, and the item is unchanged.
  - The owner (loopback) replying to an approval whose `person` is the guest's gets a 403.
  - Row annotate and handled behave the same.
  - `answerItem` (an agent recording a chat answer) sets `reply_by` to the agent's person.
- [ ] Run them. Expect FAIL.
- [ ] Implement. The check and the write happen in one store transaction, so a row that changes kind in between can't slip through.
- [ ] Run `npx vitest run test/answer-person.test.ts test/remote-*.test.ts test/viewer*.test.ts`. Expect PASS.
- [ ] Commit `viewer: answers record who gave them; approvals wait for the asker's person`.

### Task 1.4: one core for the question and plan tools

**Files:**
- Create: `src/inbox-tools.ts`. Add it and anything it imports to `STDIO_GRAPH`.
- Modify: `src/mcp.ts`. The `flag`, `resolve`, `answer`, `pending` (items and rows only), `board_upsert`, `board_row`, `board_advance`, `board_archive` and `board_get` handlers call the core. Watches, presence, messages, requests and channel push stay in `mcp.ts`.
- Test: the existing `test/mcp*.test.ts` and `test/*integration*.test.ts` must pass unchanged. Add `test/inbox-tools.test.ts`.

**Interfaces:**
- Produces:
  - `export const TOOL_SCHEMAS`: the zod input shapes of those nine tools, moved out of `mcp.ts` verbatim (descriptions included).
  - `export type SharedTool = 'flag' | 'resolve' | 'answer' | 'pending' | 'board_upsert' | 'board_row' | 'board_advance' | 'board_archive' | 'board_get'`.
  - `export interface ToolCaller`:
    - `project: string`
    - `stream: string`
    - `agent: string`
    - `session: string`
    - `person: string | null`
    - `repo: string | null`
    - `issue: number | null`, the session's registered issue
    - `issueRef: (branch: string) => number | null`
    - `headRepo: (branch: string) => string | null`
    - `repoRoot: string | null`
  - `export function runInboxTool(db, caller: ToolCaller, tool: SharedTool, args: unknown, ledger: ContextLedger): { result: Record<string, unknown>; newAsk?: { kind: 'item'; id: string } | { kind: 'row'; id: string; label: string; actionVersion: number } }`.
    - It parses `args` with `TOOL_SCHEMAS[tool]` and throws zod's error on bad input.
    - `newAsk` tells `mcp.ts` when to add a watch or channel push, exactly where it does today.
  - The `requireActionShape` and `requireBlockedShape` checks move into the core.
  - `pending` and `board_get` add `by: <name>` to each item and row whose person isn't the caller's. They also add `answered_by: <name>` when `reply_by`, `annotation_by` or `handled_by` differs from the item's or row's person. The owner's name is `personName(db, null)`, which reads remote.json's `ownerName` through the people table (see Task 2.1). It falls back to "the owner".
- [ ] Write `test/inbox-tools.test.ts`:
  - `runInboxTool` with `person: 'p_f'` writes the friend's card.
  - `board_get` shows the owner's rows with `by: 'the owner'` to the friend.
  - A bad args shape throws.
- [ ] Move the code. Behaviour for `person: null` is byte-for-byte as before; the existing suites prove it.
- [ ] Run `npm run typecheck && npx vitest run test/mcp* test/inbox-tools.test.ts test/prstate.test.ts`. Expect PASS.
- [ ] Commit `mcp: one core for the question and plan tools`. Open PR 1 and get one review (subagent reviewer). Merge on green.

---

## PR 2: the hub takes the friend's calls (dormant until the owner turns them on)

Gets a security review of the new route before merge.

### Task 2.1: names, and the per-project switch, in remote.json

**Files:**
- Modify:
  - `src/viewer-remote.ts`: `parseGuests` and `RemoteGuest`.
  - `electron/remote-entry.cjs`: the reader `readableGuests`, the new setters, and `guestFact`.
  - `electron/remote-entry-ipc.cjs`: channels and argument checks.
  - `electron/setup-preload.cjs`: bridge.
  - `src/viewer.ts`: sync the `people` table on every re-read of remote.json.
- Test: extend `test/remote-guests.test.ts`, `test/remote-entry-ipc.test.ts` and `test/remote-entry-settings.test.ts`.

**Interfaces:**
- Produces, in remote.json:
  - guest entries gain `name` (1-40 characters, no control characters) and `agents` (a subset of that guest's `projects`);
  - the top level gains `ownerName` (same rule).
  - An invalid `name`, `agents` or `ownerName` is dropped, never the guest.
  - All entries with one login share the name and the switch: the setters write every entry with that login.
- Produces, controller methods:
  - `setGuestName(id, name)`
  - `setOwnerName(name)`
  - `setGuestAgents(id, project, on: boolean)`. It returns `{ ok: false, reason: 'old_sessions', count }` when turning on while any live session in that project (read through the loopback viewer's `/api/activity`) reports `server_version` below this build's `AGENT_INBOX_VERSION`. Then nothing older than this build can write to that project while the friend's agents are in it. It returns `{ ok: false, reason: 'no_name' }` until the guest has a name.
- Produces, `RemoteGuest`: gains `name: string | null` and `agents: string[]`.
- Produces, store: `setOwnerName(db, name: string | null)`. It keeps the owner's name in the `people` row with the reserved id `owner` and login `@owner`. `personName(db, null)` reads it.
- [ ] Write tests:
  - Each setter round-trips through the file.
  - Two entries with one login get one name.
  - `agents` outside `projects` is dropped.
  - A file written by 3.7.1 (no new fields) reads with `agents: []`.
  - `old_sessions` is refused with a live 3.7.1 session in garden.
- [ ] Implement, then run the touched suites. Expect PASS.
- [ ] Commit `remote: names, and the switch for a guest's agents`.

### Task 2.2: the guest route for tool calls

**Files:**
- Modify:
  - `src/viewer-remote.ts`: add `POST /api/shared/call`, `POST /api/shared/leave` and `GET /api/shared/asks` to `GUEST_ROUTES` only, never to `REMOTE_ROUTES`.
  - `src/viewer.ts`: add the two routes, served only by a scoped viewer.
  - `test/remote-routes.test.ts`: classify the two routes.
- Create: `src/shared-calls.ts` (viewer process only, not in `STDIO_GRAPH`).
- Test: `test/shared-calls.test.ts` (new).

**Interfaces:**
- Consumes: `runInboxTool` (1.4), `remoteGuestOf` (1.3), `RemoteGuest.agents` (2.1).
- Produces, `POST /api/shared/call`:
  - Body, exactly: `{ call: uuid, tool: SharedTool, project: string, args: object, caller: { stream, agent, session, repo, issue, issue_ref, head_repo } }`, at most 256 KiB.
  - Answer: `200 { ok: true, result }`, or `{ ok: false, reason, message }` with status 403 or 409.
  - Reasons: `not_shared`, `agents_off`, `limit`, `not_yours`, `bad_request`, `conflict`.
- Produces, `POST /api/shared/leave` with `{ project }`: resolves the person's open questions in that project with the outcome "No longer shared". It changes nothing else.
- Produces, `GET /api/shared/asks`: `{ asks: Array<{ key: string; answered: boolean }> }` for this guest's person.
  - Keys are `item:<id>` for open questions, and `row:<id>:<action_version>` for blocked rows.
  - It covers every project where `agents` is on.
- Produces, `/api/version` for a guest: `scope` gains:
  - `person`
  - `agents` (projects where this guest's agents are on)
  - `names: Record<string, string>` (person id to name, the owner's under the key `owner`)
- Rules, in `src/shared-calls.ts`:
  - `project` must be in `guest.agents`, else `agents_off`.
  - At most 60 writes and 120 reads a minute, and 50 open questions, for the person, else `limit`.
  - The same `call` id from the same person within 10 minutes returns the stored answer and runs nothing. Keep at most 500 call ids per person, in memory.
  - `repo` is kept only when an owner card or plan in that project already uses it. Otherwise it is set to NULL, and `issue`, `issue_ref` and `head_repo` are dropped too. An explicit `issue` argument in any other repository is refused with `bad_request` and the sentence "Issue links in a shared project must use a repository the project already uses."
  - `repo_root` is always NULL.
  - A thrown `NotYoursError` gives `not_yours` with its message. A zod error gives `bad_request` with the first issue's path and message, never echoing input.
- [ ] Write tests through `startRemoteEntry` with a scoped viewer and a guest pairing:
  - Agents off gives `agents_off`.
  - Turned on, a `flag` is saved with the guest's person, and a repeat call with the same id returns the same id and saves no second card.
  - The 61st call in a minute gives `limit`.
  - A foreign repo is dropped and a foreign `issue` is refused.
  - `board_upsert` that omits the owner's rows leaves them.
  - `/api/shared/asks` lists the friend's open question and flips `answered` after the owner replies.
  - The owner's own paired device gets a 403 on both routes.
- [ ] Run them. Expect FAIL. Implement. Expect PASS.
- [ ] Commit `remote: the friend's agents' calls, behind the switch`.

### Task 2.3: the friend's paths and repositories on the owner's Mac

**Files:**
- Modify:
  - `src/store.ts`: `listSharedCandidates`, `listIssueEntities` and `listSourceLinks` skip rows whose `person` is not NULL unless their repo passed Task 2.2's rule.
  - `src/remote-file.ts`: the `linked` lookup ignores cards with a person.
  - `public/source.js`, or wherever the page links file paths: no link for a card whose `person` is not null.
- Test: extend `test/shared-location*.test.ts`, `test/remote-file*.test.ts` and `test/dom/ux-ask.test.ts`.

- [ ] Tests:
  - A friend's card naming `/Users/owner/.ssh/id_ed25519` is not copied, not served by the file route, and drawn as plain text.
  - A friend's card in an owner repo still gets its issue chip.
- [ ] Implement, run, commit `shared: the friend's cards never open, copy or look up the owner's files`.
- [ ] Open PR 2. Get a security review (subagent, top-tier model) focused on `src/shared-calls.ts` and the gate. Merge on green.

---

## PR 3: the friend's Mac sends its agents' calls (dormant until a project joins)

Gets a security review of the socket before merge.

### Task 3.1: the app's socket for its own agents

**Files:**
- Create:
  - `electron/shared-socket.cjs`: the server, started from `main.cjs` beside `startRemoteConnect`, on macOS only.
  - `src/shared-local.ts`: the store functions Electron main loads from `dist/`, as it does `relay-ops`.
- Modify: `src/store.ts`, to add the tables `joined_projects(project TEXT PRIMARY KEY, hub TEXT NOT NULL, hub_label TEXT NOT NULL, hub_project TEXT NOT NULL, joined_at TEXT NOT NULL)` and `shared_asks(key TEXT PRIMARY KEY, project TEXT NOT NULL, session TEXT NOT NULL, asked_at TEXT NOT NULL, answered_at TEXT, seen_at TEXT, closed_at TEXT)`.
- Test: `test/shared-socket.test.ts` (new).

**Interfaces:**
- Produces:
  - The socket is `join(dirname(dbPath), 'shared.sock')`.
  - The folder must be owned by this user with no group or other write bits.
  - The socket is created with mode 0600. A stale socket file that is this user's is replaced.
  - If the path is 104 bytes or longer, the server doesn't start and logs one fixed line.
- Protocol: one JSON line per connection, in and out, at most 256 KiB each way, 25 s total. The request is `{ call, tool, project, args, caller }` with the local project. The app:
  1. looks up `joined_projects`;
  2. refuses with `{ ok: false, reason: 'not_joined' }`, or with `hub_not_connected` when that hub isn't the active, online one;
  3. posts to `/api/shared/call` with `hubFetch` and `timeoutMs: 20_000`, swapping in the hub project;
  4. on a network error, sends once more with the same `call` id;
  5. answers `{ ok: false, reason: 'unreachable', message }` when both fail;
  6. answers `{ ok: false, reason: 'refused', message }` for a bare 403 from the gate. That message says the other Mac may need a newer Agent Inbox, or no longer shares the project.
  The message says the call may or may not have reached the other Mac, and to read with `pending` or `board_get` before trying again.
- Produces, `src/shared-local.ts`: `joinProject(db, project, hub, hubLabel, hubProject)`, `leaveProject(db, project)`, `leaveHub(db, hub)`, `joinedProject(db, project)`, `recordSharedAsk`, `markSharedAsks(db, hub, asks)`, `takeAnsweredShared(db, project)`.
- [ ] Write tests:
  - Start the server on a temp socket with a fake `hubFetch`.
  - A joined call is forwarded with the hub project.
  - A not-joined call is refused.
  - A first network error is retried once with the same call id.
  - Two failures give `unreachable`.
  - A 300 KiB line is refused.
  - A socket with group bits is refused at start.
- [ ] Implement, run, commit `app: a socket for this Mac's agents to reach a shared project`.

### Task 3.2: the agents' tools in a joined project

**Files:**
- Create: `src/shared-client.ts` (`node:net` only; add it to `STDIO_GRAPH`).
- Modify:
  - `src/mcp.ts`: route the nine tools for a joined project; `whoami` reports `shared_with: <hub label>`.
  - `src/watch.ts` and `src/watch-cli.ts`: a `--shared <key> <db>` mode.
  - `src/hook.ts`: `unpickedResponses` and `cmdWatch` count `shared_asks` that are answered and unseen.
- Test: `test/mcp-shared.test.ts` (new), and extend `test/hook*.test.ts` and `test/watch*.test.ts`.

**Interfaces:**
- Consumes: `runInboxTool` and `TOOL_SCHEMAS` (1.4), the socket (3.1).
- Produces: `callShared(socketPath, request): Promise<{ ok: true; result } | { ok: false; reason; message }>`, with a 25 s limit.
- Behaviour:
  - When `joinedProject(db, s.project)` is set, the tool validates its args with `TOOL_SCHEMAS`, then calls `callShared`.
  - A refusal or failure becomes a tool error whose text is the hub's or app's `message`. Nothing is written locally.
  - `resolve` and `answer` act locally when the id is in the local database, and on the hub otherwise.
  - `pending` returns the local items, messages and requests, plus the hub's items and rows. If the hub can't be reached, it adds `shared_error: <message>` instead.
  - Hub items delivered by `pending` mark their `shared_asks` rows seen.
  - A new hub question, or a new blocked row, records a `shared_asks` row. Copilot and opencode get the watch contract for `--shared <key>`.
- [ ] Write tests with a fake socket server:
  - A joined `flag` goes to the socket and nothing is written to the local `items` table.
  - Socket missing gives a tool error saying the Agent Inbox app must be open, and nothing is saved.
  - `pending` merges both sources.
  - The Stop hook blocks when a `shared_asks` row is answered and unseen.
  - `watch-cli --shared` exits 0 on answered, and exits closed on closed.
- [ ] Implement, run `npm test`, commit `mcp: a joined project's questions and plans live on the owner's Mac`.

### Task 3.3: the app keeps the wake mirror current

**Files:**
- Create: `electron/shared-asks-watch.cjs`.
- Modify: `electron/main.cjs`, to wire it beside `syncHubAttention`.
- Test: `test/shared-asks-watch.test.ts` (new).

**Interfaces:**
- Behaviour:
  - While there is at least one open `shared_asks` row for the active hub, and the connection is online, it polls `GET /api/shared/asks` with `createPacedPoll`, every 5 s and slower after failures. This poll doesn't depend on the hub view being shown.
  - It marks rows answered, and marks closed the rows the hub no longer lists.
  - When the friend leaves a project, the app posts `/api/shared/leave` for it, then `leaveProject`. When the friend disconnects or removes the hub, `leaveHub` drops that hub's joins and closes its open `shared_asks` as no longer shared.
- [ ] Tests:
  - With a fake fetch, answered gets marked, missing gets closed, and nothing is polled with no open asks.
  - Offline gets backoff.
- [ ] Implement, run, commit `app: wake this Mac's agents when the shared project answers`.
- [ ] Open PR 3. Get a security review (top-tier model) of `electron/shared-socket.cjs` and `src/shared-client.ts`. Merge on green.

---

## PR 4: the screens (REVIEW FIRST: real pictures before merge)

### Task 4.1: whose card, whose step, who answered

**Files:**
- Modify:
  - `public/rowview.js`: `rowModel` sets `m.person`.
  - `public/app.js`: `needsRowEl`, `cardDetailsHtml`, the step rows in `boardEl`, `panelAskEl`, `answerEl`, `rowAnswerEl`, and the Find origin line.
  - `public/style.css`.
- Test: extend `test/dom/ux-home.test.ts`, `ux-plans.test.ts`, `ux-ask.test.ts` and `guest-controls.test.ts`.

**Behaviour, as `1-plan.png` draws it:**
- Each step shows its person in bold before the agent: "Friend · Claude Code", or "You · Claude Code". The plan's meta line adds "shared with Friend" when the plan has another person's steps.
- On the friend's page (a guest with `scope.person`), "You" means them and the owner's name means the owner.
- The person goes in the existing `.row-note` cell area. Don't add a sixth column, because the five-column colgroup is pinned.
- An approval that isn't yours shows its options as plain text, with "Waiting for Friend to approve", and no buttons or text box.
- An answer by someone else shows "Friend answered" above it.
- Cards with a person show no session state ("live" or "session ended").
- [ ] Tests:
  - The owner's page draws "Friend · Claude Code" on the friend's step.
  - The friend's approval has no `.option` button on the owner's page.
  - The guest page draws "You" on their own step.
- [ ] Implement, run the dom suites, commit.

### Task 4.2: Settings on each Mac

**Files:**
- Modify:
  - `public/remote-settings.js` and `public/remote-words.js`: the owner's Macs group.
  - `public/connect-settings.js`: the friend's connected hub.
  - `test/dom/settings-group-words.test.ts`: the pinned words.
- Test: extend `test/dom/settings-remote.test.ts` and `test/dom/settings-connect.test.ts`.

**Behaviour (the three undrawn parts; the pictures are what he approves):**
- **Owner, Settings → Macs:**
  - one "Your name" field, shown while any guest is paired;
  - each guest gets a "Name" field;
  - each shared project gets a switch, "Let Friend's agents work in garden". It starts off, and is disabled until the guest has a name.
  - A refusal shows its reason in words. `old_sessions`: "2 sessions in garden run an older Agent Inbox. Restart them first."
- **Friend, Settings → the connected Mac:**
  - each project where `scope.agents` is on gets a choice: "Your project that joins it". It suggests the local project with the same name or GitHub repository, and starts off.
  - Joining calls `joinProject` through new IPC.
  - A hub whose `/api/version` has no `scope.agents` shows: "Update Agent Inbox on {hub} to let your agents join."
  - Below it: "Your agents' questions and plans in this project go to {owner}'s Mac. It must be on, and this app open."
- [ ] Tests for each control's save path and its words.
- [ ] Implement, run, commit.

### Task 4.3: notifications go to the asker's person

**Files:**
- Modify:
  - `electron/attention-watch.cjs`, or the predicate in `public/attention.js` that it uses.
  - `electron/reply-watch.cjs`: no approval buttons for an ask that isn't this Mac's person's.
- Test: extend `test/attention-watch.test.ts` and `test/reply-watch.test.ts`.

**Behaviour:**
- The owner's Mac notifies only for asks with `person` NULL.
- A guest Mac notifies for its own person's asks. It also notifies for the owner's asks in projects where its agents are off, which is today's behaviour for guests who only read and answer.
- [ ] Tests, implement, run, commit.

### Task 4.4: pictures, his review, release

- [ ] Run two real apps on this Mac (two temp homes, the guest pairing through the dev harness the share-one-project proof used). Drive them with real input events (`sendInputEvent`), not `element.click()`. Capture at 1440 and 390 wide, light and dark:
  1. the owner's plan with both people's steps;
  2. the friend's approval on the owner's Mac;
  3. "Friend answered";
  4. Settings → Macs with names and the switch;
  5. the friend's join choice;
  6. the old-sessions refusal.
- [ ] Send the pictures through his Inbox row "Shared project: both people's agents in one place" (blocked, approval). Merge PR 4 only after his yes.
- [ ] Release 3.8.0 with the gate script. Then ask him for the two-Mac try with the friend, the "Done when" list for release 1:
  - an agent on each Mac adds steps to one plan, and each is refused on the other's steps;
  - each answers the other's question and the right agent wakes;
  - neither can answer the other's approval;
  - with the owner's Mac off, the friend's agent is told and nothing is saved;
  - with the switch off, the friend's agent is refused at once.
