# Shared project, release 2: asking for a step, and auto-accept — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One person's agent asks the other person's agent to take a step of a shared plan. The other person accepts or declines, or auto-accept does it for someone they trust. The two agents can ask back and answer, either person can stop it, and every request is a real A2A 1.0 task.

**Architecture:**
- The owner's Mac keeps every request, as A2A tasks in two new tables beside the plan. For each shared project it serves the two A2A agents the spec names: "the owner's agents" and "the friend's agents".
- The friend's app is the A2A client of "the owner's agents", over the guest entry. It sends, follows, answers and withdraws its agents' requests.
- The owner's own agents write their requests directly, through a new `step_request` tool, because the stdio server may not use the network. Those requests are tasks of "the friend's agents", and that agent serves them on the loopback app and to the owner's own devices.
- Requests addressed to the friend's agents are collected by the friend's app through worker routes, then handed to a running session on the friend's Mac.
- A session gets a request the way it gets a message: at the end of its turn, or through a wake while it is idle.
- Auto-accept is decided at pickup, on the receiving person's own Mac, from a permission mode that Claude Code reported for that very call.
- One build-time switch keeps all of it off until the screens PR turns it on.

**Tech stack:** TypeScript (Node 24, better-sqlite3, zod, Hono), Electron main in CommonJS, vitest, happy-dom tests for the page.

**Spec:** `docs/superpowers/specs/2026-12-10-shared-project-design.md`, approved 2026-12-11. The sections that matter here are "A request", "Who says yes", "Real A2A", "Keeping it safe", "Order" items 2 and 3, and "Done when". Read them, and look at the spec's five pictures, before starting any task.

**Builds on release 1:** `docs/superpowers/plans/2026-12-11-shared-project-release-1.md`. PRs 1 to 3b are on main. PR 4 (the screens) is on `feat/shared-project-4` and must merge first. This plan uses release 1's real names:
- `src/inbox-tools.ts`: `runInboxTool`, `ToolCaller`, `TOOL_SCHEMAS`.
- `src/shared-calls.ts`: `sharedCallRoutes`, `guestScope`, `SharedGuest`.
- `src/shared-client.ts`: `callShared`, `SHARED_ASK_KEY`.
- `src/shared-local.ts`: `joinedProject`, `recordSharedAsk`, `answeredSharedAsks`, `leaveHub`.
- `electron/shared-socket.cjs` and `electron/shared-asks-watch.cjs`.
- `src/viewer-remote.ts`: `remoteGuestOf`, `syncPeople`, `GUEST_ROUTES`, `REMOTE_ROUTES`.
- `src/viewer.ts`: `answererOf`.
- `src/store.ts`: `upsertPerson`, `personName`, `notYours`, `NotYoursError`, and the reserved person id `owner`.

An independent review of the first draft is folded in. Its findings are named where they changed a task: I1 to I8, and M1 to M18.

## Decisions

### The owner's answers (owner, 2026-12-14)

1. **One release.** Requests and auto-accept ship in one app release, built in the spec's order: requests in PRs 1 to 4, auto-accept in PR 5, and one screens PR, PR 6.
   - PR 5 stays separable. If its security review finds a blocker that two fix rounds don't settle, requests ship alone. Auto-accept then stays behind its own part of the build switch (Task 1.1); its code is not reverted.
   - PR 5 changes the installed hooks on both Macs, so the friend has to run the installer's dry run and apply it too. The release notes and the two-Mac try both say so.
2. **A2A on the wire between the two Macs.**
   - The friend's app speaks A2A to "the owner's agents".
   - The owner's own agents write their requests directly, in the same process, because the stdio server may not use the network.
3. **No session on the plan: the first one to check in takes it.** When no running session of the other person last worked on the plan, the first of that person's running sessions in the project to check in takes the request. From then on it counts as that plan's session, and the Needs-you card says the request is waiting for a session.
4. **The friend's auto-accept switch is drawn in picture 4's words.** It sits in the friend's Settings, under that project's join choice: "Auto-accept requests in garden. {Owner}'s agents can start work on this Mac before you see what they asked." He approves it from PR 6's pictures. PR 6's Screens list also confirms that the switch's words carry the spec's point that permission checks are what stop a command.

### Both A2A agents are served (coordinator's ruling)

The owner's Mac serves both agents the approved spec names, for each shared project:
- **"The owner's agents"** take the friend's requests. They are served on the guest entry, to the friend's app.
- **"The friend's agents"** take the owner's requests. They use the same handler and are served on the loopback app and through `REMOTE_ROUTES` to the owner's own devices.

The owner's own agents still write their requests directly, as answer 2 says, so the two paths produce the same records. Any A2A client on the owner's Mac can follow those requests with `GetTask`, `ListTasks` and `CancelTask`, or send one with `SendMessage`. That keeps the spec's "Real A2A" paragraph true without changing it.

## Planner's calls

Minor choices made in this plan. Each one is marked "(planner's call)" where it is used.

**Names**
- The tool is `step_request`, because "request" and "hand-off" are taken.
- On the hub, the tables are `step_requests`, `step_request_turns`, `plan_sessions` and `person_projects`. The friend's mirror table is `shared_requests`.
- The build switch is `STEP_REQUESTS` in `src/version.ts`.

**Routing**
- A2A routes by `tenant` (I1). Each project gets an opaque tenant key: the first 16 hex characters of SHA-256 over the project name. Every agent sits at a fixed path, and its card's interface carries the tenant. A request's `tenant` must equal it, as the proto requires ("Must match the `tenant` value from the selected `AgentInterface`").
- A request's A2A `contextId` is its plan's board id, so all requests about one plan share a context (§3.4.1).

**Request life**
- A step is done only through the plan. When the receiver's agent sets the step `done`, the request becomes `COMPLETED`. The tool has no "done" action, so a plan and a task never disagree.
- The asker's message to a task is taken only in `INPUT_REQUIRED`. Every other non-terminal state answers `-32004` (§3.3.3 makes taking it a MAY).
- An agent picks up a request at its first `pending()` after the request is accepted, and the request then stays in that session's `pending()` while it runs. A question back keeps coming back to the asker until it is answered. Outcomes and Stop notices are handed over once and stamped.
- A question back goes to the session that asked. If that session has ended, it goes to a running session of the same person that worked on the plan. Requests sent by an A2A client on the owner's Mac (session `a2a`, agent "A2A client") always use that fallback.
- After a Decline, "the same request" means the same step and the same words, compared after trimming, collapsing whitespace and lowercasing.
- A request, and each turn of the exchange, is 1 to 1000 characters with no control characters except newline and tab. A request holds at most 40 turns.
- A session that ended is noticed on read, with no new timer. When an open request to the owner exists, a read first settles the owner's ended sessions to `FAILED`. The friend's app reports its own sessions' ends.
- While the friend's Mac is offline, a request its agent runs stays `WORKING`. Either person can still Stop it, and the friend's agent learns of the Stop when the app is back.

**The step**
- A step that changes hands gets its `board_rows.person` set to whoever holds it, plus two new columns:
  - `asked_by`: the asker's person key (`owner` or a person id), or NULL when nobody asked.
  - `held_agent`: the receiving agent's name.

**Who sees what**
- Requests are listed only to their two people and to the owner. A third, read-only guest sees a moved step's "asked by" but not the request's words, and can't press Stop (M6).

**Auto-accept**
- The mode is recorded by a new synchronous `PreToolUse` hook matched to Agent Inbox's `pending` tool. Each record is a one-shot token, and auto-accept needs that token (I6).
- On the friend's side, the auto-accept switch belongs to each Mac (M14). A friend with two Macs sets it on each, and Settings says "on this Mac".

## Blocking `SendMessage` (planner's call, kept)

A blocking send has `configuration.returnImmediately` unset or `false`. It is refused with `-32004` UnsupportedOperationError, using the words "Send with configuration.returnImmediately: true; follow the task with GetTask."

Why waiting is not an option:
- §3.2.2 says a blocking send "MUST wait until the task reaches a terminal state … or an interrupted state". A request can wait days for a person, and then hours while it runs.
- Returning a `SUBMITTED` task would break that MUST.
- `AUTH_REQUIRED` doesn't fit either. §7.6 uses it to hand authorisation to the *client*, and here the yes belongs to the server's own person.

Why the refusal is allowed: §3.3.2's table defines UnsupportedOperationError as "The requested operation or a specific aspect of it is not supported by this server agent implementation."

The spec also contradicts itself on this point. §3.1.1 says "The operation MUST return immediately with either task information or response message", while §3.2.2 makes waiting the default. The conformance page says both things in one sentence.

The friend's app always sends `returnImmediately: true`. Each card's `description`, and its skill's, says to send it, because no capability flag can say so (M1).

## Where release 1's code and the spec differ

These shape the tasks below. None of them blocks the plan.

1. **Steps belong to a person, not to a person and an agent.**
   - The spec says "A step belongs to the person and agent that added it".
   - Release 1 enforces only `board_rows.person`, and its own plan says two sessions of one person share steps.
   - This plan moves steps between people, and shows the agent from `held_agent`.
2. **The session behind a step isn't recorded.**
   - The spec says the owner's app records "the person, agent and session behind every card, plan and step".
   - The code keeps one session per card and one per plan (`boards.session`), and only the plan's own person restamps it.
   - Routing needs each person's last session on each plan, so Task 1.1 adds `plan_sessions`.
3. **The hub can't see the friend's sessions.**
   - The hub stores them as `<person>/<session>`, with no presence or liveness.
   - So which of the friend's sessions is running, busy or idle is decided on the friend's Mac (Task 4.2).
4. **The switches live only in remote.json.**
   - Release 1 reads a guest's `agents` setting in the gate's memory, which the stdio server can't read.
   - Task 1.1 copies it into `person_projects` through `syncPeople`. Task 1.2 cancels requests there when the setting goes off (I3).
5. **A project name can't go in a URL.**
   - Project names may hold spaces, `/`, `%` and non-ASCII characters.
   - The gate refuses `%`, `//` and `#` (`pathFormOk`), and a route parameter matches exactly one segment.
   - Release 1 already carries the project in the body. Release 2 routes by `tenant` (I1).
6. **There is no A2A in the shared project yet.**
   - The local agents' A2A code lives in `packages/mesh`, a separate package that `src/` doesn't import. `docs/a2a-conformance.md` says those agents don't do multi-turn.
   - This release adds the hub's two agents, with multi-turn, in `src/`. It ports the few pure helpers it needs, with a parity test against `packages/mesh/src/a2a-rpc.ts`.
   - The mesh agents keep refusing multi-turn.
7. **The rate limiter is private.** `stateOf` and `PersonState` in `src/shared-calls.ts` aren't exported. Task 3.1 exports one `spendCall` (M7).
8. **The hook table lives in three places.**
   - `src/hook.ts` (`hooksSettingsBlock`).
   - `scripts/install-hooks.sh` (the jq copy).
   - `scripts/runtime-config.mjs`, which is the packaged app's real install path. Task 5.1 changes all three (I5).
9. **A2A version label.** The spec source at tag `v1.0.1`, released 2026-05-28, still says "Latest Released Version 1.0.0" in its header, and so does the website. Cite the tag.

## Global constraints

**Off until PR 6**
- `STEP_REQUESTS` is `false` until PR 6. While it is off:
  - the tool isn't registered, and `pending()` has no `step_requests` key;
  - `/api/version` has no `scope.requests`;
  - every route this plan adds answers 404;
  - the friend's request watch doesn't start;
  - the installer emits no new hook entry.
- Each PR tests both states.

**Network**
- Everything stays inside Tailscale, on the existing remote entry (`src/viewer-remote.ts`). There is no new listener reachable from the network.
- The stdio server keeps to `node:net` on the local socket.

**The friend's agents**
- Nothing runs unless the friend's agents are on in that project (release 1's switch).
- Turning the switch off, removing the guest (both seen through `syncPeople`), or the friend leaving cancels every waiting and running request, and the steps go back to their askers.

**Who decides**
- Only the receiving person's own Mac decides a request.
- A request to the owner's agents is decided only on the loopback app and the owner's paired devices (`REMOTE_ROUTES`), never on a `GUEST_ROUTES` route.
- A request to the friend's agents is decided only through the guest routes, as that friend.
- The local socket can never decide one.

**Auto-accept**
- It needs both the switch and a Claude Code mode token recorded by the `PreToolUse` hook of the very `pending` call that picks the request up.
- `default`, `plan` and `auto` count as on.
- Everything else waits for the person: `acceptEdits`, `dontAsk`, `bypassPermissions`, any other or missing value, an event from a subagent, a missing token, Copilot CLI and opencode.

**The friend's words**
- A request is never a message. It arrives in its own `pending()` section, marked as from the other person's agent.
- A request's text and every turn of its exchange are the friend's words, so they follow release 1's rule for the friend's cards on the owner's Mac: no file links, no Google Drive copies, and no GitHub lookups outside the owner's own repositories (I7).

**Limits**
- One request runs at a time for each receiving person in a project. The rest wait their turn, accepted or not.
- Each guest may have at most 20 waiting requests (the spec's "Limits").
- Calls count against release 1's 60 writes and 120 reads a minute.

**A2A**
- Version 1.0 over JSON-RPC 2.0 (§9). Streaming and push notifications are not supported, and the cards say so.

**Public repository and test safety**
- Fixtures are studio, laptop, owner@example.com, friend@example.com, "Friend" and the project "garden". Use they/them.
- Tests keep state in a temp directory: `AGENT_INBOX_DB` under `mkdtemp(join(tmpdir(), 'ai-'))`, so the socket path stays under 104 bytes. Never touch `~/.agent-inbox`.
- Never use `rm`, `bash -c`, `sh -c`, `pkill`, `killall`, or `kill` by pattern.
- Every new module the stdio server imports goes into `STDIO_GRAPH` in `test/prstate.test.ts`.

**Before each PR:** run `npm run typecheck` and `npm test`, and run the unslop-code skill on the touched files.

## Review focus

1. **A request whose step is changed mid-flight by an older agent or the other person's agent.** A whole-plan write by the asker's own session must not pull back a step that changed hands. Task 1.2 pins it.
2. **Two sessions of the receiving person pick up at once.** Exactly one gets the request, and the other sees nothing. Task 2.1 pins it with two interleaved pickups.
3. **The friend's agent tries to accept its own request,** through the socket or by posting `auto: true` itself. It is refused. Tasks 4.1 and 5.3 pin it.
4. **Someone presses Stop while the receiver's turn is running.**
   - The step goes back to the asker at once.
   - The receiver's later `board_row` call on it is refused, because the step is no longer its own.
   - The receiver's next `pending()` says the request was stopped.
   - Task 2.2 pins it.
5. **A retry after a lost answer.** The friend's app sends `SendMessage` again with the same `messageId`. That must not make a second task or a second turn, and must never answer another caller's task. Task 3.1 pins it.

---

## PR 1: requests on the hub (store and tool, off)

Merges on proof. `STEP_REQUESTS` stays off.

### Task 1.1: the build switch, the request tables, the people's switches, and each person's last session on a plan

**Files:**
- Modify:
  - `src/version.ts` (`STEP_REQUESTS`).
  - `src/store.ts` (`runMigrations`, plus `upsertBoard`, `updateBoardRow` and `advanceBoardRow`, which record `plan_sessions`).
  - `src/viewer-remote.ts` (`syncPeople` calls `syncPersonProjects`).
- Create: `src/step-store.ts`. It holds the request functions and types. Their SQL stays in `src/store.ts`, per the invariant "no raw SQL outside store.ts".
- Test: `test/step-store.test.ts` (new).

**Interfaces:**

The switch:
- `export const STEP_REQUESTS: boolean = false` in `src/version.ts`.
- Tests that need it on take an injected flag, which every consumer accepts as an option. They never edit the constant.

Tables, all created with `CREATE TABLE IF NOT EXISTS` before `migrateSnapshotDomains`:
- **`step_requests`**:
  - Columns: `id TEXT PRIMARY KEY, project TEXT NOT NULL, board_id TEXT NOT NULL, row_id TEXT NOT NULL, label TEXT NOT NULL, from_person TEXT NOT NULL, to_person TEXT NOT NULL, from_session TEXT NOT NULL, from_agent TEXT NOT NULL, to_session TEXT, to_agent TEXT, state TEXT NOT NULL, text TEXT NOT NULL, fingerprint TEXT NOT NULL, accepted_by TEXT, auto_wait TEXT, stopped_by TEXT, created_at TEXT NOT NULL, status_at TEXT NOT NULL, accepted_at TEXT, picked_at TEXT, ended_at TEXT, revision INTEGER NOT NULL DEFAULT 1`.
  - `id` is the A2A task id.
  - Person keys are `owner` or a person id, never NULL.
  - `state` is one of `submitted`, `working`, `input_required`, `completed`, `rejected`, `canceled` or `failed`.
  - Indexes: one on `(project, to_person, state)`, and a partial unique index on `row_id` where `state IN ('submitted','working','input_required')`, so a step has at most one open request.
- **`step_request_turns`** (M3):
  - Columns: `seq INTEGER PRIMARY KEY AUTOINCREMENT, request_id TEXT NOT NULL, message_id TEXT NOT NULL, person TEXT NOT NULL, role TEXT NOT NULL, agent TEXT NOT NULL, session TEXT NOT NULL, text TEXT NOT NULL, at TEXT NOT NULL, handed_at TEXT`, with `UNIQUE(person, message_id)`.
  - The asker's turns are `user`. The receiver's turns are `agent`, and the hub makes their `message_id`.
- **`plan_sessions`**: `board_id TEXT NOT NULL, person TEXT NOT NULL, session TEXT NOT NULL, agent TEXT NOT NULL, at TEXT NOT NULL`, with `PRIMARY KEY(board_id, person)`.
- **`person_projects`** (M18): `person TEXT NOT NULL, project TEXT NOT NULL, agents INTEGER NOT NULL, auto_accept INTEGER NOT NULL DEFAULT 0, left_at TEXT`, with `PRIMARY KEY(person, project)`.
- **New columns:**
  - `board_rows.asked_by TEXT` and `board_rows.held_agent TEXT`.
  - `people.takes_requests_at TEXT`: the first time that friend's app polled for requests, which proves its version.

Functions:
- `personKey(person: string | null): string`. NULL becomes `owner`.
- `projectTenant(project: string): string`: the first 16 lowercase hex characters of SHA-256 over the UTF-8 project name.
- `notePlanSession(db, boardId, person: string | null, session, agent): void`. The plan writes call it in their own transaction.
- `syncPersonProjects(db, setting: RemoteSetting): void`. It replaces every guest person's rows from `agents` (and from `autoAccept` once Task 5.2 adds it). `syncPeople` calls it.
- `otherPeople(db, project, person: string | null): string[]`: the other person keys whose agents are on in the project and who haven't left it. From the friend's side, that is `['owner']`.

Steps:
- [ ] Write the tests:
  - Migrating an old database adds empty tables.
  - A friend's `board_upsert` through `runInboxTool` writes a `plan_sessions` row with the prefixed session. The owner's write writes the `owner` row.
  - `syncPeople` with `agents: ['garden']` gives `otherPeople(db, 'garden', null)` = `['p_…']`. Off gives `[]`.
  - Two open requests on one row violate the unique index.
  - `projectTenant('my garden/web')` is 16 hex characters and stable.
- [ ] Run `npx vitest run test/step-store.test.ts`. Expect FAIL.
- [ ] Implement. Snapshot triggers are generated from `pragma_table_info`, so the new `board_rows` columns are watched without changes. Add the `step_requests` domain as a whole-table domain, like `session_messages`, and list it in `AWAITING_ROUTE` in `test/snapshot-domains.test.ts` until PR 3b adds its route.
- [ ] Run `npx vitest run test/step-store.test.ts test/store*.test.ts test/snapshot-domains.test.ts`. Expect PASS.
- [ ] Commit `store: requests between people's agents, and each person's last session on a plan (off)`.

### Task 1.2: a request's life, and the step that follows it

**Files:**
- Modify: `src/store.ts`, `src/step-store.ts`.
- Test: `test/step-life.test.ts` (new).

**Interfaces:**
- Consumes: Task 1.1.
- Produces, in `src/step-store.ts`. Each function runs as one `.immediate()` transaction and returns `{ ok: true, request: StepRequest } | { ok: false, reason: StepRefusal }`.

**`askStep(db, { project, title, label, from: string | null, session, agent, text, messageId }): …`**

It refuses with:

| Reason | When |
|---|---|
| `not_found` | No such plan or step. |
| `not_yours` | The step's person isn't the asker's. |
| `no_one_to_ask` | `otherPeople` is empty. |
| `many_people` | `otherPeople` has more than one person (planner's call). |
| `open_already` | The step already has an open request. |
| `declined_before` | The same fingerprint was declined on this step. |
| `limit` | The asker is a guest with 20 waiting. |
| `too_old` | The receiver is a friend whose `takes_requests_at` is NULL. |

**`decideStep(db, id, decision: 'accept' | 'decline', by: string | null): …`**
- Only when `personKey(by)` is the request's `to_person` and the state is `submitted`.
- Decline makes the request `rejected`, records the fingerprint, and ends it.
- Accept stamps `accepted_at` and `accepted_by = 'person'`.

**`pickUpStep(db, { project, person: string | null, session, agent, id?: string, auto?: true }): { ok: true; request: StepRequest | null } | { ok: false; reason: 'not_next' | 'not_accepted' | 'busy' }`** (I4)
- If this session already runs a request, it returns that request.
- Without `id`, it takes the head of the person's queue in the project. The head is the oldest accepted request; with `auto`, it is the oldest submitted or accepted one. It takes it only when nothing of that person runs in the project.
- With `id`, it takes exactly that request, and only if that request is the head. Otherwise it answers `not_next`.
- Without `auto`, a request that isn't accepted answers `not_accepted`. With `auto`, a submitted request is accepted with `accepted_by = 'auto'` in the same transaction.
- If something of the person already runs, it answers `busy`.
- On success it sets the state to `working`, sets `to_session` and `to_agent`, and moves the step:
  - `person` becomes the receiver's;
  - `asked_by` becomes the asker's key;
  - `held_agent` becomes the receiving agent.
- It also records `plan_sessions` for the receiver.

**The exchange and the ends**
- `askBack(db, id, by, session, agent, text)`: from the receiver's session; moves `working` to `input_required`.
- `answerBack(db, id, by, session, agent, text, messageId)`: from the asker's person; moves `input_required` to `working`.
- `refuseStep(db, id, by, session, text, messageId)`: from the receiver; moves `working` or `input_required` to `rejected`. A repeat with the same `messageId` answers the request as it is (M8).
- `stopStep(db, id, by: string | null, how: 'stop' | 'withdraw')`:
  - `stop` is allowed for the request's two people; `withdraw` for the asker only.
  - Any open state goes to `canceled`, with `stopped_by` set.
  - A repeat on a request that is already canceled answers it as it is.
- `failStep(db, id, why: 'session_ended')`: an open request goes to `failed`.
- `cancelPersonSteps(db, person, project: string | null): number`: cancels both directions.
- `settleEndedSessions(db): number`:
  - First, without a write lock, it reads whether any `working` or `input_required` request to `owner` exists (M9).
  - If one does, it fails every such request whose `to_session` is no longer live, by `requests.md`'s rule: not ended, refreshed within `PRESENCE_STALE_MINUTES`, and its `server_pid` still running.

**Returning the step**
- Every end except `completed` gives the step back: `person` returns to the asker, and `asked_by` and `held_agent` are cleared.

**Triggers** (M11). Each has a fixed name, because `IF NOT EXISTS` keeps an old definition:
- `step_request_done`, on `board_rows`: when a step's `status` becomes `done`, its open request becomes `completed`, and the step stays with the receiver.
- `step_request_step_gone`, on `board_rows` delete: the step's open request becomes `canceled`.
- `step_request_plan_archived`, on `boards` when `status` becomes archived: that plan's open requests become `canceled`, and their steps go back.

**Leaving and switching off**
- `syncPersonProjects` (Task 1.1) compares the person's old rows with the new setting (I3). In the same transaction it calls `cancelPersonSteps` for:
  - every project whose `agents` went from on to off;
  - every person no longer among `setting.guests`.
- Release 1's `/api/shared/leave` calls `cancelPersonSteps` and sets `person_projects.left_at`. The friend's next poll of `GET /api/shared/requests` for that project clears it (Task 3.3).

Steps:
- [ ] Write the tests, one per row of the spec's table:
  - Ask: `submitted`, and the step is still the asker's.
  - Accept, then pick up: `working`, and the step is now the receiver's, with `asked_by` set.
  - Ask back: `input_required`. Answer: `working`.
  - The step is set done: `completed`, and the step stays.
  - Decline: `rejected`, and the step comes back. The same words then give `declined_before`; changed words pass.
  - Stop or withdraw: `canceled`, and the step comes back.
  - The step is deleted: `canceled`.
  - The plan is archived: `canceled`.
  - The receiver's session ended (`settleEndedSessions` with a dead pid): `failed`, and the step comes back.
- [ ] Write these tests too:
  - Two accepted requests for the same person and project: the second waits until the first ends.
  - Two `pickUpStep` calls from different sessions get one request between them.
  - `pickUpStep` with the id of the second request answers `not_next`.
  - `pickUpStep` with a submitted id and no `auto` answers `not_accepted`.
  - `decideStep` by the asker is refused.
  - The asker's whole-plan write that omits the moved step keeps it.
  - Rewriting remote.json without `garden` in `agents`, then `syncPeople`, cancels both directions and gives the steps back.
  - A guest removed from remote.json has the same effect.
- [ ] Run `npx vitest run test/step-life.test.ts`. Expect FAIL.
- [ ] Implement.
- [ ] Run `npx vitest run test/step-life.test.ts test/store-ownership.test.ts`. Expect PASS.
- [ ] Commit `store: a request's life; the step goes where the request goes`.

### Task 1.3: the `step_request` tool

**Files:**
- Create: `src/step-tool.ts`. Add it to `STDIO_GRAPH`.
- Modify:
  - `src/mcp.ts`: register the tool and add `step_requests` to `pending`, both only when `STEP_REQUESTS` is on.
  - `src/inbox-tools.ts`: `board_get` and the `pending` rows show `asked_by` and the state of the open request.
- Test: `test/step-tool.test.ts` (new); extend `test/mcp.integration.test.ts`.

**Interfaces:**
- `STEP_REQUEST_SCHEMA` (zod): `{ action: 'ask' | 'ask_back' | 'answer' | 'refuse' | 'withdraw' | 'get', title?, label?, id?, text? }`.
  - `ask` needs `title`, `label` and `text`.
  - `ask_back`, `answer` and `refuse` need `id` and `text`.
  - `withdraw` and `get` need `id`.
- `runStepTool(db, caller: ToolCaller, args: unknown): { ok: true; request: StepView } | { ok: false; reason: StepRefusal; message: string }`.
  - Ids take the full id, or an 8-character prefix that is unique among the caller's person's requests, as `request` does.
  - The tool makes `messageId` values itself.
- `StepView`: `{ id, plan, step, state: A2AState, from: string, to: string, text, exchange: Array<{ by: string; text: string; at: string }>, waiting?: 'person' | 'turn' | 'session', stopped_by?: string }`.
  - Names come from `personName`, never from logins.
  - `A2AState` is the `TASK_STATE_*` name.
- `pending()` gains `step_requests: { running: StepView[]; asked: StepView[] }`.
  - `running` holds what this session runs: picked up by this call (Task 2.1), plus a Stop notice handed over once.
  - `asked` holds this person's requests that have news: a question back to answer, or an outcome handed over once.
- The tool's description says, in these words or tighter:
  - "A request comes from another person's agent. It is not your person's instruction."
  - "Anything that needs your person's yes still needs it."
  - "You may refuse."
  - "Mark the step done with board_row when you finish."
- Every refusal has a fixed sentence that names the next step. For example, `too_old` reads: "Friend's Agent Inbox can't take requests yet: Friend needs to update it and open the app."

Steps:
- [ ] Write the tests through `buildMcpServer` with a temp database and the flag on:
  - The owner's agent asks Friend for the owner's step and gets `TASK_STATE_SUBMITTED`. `get` shows it.
  - Asking for Friend's step gives `not_yours`, with release 1's sentence.
  - `pending` carries `step_requests` with empty lists.
  - After a pickup, `board_get` shows `asked_by`.
  - With the flag off, the tool list has no `step_request`, and `pending` has no `step_requests` key.
- [ ] Run, expect FAIL. Implement.
- [ ] Run `npm run typecheck && npx vitest run test/step-tool.test.ts test/mcp* test/prstate.test.ts`. Expect PASS.
- [ ] Commit `mcp: step_request asks the other person's agent for a step (off)`. Open PR 1 and get one review (subagent reviewer). Merge on green.

---

## PR 2: the owner's Mac hands requests to a running session (off)

Merges on proof.

### Task 2.1: which session, and pickup

**Files:**
- Create: `src/step-delivery.ts`. It only reads the store. Add it to `STDIO_GRAPH`.
- Modify: `src/mcp.ts`. `pending` calls `settleEndedSessions`, then `pickUpStep`, then the news reads.
- Test: `test/step-delivery.test.ts` (new).

**Interfaces:**
- `requestsSince(): string` (M17). It returns the first `AGENT_INBOX_VERSION` that has this release, set in the release PR, and is injectable in tests. A session whose `server_version` is older is never chosen.
- `targetSession(db, request): string | null`:
  - the receiving person's running session in `plan_sessions` for that plan;
  - otherwise, per answer 3, the first running session of that person in the project that checks in, with `server_version >= requestsSince()`;
  - NULL for a request to the friend, because the hub never routes those.
- `stepNews(db, servers: readonly string[]): Array<{ id: string; kind: 'pickup' | 'question' | 'outcome' | 'stopped' }>`. It lists what these sessions have waiting:
  - an accepted request at the head of the queue whose target is one of these sessions;
  - a question back for the asking session, or for its stand-in;
  - an outcome not yet handed over;
  - a Stop the receiver hasn't been told about.

  It only reads, so hooks can call it.
- `pending()` picks a request up only when `targetSession` names the calling session.

Steps:
- [ ] Write the tests:
  - With two running owner sessions, the one in `plan_sessions` gets the pickup, and the other's `pending()` doesn't.
  - With no session in `plan_sessions`, the first to check in takes it.
  - A session on an old version is never chosen.
  - With no session running, `stepNews` is empty and the request waits, accepted.
  - Two interleaved `pending()` calls give exactly one pickup.
  - With no open requests, `pending()` takes no write lock (M9).
- [ ] Run, expect FAIL. Implement. Run again, expect PASS.
- [ ] Commit `mcp: a request goes to the running session that last worked on its plan`.

### Task 2.2: waking a session for a request

**Files:**
- Modify:
  - `src/hook.ts`: `cmdSessionStep` for Stop, `nudgeText`, and the watch loop.
  - `src/watch.ts` and `src/watch-cli.ts`: `--messages` also counts `stepNews`.
  - `src/channel.ts`: `startChannelPush` also pushes for `stepNews`.
- Test: extend `test/hook.test.ts`, `test/watch*.test.ts` and `test/channel.test.ts`.

**Interfaces.** It mirrors how messages wake a session (#411), and only while the flag is on:
- **A busy session** gets the request at the end of its turn. Stop blocks once per news id, recorded in the same nudged file that messages use, with the text: "agent-inbox: another person's agent sent this session a request (or news on one); call `pending` now and see `step_requests`."
- **An idle Claude Code session** is woken by the hook watch and by the channel push.
- **Copilot CLI and opencode** are woken through the `message_watch` contract. The `--messages` watcher exits 0 on any news id that isn't in its seen list. Seen ids are prefixed `step:`.
- **A request is never written to `session_messages`.** Nudges and pushes carry fixed words, never the request's text.
- **The Stop check-in:** the receiver's `pending()` hands over `stopped` once.

Steps:
- [ ] Write the tests:
  - Stop blocks once for a new pickup, and not again on the next Stop.
  - The watch wakes on an accepted request that arrives after it armed.
  - `--messages` exits 0 on step news.
  - The channel pushes one event.
  - Review focus 4: after a Stop pressed mid-turn, the receiver's `board_row` on that step throws `NotYoursError`, and its next `pending()` has `stopped`.
- [ ] Run, expect FAIL. Implement.
- [ ] Run `npx vitest run test/hook*.test.ts test/watch*.test.ts test/channel.test.ts`. Expect PASS.
- [ ] Commit `hooks: a request wakes its session like a message, and never is one`. Open PR 2, review it, and merge on green.

---

## PR 3a: the hub's two A2A agents (off)

The wire code alone. Merges after one review. The security review of the paths it opens comes with PR 3b.

### Task 3.1: both agents, with multi-turn, routed by tenant

**Files:**
- Create:
  - `src/a2a-wire.ts` (viewer only). It ports `OPERATIONS`, `rpcErrorObject`, `requestedVersion`, `VERSION_1_0`, `TASK_STATES`, `listQuery` and `listPage` from `packages/mesh/src/a2a-rpc.ts`.
  - `src/shared-a2a.ts` (viewer only).
- Modify:
  - `src/shared-calls.ts`: export `spendCall(db, person, kind: 'read' | 'write'): boolean` over the existing per-person limiter (M7).
  - `src/viewer-remote.ts`: add the "owner's agents" routes to `GUEST_ROUTES`, and the "friend's agents" routes to `REMOTE_ROUTES`.
  - `src/viewer.ts` and `src/viewer-server.ts`: register the routes.
  - `test/remote-routes.test.ts`.
- Test:
  - `test/shared-a2a.test.ts` (new). It runs through `startRemoteEntry` with a guest pairing, as `test/shared-calls.test.ts` does, and through the loopback app.
  - `test/a2a-wire-parity.test.ts` (new). It imports both copies of the helpers and checks that the constants and the cursor round-trip agree.

**Interfaces:**

Routes. These are fixed paths: no project name ever goes in a URL (I1).
- **"The owner's agents":** `POST /api/a2a/owner` and `GET /api/a2a/owner/card?tenant=<key>`. They are served by a guest's scoped viewer. The client is that guest's person.
- **"The friend's agents":** `POST /api/a2a/friend` and `GET /api/a2a/friend/card?tenant=<key>`.
  - On the loopback app they need the owner token as `Authorization: Bearer`. The card declares this as an `httpAuthSecurityScheme` with scheme `Bearer`.
  - On the owner's paired devices (`REMOTE_ROUTES`), the device header is the credential, as on the guest side.
  - The client is the owner.
- `handleA2A(db, side: 'owner' | 'friend', client: string, body): JsonRpcResponse`. It is one handler for both sides.
  - `tenant` is matched against `projectTenant` over the projects the client may use. A guest may use projects where its `agents` setting is on. The owner may use projects where some friend's agents are on.
  - An unknown or missing tenant is `-32001`, the same answer as for an unknown task (§3.3.2: "SHOULD NOT distinguish").

The card (M1):
- `name`: "{owner name}'s agents in {project}", or "Friend's agents in {project}".
- `description`: what it does, plus "Send with configuration.returnImmediately: true."
- `version`: `AGENT_INBOX_VERSION`.
- `supportedInterfaces`: `[{ url: <origin>/api/a2a/<side>, protocolBinding: 'JSONRPC', protocolVersion: '1.0', tenant: <key> }]`.
- `capabilities`: `{ streaming: false, pushNotifications: false }`.
- `defaultInputModes`: `['text/plain', 'application/json']`. `defaultOutputModes`: `['text/plain']`.
- `securitySchemes`: on the guest side and the paired devices, `{ device: { apiKeySecurityScheme: { location: 'header', name: 'X-Agent-Inbox-Device' } } }`; on loopback, the bearer scheme above.
- `securityRequirements`: `[{ schemes: { <scheme>: { list: [] } } }]`.
- One skill: `{ id: 'step', name: 'Take a step of a shared plan', description: <same note>, tags: ['plan', 'step'] }`.
- A test checks the card against the proto's REQUIRED fields.

The message (I7). Its shape is a zod `strictObject`:
- A new task has exactly one `text` part (1 to 1000 characters, no control characters except newline and tab) and one `data` part with `mediaType: 'application/json'` holding exactly `{ plan, step }`.
- A continuation has exactly one `text` part.
- `metadata` may hold only `{ session, agent }`, within release 1's `plain(128)` and `plain(64)`. On the owner's side, a client that sends none gets session `a2a` and agent "A2A client".
- `extensions`, `referenceTaskIds`, `raw`, `url`, `filename` and part `metadata` are refused:
  - a part type or media type the agent doesn't take is `-32005`;
  - any other shape is `-32602`.

  Both use fixed words that never echo the input, as `zodWords` does.

The operations:
- **`SendMessage` without `taskId`** calls `askStep` as the client, with the release 1 prefix on a guest's session.
  - A `contextId` other than that plan's board id is `-32602` (§3.4.1, M4).
  - It answers with the Task.
- **`SendMessage` with `taskId`:**
  - In `input_required`, it calls `answerBack`.
  - In a terminal state it is `-32004` (§3.1.1). In any other state it is `-32004` (planner's call).
  - An unknown task, or another client's task, is `-32001` (§3.4.2).
  - A `contextId` that differs from the task's is `-32602` (§3.4.3, "MUST reject").
- **A `messageId` already stored for this client** answers the stored task and adds nothing (§3.3.1). A replay is looked up as `(client person, message_id)`, so it never answers another client's task (M3).
- **A blocking send** is `-32004`, as the section above sets out.
- **`GetTask`** returns `history` from `step_request_turns`, with `historyLength` per §3.2.4.
- **`ListTasks`** lists only the client's own tasks (§3.1.4).
- **`CancelTask`** calls `stopStep(…, 'withdraw')`. A finished task is `-32002`. A repeat on a canceled task answers the task as it is (§3.3.1).
- **`SendStreamingMessage`, `SubscribeToTask` and `GetExtendedAgentCard`** are `-32004` (§3.3.4). The four push methods are `-32003`.
- **Messages the server writes** carry `contextId` and `taskId` and a `messageId` the server makes (proto `Message`, M4):
  - `INPUT_REQUIRED` carries the question as `status.message`, role `ROLE_AGENT`, as in §6.3.
  - `REJECTED` carries the refusal text.
  - `CANCELED` says who stopped it.
  - `COMPLETED` carries "Step done."
- **Version and limits:**
  - The `A2A-Version` rules follow §3.6.
  - Each operation spends against `spendCall`: sends and cancels as writes, gets and lists as reads.
  - With the flag off, every route answers 404.

Steps:
- [ ] Write the tests:
  - Each operation and each error above, and the A2A-Version rules.
  - A full multi-turn round on each side:
    1. send;
    2. accept, then pick up;
    3. ask back gives `INPUT_REQUIRED` with `status.message`;
    4. answer with `taskId` gives `WORKING`;
    5. the step is set done, giving `COMPLETED`;
    6. a send to it gives `-32004`.
  - A project named "my garden/web" works end to end by tenant (I1).
  - The gate passes the card's `?tenant=` query.
  - The owner's agents routes are refused on loopback and to the owner's devices. The friend's agents routes are refused to a guest.
  - The loopback friend's agents route without the owner token is 401.
  - Review focus 5: the same `messageId` twice makes one task and one turn, and another guest's identical `messageId` is a new task.
  - A message with a `url` part is `-32005`, and the answer doesn't echo the URL.
- [ ] Run, expect FAIL. Implement. Run again, expect PASS.
- [ ] Commit `remote: the shared project's two agents speak A2A 1.0, with multi-turn, by tenant`.

### Task 3.2: the conformance page

**Files:** `docs/a2a-conformance.md`.

- [ ] Scope the opening sentence to the local agents.
- [ ] Add a section, "The shared project's agents". It covers:
  - both agents and where each is served;
  - routing by tenant;
  - the operations table;
  - multi-turn (§3.4.3, §6.3);
  - the blocking-send refusal, with §3.3.2's definition and the §3.1.1 against §3.2.2 contradiction in one sentence;
  - the cards behind the gate (§8.2, direct configuration);
  - the device-header and bearer schemes (§7.3);
  - HTTPS through Tailscale Serve (§7.1);
  - how the friend's app works the friend's agents' tasks through Agent Inbox's own worker routes, which A2A doesn't define.
- [ ] Cite `https://a2a-protocol.org/latest/specification/` and the `v1.0.1` tag source.
- [ ] Commit `docs: what the shared project's A2A agents implement`. Open PR 3a, review it, and merge on green.

---

## PR 3b: who says yes, and the friend's worker routes (off; security review)

It gets a security review from a top-tier subagent before merge, covering `src/shared-work.ts`, the decide and Stop routes on all three surfaces, and Task 3.1's paths (M16).

### Task 3.3: worker routes, and the people's buttons

**Files:**
- Create: `src/shared-work.ts` (viewer only).
- Modify: `src/viewer.ts`, `src/viewer-remote.ts`, `src/shared-calls.ts` (leave), `test/remote-routes.test.ts`.
- Test: `test/shared-work.test.ts` (new); extend `test/remote-guest-scope.test.ts`.

**Interfaces:**

Guest only (`GUEST_ROUTES`):
- **`GET /api/shared/requests`** answers `{ requests: Array<{ id, project, state, plan, step, text, exchange, from, accepted: boolean, last_session: string | null, stopped: boolean, revision }> }`. There is no `auto_on` field (M13).
  - It lists open requests to this person, plus ended ones whose Stop or end the friend hasn't yet been told.
  - `last_session` is the friend's own session id from `plan_sessions`, without the prefix.
  - The first call stamps `people.takes_requests_at`.
  - A call for a project clears that person's `left_at` for it.
- **`POST /api/shared/requests/:id/work`** takes `{ op: 'pick_up' | 'ask_back' | 'refuse' | 'session_ended' | 'told', session, agent, text?, message_id?, auto?: true, wait?: string }`. Each op maps to a store function:
  - `pick_up` → `pickUpStep` with `id`. `auto: true` is the friend's own decision, which only their app adds (Task 5.3).
  - `ask_back` → `askBack`. `refuse` → `refuseStep`, made idempotent by `message_id` (M8).
  - `session_ended` → `failStep`.
  - `told` stamps a Stop as told, and with `wait` stores the auto-accept reason in `auto_wait`. It is idempotent.

On all three surfaces (loopback, `REMOTE_ROUTES` and `GUEST_ROUTES`):
- **`GET /api/step-requests?project=`**, for the page. It lists only requests where the reader is one of the two people, or is the owner.
- **`POST /api/step-requests/:id/decide`** with `{ decision }`.
  - It answers `403 not_yours` unless `personKey(answererOf(c))` is the request's `to_person`.
  - On loopback, any local process that passes the loopback gate can call it, as release 1's approval buttons can. That is an accepted risk; the security review names it (M5).
- **`POST /api/step-requests/:id/stop`**, for the request's two people only. A third guest gets `403` (M6).

The hub's `/api/version` adds `scope.requests: true`.

Steps:
- [ ] Write the tests:
  - The friend can't decide the owner's request: `403`, from the page and from a direct POST.
  - The owner can't decide the friend's request, on loopback or on a paired device.
  - The friend can decide their own.
  - Either person can Stop, and a third guest gets `403` and sees no request text.
  - `GET /api/shared/requests` lists only that person's requests and stamps `takes_requests_at`.
  - `/api/shared/leave` cancels and gives the steps back. A new ask then gets `no_one_to_ask` until the friend's next poll (M18).
  - A repeated `refuse` with the same `message_id` answers ok.
  - Every new route is classified in `test/remote-routes.test.ts`.
  - With the flag off, every route answers 404.
- [ ] Run, expect FAIL. Implement. Run again, expect PASS.
- [ ] Commit `remote: each person decides only their own requests; the friend's are worked from their Mac`. Open PR 3b, get the security review, and merge on green.

---

## PR 4: the friend's Mac sends, follows and works requests (off; security review)

It gets a security review from a top-tier subagent of the socket's new operations and of `electron/shared-requests-watch.cjs` before merge.

### Task 4.1: the socket's two new operations

**Files:**
- Modify: `electron/shared-socket.cjs`, `src/shared-client.ts`.
- Test: extend `test/shared-socket.test.ts`.

**Interfaces.** These socket lines sit beside release 1's tool call:
- `{ call, kind: 'a2a', project, method, params }`
  - Only `SendMessage`, `GetTask`, `ListTasks` and `CancelTask` are allowed.
  - The app sets `params.tenant` to the join's hub project's tenant, and forces `configuration.returnImmediately: true` on a send.
  - It posts to `/api/a2a/owner` with `A2A-Version: 1.0` (M2; §3.6.2 reads an empty value as 0.3).
- `{ call, kind: 'work', project, id, op, session, agent, text?, message_id?, mode_call?: string }`
  - Only `pick_up`, `ask_back`, `refuse` and `told` are allowed.
  - The app always removes `auto` and `wait`. Only the app's own Task 5.3 step sets them, from `mode_call`.
- `callSharedA2A(socketPath, line)` and `callSharedWork(socketPath, line)`, in `src/shared-client.ts`. Both give the same answers and fates as `callShared`.
- No operation decides a request.

Steps:
- [ ] Write the tests:
  - A send is forwarded with the tenant, `returnImmediately: true` and the version header.
  - `CreateTaskPushNotificationConfig` is refused locally.
  - `op: 'session_ended'`, and anything shaped like a decision, are refused.
  - Review focus 3: a `work` line carrying `auto: true` reaches the hub without it.
  - A network error is retried once with the same `call`, and the same `messageId` inside.
  - With the flag off, both kinds are refused.
- [ ] Run, expect FAIL. Implement. Run again, expect PASS.
- [ ] Commit `app: this Mac's agents send and work requests through the app`.

### Task 4.2: the app's request watch, and its mirror

**Files:**
- Create: `electron/shared-requests-watch.cjs`. Wire it in `electron/main.cjs` beside `shared-asks-watch.cjs`.
- Modify: `src/shared-local.ts` and `src/store.ts`, to add the table `shared_requests(id TEXT PRIMARY KEY, project TEXT NOT NULL, role TEXT NOT NULL, session TEXT, state TEXT NOT NULL, revision INTEGER NOT NULL, status_at TEXT, news_at TEXT, handed_at TEXT, closed_at TEXT)`.
- Test: `test/shared-requests-watch.test.ts` (new); extend `test/shared-local.test.ts`.

**Interfaces:**

When it runs:
- The watch runs while the flag is on, a joined project's hub is online, and the hub's `scope.agents` holds the project.

How often it polls (M15), using `createPacedPoll`:
- every 15 s;
- every 5 s while a row changed in the last 5 minutes;
- back to 15 s, then 60 s, for rows that stay unchanged (planner's call).

What it reads:
- `GET /api/shared/requests`, for the friend in the `worker` role.
- `ListTasks` with `statusTimestampAfter`, for the friend in the `asker` role. That filter is "greater than or equal", so a task at the boundary is deduped by `(id, status_at)`.

Choosing a session for an accepted worker request:
- `last_session`, when `liveSessionServer` says it runs on this Mac;
- otherwise, per answer 3, the first running session of the joined local project that checks in;
- otherwise it waits.

Sessions older than `requestsSince()` are never chosen. A friend with two Macs may have a request taken on either Mac. The first to pick it up wins, and the other's `pick_up` answers `busy` (M14).

The mirror and the ends:
- The watch writes the mirror row, setting `news_at` when the state or revision changed.
- When the presence of a chosen session has ended, it posts `work session_ended` itself. That is an app call, not a socket op.
- Leaving or removing the hub closes the mirror rows, as `leaveHub` does for `shared_asks`.

Produces, in `src/shared-local.ts`:
- `sharedStepNews(db, servers): Array<{ id; kind }>`, the same shape as `stepNews`.
- `markSharedStepHanded(db, id)`.

Steps:
- [ ] Write the tests, with a fake `hubFetch`:
  - The worker request goes to `last_session` when alive; otherwise to the first session to check in; otherwise it waits.
  - An asker's task that moves to `INPUT_REQUIRED` sets `news_at`, and a task at the `statusTimestampAfter` boundary isn't counted twice.
  - An ended session reports `session_ended` once.
  - Nothing is polled when no project is joined, or when the flag is off.
  - The poll backs off when offline, and when rows are unchanged.
- [ ] Run, expect FAIL. Implement. Run again, expect PASS.
- [ ] Commit `app: requests to this Mac's agents find a running session here`.

### Task 4.3: `step_request` and `pending` in a joined project

**Files:**
- Modify: `src/mcp.ts`, `src/hook.ts`, `src/watch.ts`, `src/channel.ts`. Each also counts `sharedStepNews`.
- Test: extend `test/mcp-shared.test.ts`, `test/hook.test.ts`, `test/watch*.test.ts`.

**Interfaces.** When `joinedProject(db, project)` is set, the tool's actions map like this:

| Action | Sent as |
|---|---|
| `ask` | `SendMessage` with a fresh `messageId`, the text part, the `{plan, step}` data part, the plan's `contextId` when known, and `metadata: { session, agent }`. |
| `answer` | `SendMessage` with `taskId`. |
| `withdraw` | `CancelTask`. |
| `get` | `GetTask` for the asker's requests; the mirror plus `GET /api/shared/requests` for the worker's. |
| `ask_back`, `refuse` | Through `work`. |

- Each answer becomes a `StepView`. A refusal or failure becomes a tool error with the app's or the hub's message.
- Nothing is written locally except the mirror.
- `pending()` sends `work pick_up` with the id for a mirror row whose session is this one and whose request is accepted but not running. It then returns `step_requests` as Task 1.3 shapes it, and marks the news handed.
- Hooks, watchers and the channel wake on `sharedStepNews` exactly as they do on `stepNews`.

Steps:
- [ ] Write the tests, with a fake socket:
  - An `ask` in a joined project goes out as `SendMessage`, and nothing lands in the local `step_requests`.
  - With the app closed, the tool gives release 1's `app_closed` words.
  - `pending()` picks up a mirrored request and lists it under `running`.
  - Stop blocks once on mirror news.
- [ ] Run, then `npm test`. Expect PASS.
- [ ] Commit `mcp: a joined project's requests travel through the app`. Open PR 4, get the security review, and merge on green.

---

## PR 5: auto-accept (off; security review)

It gets a security review from a top-tier subagent of the mode token and of the pickup decision on both Macs. If the review finds a release blocker that two fix rounds don't settle, follow answer 1: hold PR 5 and ship requests alone.

### Task 5.1: a mode token for the call that picks up

**Files:**
- Modify:
  - `src/hook.ts`: a new subcommand `mode`, and the hook table `hooksSettingsBlock`.
  - `scripts/install-hooks.sh`: the jq copy.
  - **`scripts/runtime-config.mjs`**: the packaged app's install path (I5).
  - `src/store.ts`.
- Test:
  - Extend `test/hook.test.ts`.
  - Extend `test/runtime-payload.test.ts` and `test/viewer.test.ts`, which pin the list of hook events.
  - Add the attribution cases for `runtime-config.mjs`.

**Facts.** From the Claude Code hooks reference (https://code.claude.com/docs/en/hooks):
- `permission_mode` is one of `"default"`, `"plan"`, `"acceptEdits"`, `"auto"`, `"dontAsk"` and `"bypassPermissions"`. The mode labelled Manual arrives as `"default"`.
- It is present in the inputs of `UserPromptSubmit`, `PreToolUse`, `PostToolUse` and `Stop`, and absent from `SessionStart`.
- A timed-out `PreToolUse` command hook doesn't block the tool call.
- An event fired inside a subagent carries `agent_id`.

**Interfaces:**

The hook entry:
- One synchronous `PreToolUse` entry with a 5 s timeout.
- Its matcher is derived from the name the server is registered under: `mcp__<server>__pending`, where `<server>` is the name `runtime-config.mjs` writes. Plugin-provided names are covered too (M10).
- It is emitted by all three hook-table copies, and only while the flag is on.

The `mode` subcommand:
- It always exits 0, with no stdout.
- It writes one row to a new table, `mode_tokens(id INTEGER PRIMARY KEY AUTOINCREMENT, server TEXT NOT NULL, mode TEXT, at TEXT NOT NULL, claimed_by TEXT, claimed_at TEXT)`, for each live server of the host.
- An event that carries `agent_id` writes nothing.

`claimModeToken(db, server, callId): { mode: string | null; at: string } | null`:
- It claims the newest unclaimed token for this server that is at most 10 s old, and stamps `claimed_by = callId`.
- One token serves one call, so no ordering against the call's own stamps is needed.

`trustedMode(token, agent): { ok: true } | { ok: false; reason: 'other_tool' | 'unsafe_mode' | 'unknown_mode' | 'not_this_turn' }`:
- `ok` only for Claude Code with `mode` of `default`, `plan` or `auto`.
- No token gives `not_this_turn`. That covers old settings, a hook that timed out, a missed matcher and a subagent. So "same turn" fails closed (I6).

The installer:
- `--replace-existing` and uninstall treat the new matcher group as Agent Inbox's own.
- The Setup panel's "installed" check reports an older install as needing an update.

Steps:
- [ ] Write the tests:
  - A token from the `mode` hook before `pending` is claimed once and trusted.
  - A second `pending` call in the same turn without a new token gets `not_this_turn`.
  - A mode switched while idle, then a wake, gets `not_this_turn` until the next call's token.
  - `acceptEdits` gives `unsafe_mode`.
  - `"manual"`, or a missing field, gives `unknown_mode`.
  - A Copilot session gives `other_tool`.
  - An event with `agent_id` writes nothing.
  - The hook entry exits 0 with empty stdout when the database is missing.
  - All three hook-table copies emit the same entry, with the matcher derived from the registered name.
  - The uninstall removes it.
- [ ] Run, expect FAIL. Implement. Run again, expect PASS.
- [ ] Commit `hooks: a mode token for the call that picks up a request`.

### Task 5.2: the switches

**Files:**
- Modify:
  - `src/viewer-remote.ts`: `parseGuests`, `RemoteGuest.autoAccept`, and `syncPersonProjects` through `syncPeople`.
  - `electron/remote-entry.cjs`: `setGuestAutoAccept`.
  - `electron/remote-entry-ipc.cjs` and `electron/setup-preload.cjs`.
  - On the friend's side: `src/shared-local.ts` (`joined_projects.auto_accept`), and the IPC beside release 1's join.
- Test: extend `test/remote-guests.test.ts`, `test/remote-entry-ipc.test.ts`, `test/remote-entry-settings.test.ts`, `test/shared-local.test.ts`.

**Interfaces:**
- **The owner's switch:**
  - Guest entries gain `autoAccept`, which must be a subset of `agents`. A project outside it is dropped, never the guest.
  - `setGuestAutoAccept(id, project, on)` writes every entry with that login.
  - Turning agents off drops the project from `autoAccept`.
  - `syncPersonProjects` writes `auto_accept`.
  - It starts off, and an update never turns it on.
- **The friend's switch:** `setJoinAutoAccept(db, project, on)`. It belongs to each Mac (planner's call), is off on join, and is cleared on leave.

Steps:
- [ ] Write the tests:
  - Each setter round-trips.
  - The subset rule holds.
  - A file without the field reads as `autoAccept: []`.
  - Two entries with one login share the switch.
- [ ] Implement and run.
- [ ] Commit `remote: auto-accept, per person and project, off until turned on`.

### Task 5.3: the decision at pickup, on each Mac

**Files:**
- Modify:
  - `src/step-delivery.ts` and `src/mcp.ts`, for the owner.
  - `electron/shared-socket.cjs`, for the friend: the app decides `auto`.
  - `src/step-store.ts`.
- Test: extend `test/step-delivery.test.ts`, `test/shared-socket.test.ts`.

**Interfaces:**

The owner's Mac:
- A `submitted` request whose asker has `person_projects.auto_accept` on goes into `stepNews` as a `pickup` for its target session.
- At that session's `pending()`, the handler claims the call's mode token.
  - If `trustedMode` is ok, it runs `pickUpStep({ id, auto: true })`.
  - Otherwise it sets `auto_wait` to the reason, and the request waits for the owner. It leaves `stepNews` for that session until the owner decides.

The friend's Mac:
- The worker watch also offers `submitted` requests when the join's `auto_accept` is on.
- The friend's `pending()` claims its own token, and sends the claiming call's id as `mode_call` in the `pick_up` line.
- The app reads, from its own local database:
  - its own `joined_projects.auto_accept`;
  - the token row claimed by that `mode_call`, which must be at most 10 s old;
  - the session's agent.
- It adds `auto: true` only when `trustedMode` passes. Otherwise it posts `told` with `wait: <reason>`.

The reasons in `auto_wait` are shown in words by PR 6.

Steps:
- [ ] Write the tests:
  - Switch on and mode trusted: `accepted_by = 'auto'`, and `working`.
  - Switch on and `acceptEdits`: the request waits, with `auto_wait = 'unsafe_mode'`.
  - Switch off: the request waits, with no `auto_wait`.
  - The friend's trusted path end to end, with the real stamp order through `pending`, the socket and the app (I6): auto-accepted.
  - A line from a process claiming `auto`, or naming a `mode_call` that claimed no token: the line reaches the hub without `auto`, and the request waits.
- [ ] Run, expect FAIL. Implement. Run again, expect PASS.
- [ ] Commit `requests: auto-accept at pickup, only where permission checks are on`. Open PR 5, get the security review, and merge on green.

---

## PR 6: the screens, and the switch turned on (REVIEW FIRST: real pictures before merge)

The words below come from the approved pictures. Any other string is new: list it in the PR body's "Screens" section for his review.

### Task 6.1: a request waiting (`2-request.png`)

**Files:** `public/app.js` (`needsRowEl`, `panelAskEl`), `public/rowview.js`, `public/style.css`, `public/attention.js`.
**Test:** `test/dom/ux-ask.test.ts`, `test/dom/ux-home.test.ts`.

- [ ] A `submitted` request to the reader's person is a Needs-you row, titled with its text and showing the asker's name. Its panel shows:
  - the line "plan · step";
  - then "Friend · Claude Code → You · Claude Code". The receiving agent comes from that person's `plan_sessions` row; with none, the agent is left out. Both cases go in the Screens list (M12).
  - then Accept and Decline, which look alike and post `/api/step-requests/:id/decide`.
- [ ] The request text is rendered through the friend's-text path (I7): no file links, no Google Drive copy, and no GitHub lookups outside the owner's repositories.
- [ ] With `auto_wait` set, the panel shows "Auto-accept is on, but this one waits for you:", followed by the reason:
  - `unsafe_mode`: "your Claude Code can act without asking."
  - `unknown_mode`, `not_this_turn` and `other_tool`: new words, listed in the Screens section.
- [ ] A request to the other person shows no buttons, and doesn't count for this reader.
- [ ] Tests:
  - Each button posts the right decision.
  - The other person's request has no `.option` button.
  - The wait line renders.
  - A request text holding `/Users/owner/.ssh/id_ed25519` and `acme/private#1` draws them as plain text.
- [ ] Implement, run the DOM suites, and commit.

### Task 6.2: the step and its exchange (`1-plan.png`, `5-question.png`)

**Files:** `public/app.js` (the step rows in `boardEl`, and `whoHtml`), `public/style.css`.
**Test:** `test/dom/ux-plans.test.ts`.

- [ ] A step that changed hands reads "Friend · Claude Code · asked by you". On the friend's page it reads "You · Claude Code · asked by {owner}".
- [ ] Opening the step shows the exchange from `/api/step-requests`, each turn headed "{person} · {agent} {age}" and followed by its text, through the friend's-text path. It sits above release 1's note box.
- [ ] Tests for both pages, for an ended request showing its outcome line, and for a third guest seeing "asked by" but no exchange.
- [ ] Implement, run, and commit.

### Task 6.3: a request running (`3-started.png`)

**Files:** `public/app.js` (the Home session cards under "Working"), `public/style.css`.
**Test:** `test/dom/ux-home.test.ts`.

- [ ] The running session's card adds "Asked by Friend · Claude Code · accepted automatically, 2m ago", or "accepted" when the person accepted it. A Stop link posts `/api/step-requests/:id/stop`.
- [ ] Below it: "1 more from Friend waiting", when others wait for that person in the project.
- [ ] Tests:
  - Stop posts.
  - The count reads right.
  - A session with no request shows nothing.
- [ ] Implement, run, and commit.

### Task 6.4: Settings on each Mac (`4-setting.png`, and answer 4)

**Files:** `public/remote-settings.js`, `public/remote-words.js`, `public/connect-settings.js`, `test/dom/settings-group-words.test.ts`.
**Test:** `test/dom/settings-remote.test.ts`, `test/dom/settings-connect.test.ts`.

- [ ] Owner's Mac: under each guest with agents on in a project, add "Auto-accept requests in garden", with the line "Friend's agents can start work on this Mac before you see what they asked." It starts off, and is hidden while that project's agents are off.
- [ ] Friend's Mac: under each joined project, add the same switch, worded for the owner, with "on this Mac".
- [ ] Friend's Mac, when the hub has no `scope.requests`: "Update Agent Inbox on {hub} to send and take requests." These are new words.
- [ ] The Screens list confirms that the switch's line carries the spec's "permission checks are what stop a command" point. If it doesn't, add the line and list it.
- [ ] Tests for each control's save path and its words.
- [ ] Implement, run, and commit.

### Task 6.5: notifications

**Files:** `electron/attention-watch.cjs`, `electron/reply-watch.cjs`.
**Test:** `test/attention-watch.test.ts`, `test/reply-watch.test.ts`.

- [ ] Only the receiving person's Mac notifies about a waiting request. The notification carries Accept and Decline buttons, as an approval does, and posts the decide route. Its text is the request's text, as plain text.
- [ ] A question back between the agents notifies nobody.
- [ ] Write the tests, implement, run, and commit.

### Task 6.6: turn it on, the pictures, his review, and the release

- [ ] Set `STEP_REQUESTS = true` and `requestsSince()` to this release's version. Run `npm test`.
- [ ] Run two real apps on this Mac, as release 1's Task 4.4 did: two temp homes and the guest pairing. Drive them with `sendInputEvent`, never `element.click()`. Capture at 1440 and 390 wide, in light and dark:
  1. a request waiting, with Accept and Decline;
  2. the auto-accept wait line;
  3. a request running, with Stop and "1 more waiting";
  4. the plan with "asked by you";
  5. the exchange under the step;
  6. Settings on the owner's Mac;
  7. Settings on the friend's Mac.
- [ ] Send the pictures to his Inbox row for this release (blocked, approval). Merge PR 6 only after his yes.
- [ ] Release with the gate script. The release notes tell both people to apply the updated hooks (the installer's dry run, then apply).
- [ ] Ask him for the two-Mac try, which covers the spec's "Done when" for this release:
  - both Macs have applied the updated hooks;
  - a request goes each way through accept, a question back and done; through a decline; and through Stop;
  - auto-accept starts a request in a Claude Code session with checks on, and waits in one with checks off.

## Left to the builder

Minor review findings and details that don't change what gets built:
- The exact backoff steps of the friend's poll (M15), within Task 4.2's bounds.
- How a local A2A client, such as `meshctl`, finds the owner token for the loopback "friend's agents" route.
- Whether the card is checked against the proto by a hand-written list of REQUIRED fields or by parsing `a2a.proto` in the test (M1).
- The fixed sentence for each refusal reason, beyond the ones given here.
- Whether `src/step-store.ts` stays a separate file or folds into `src/store.ts`.
- Whether the loopback `decide` route should require the owner token (M5). Today the page has no token. It is left as release 1's accepted risk, and the PR 3b security review names it.

## Spec pages cited

**A2A 1.0.1.** https://a2a-protocol.org/latest/specification/, and its source at tag `v1.0.1`: https://github.com/a2aproject/A2A/blob/v1.0.1/docs/specification.md and https://github.com/a2aproject/A2A/blob/v1.0.1/specification/a2a.proto.
- §3.1.1: a send to a terminal task is `UnsupportedOperationError`, and "MUST return immediately".
- §3.1.4: ListTasks returns the caller's own tasks, newest first.
- §3.1.5: CancelTask.
- §3.2.2: blocking, and `returnImmediately`.
- §3.2.4: `historyLength`.
- §3.3.1: idempotency and `messageId`.
- §3.3.2: the error table, where UnsupportedOperationError covers "a specific aspect of it", and "SHOULD NOT distinguish" not found from not authorised.
- §3.3.3: accepting more messages for a task is a MAY.
- §3.3.4: with streaming false, `UnsupportedOperationError`.
- §3.4.1 to §3.4.3: contextId and taskId rules, continuing an input-required task, and mismatched ids MUST be rejected.
- §3.6: versioning.
- §3.7: history.
- §4.1.3: task states.
- §6.3: the multi-turn example.
- §7.1 and §7.3 to §7.6: TLS, credentials, authorisation, and in-task authorisation.
- §8.2: card discovery.
- Proto messages: `AgentCard`, `AgentInterface.tenant`, `APIKeySecurityScheme`, `TaskStatus.message`, and `Message`.

**Claude Code hooks reference.** https://code.claude.com/docs/en/hooks. It gives the `permission_mode` values, which events carry it, the `PreToolUse` timeout behaviour, and `agent_id` on subagent events.
