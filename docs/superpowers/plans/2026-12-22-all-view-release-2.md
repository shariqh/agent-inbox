# All view, release 2: chats, usage and files — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** In the All view, Find's Chats list shows both Macs' chats in one list, the usage panel shows one block per Mac, Home's activity card adds both Macs' tokens when both can count the same window, and a studio session card or file opens its desk or a copy on this Mac, exactly as pictures A to G show.

**Architecture:** Release 1's channel gains two reads (`/api/chats`, `/api/usage`) with per-query floors and a longer usage deadline; the hub's `/api/usage` gains an optional `end_ms` so both Macs answer on one grid. The viewer merges chats and adds usage on two new `/api/all/*` routes, using a new "fresh copy" rule in its cache for these two lists, which have no ETag. Open desk and files do not use the channel: main serves the laptop's own window on four new IPC channels, through a second entry on the existing `desk-open.cjs` and `hub-files.cjs` instances, under security rule 2 as narrowed below; the page decides record by record which records get them.

**Tech Stack:** TypeScript on Node (Hono, better-sqlite3), Electron main in CommonJS (`.cjs` + `.d.cts`), page ES modules in `public/`, Vitest (node env; jsdom for `test/dom/*`).

**Spec:** `docs/superpowers/specs/2026-12-17-both-macs-design.md` (release 2's screens approved 2026-12-22 from pictures A to G, with security rule 2 narrowed). Release 2 only: chats, usage, Open desk and files. Agent cards and the Settings labels are release 3 and out of scope.

Code read for this plan: this worktree at `8557c9dd` (3.13.1 plus the design commits). Line numbers below are for that commit; re-find them by the quoted text if main has moved.

## Global Constraints

Project rules (as release 1):

- Public repository: no person names, real host names, tailnet or account names. Fixtures are the hub `studio` (id `ab12cd34`), the laptop `laptop`, `owner@example.com`, projects `garden`, `kitchen`, `orchard`; home folders `/Users/owner/...`.
- Never touch the live install `~/Development/agent-inbox`, `~/.agent-inbox`, the person's userData, `~/.claude`, `~/.copilot` or `~/.config/opencode`. Work in a worktree of `shariqh/agent-inbox`.
- Tests keep every byte of state in a temp directory: `test/scratch.ts` `scratchDir`, or `AGENT_INBOX_DB`, `AGENT_INBOX_MESH_DIR` and `HOME` under `mkdtemp(join(tmpdir(), 'ai-'))`. A viewer in a test gets `agentHome: scratchDir(...)` and, where it lists chats or counts tokens, its own `chatIndex` / `chatUsage` stand-ins (`createViewer` options), so no test reads a real chat transcript. Main handlers get a scratch `dir` / `scriptDir`. Ports for a real listener or rig are 4400-4499, never 4319.
- Workers run only the test files their task names (`npx vitest run <files>`) plus `npm run typecheck`; never the full `npm test` (CI is the gate). Run the `unslop-code` skill on touched `.ts`/`.js`/`.cjs` files before each commit.
- No `rm` (move to `~/.Trash`), no `bash -c`/`sh -c`, never `pkill`/`killall`/`kill` by pattern; stop only a recorded pid after `ps -o pid=,command= -p <pid>`.
- Every commit ends with the two attribution trailer lines the session's instructions give.
- UI matches the approved pictures (`A-chats-list`, `B-studio-chat-open`, `C-usage-panel`, `D-activity-added`, `E-activity-studio-old`, `F-open-desk`, `G-studio-file`, each `-light.png`/`-dark.png`, kept outside this repository; never copy them into it) and the Bundle look: colours, radii, font sizes and spacing only through the tokens in `design/look-tokens.json` / `public/style.css`; `test/look-shape.test.ts`, `test/look-stray.test.ts`, `test/look-tokens.test.ts` stay green.
- New exports must be used by shipping code (`test/dead-exports.test.ts`). Nothing the stdio MCP server imports may reach `src/all-*.ts` (`test/prstate.test.ts` `STDIO_GRAPH`). `src/viewer-server.ts` is not touched.
- `REMOTE_ROUTES`, `GUEST_ROUTES`, the hub's gate, the hub view's behaviour and channels (`DESK_CHANNELS`), the guest pairing, `badgeTotal` and both attention watches keep their behaviour; `test/remote-routes.test.ts` "is exactly the design's list" stays green unchanged.

From the design, verbatim where quoted:

- **Version floors** (design, Version floor), each checked against the version the status route holds before anything is asked:

  | Part | Floor | Below it |
  |---|---|---|
  | Chats list | 2.12.0, under release 1's 2.25.2, so always met | — |
  | A studio chat's tokens (`usage=1`) and the usage panel's `/api/usage` | 3.9.0 for Claude Code's part; 3.11.0 for Copilot's and OpenCode's | below 3.9.0, studio's chats show no Tokens fact and its usage block reads "studio: update to add its figures"; from 3.9.0 to below 3.11.0, studio's Copilot chats show no Tokens fact and its block has no Copilot or OpenCode row, as the page already reads a body without those parts (`readUsageBody`) |
  | Home's card adding studio (`end_ms` on `/api/usage`) | release 2's own version, pinned by the floor test when it is cut | picture E |
  | A card's file (`/api/remote/file`) | 2.16.0 (`hub-files.cjs` `FILES_FROM`), always met | a hub's 403 reads as `old_hub`, as today; main does not check this floor before asking |
  | Open desk | none beyond release 1: main reads `/api/activity` | — |

  3.9.0 and 3.11.0 are confirmed from git history (`git tag --contains`: `b0672485` first in v3.9.0; the Copilot `usage=1` part first in v3.11.0). "Release 2's own version" is `3.14.0` in this plan (Rulings, 1).
- **Limits:** at most 6 hub reads in flight; 4.5 s per read, **11 s** for `/api/usage`; bodies up to 8 MB. `end_ms` only with `range`, only whole seconds in milliseconds, only within **5 minutes** of the answering Mac's clock, else a 400 before anything is counted. A studio copy of chats or usage **under 15 s old** answers at once; an older one is read again and the merged answer waits up to the route's deadline.
- **Security rules** (design, Security), with rule 2 narrowed for exactly Open desk and opening a card's file:
  1. Hub fields are drawn with `textContent` only, as all agent text already is.
  2. No bridge call takes an argument from a hub record. Bridges that open files, resume terminals, approve launches or change agents refuse records whose `mac` is not `this`, in the page and again in main. Narrowed for exactly two actions:
     - **What the page sends.** Open desk: `{ session }`. A file: `{ kind, id, path }`, with `kind` `item` or `row`. `session` and `id` are the record's merged id, `<hub8>_<id>`: eight lowercase hex characters, `_`, then the hub's own id in the form today's handlers take (`SESSION` in `desk-open.cjs`, `ENTITY_ID` in `hub-files.cjs`). `path` is the link's path as the card names it, joined with the card's recorded folder for a repo-relative link, exactly as the hub view sends it. An extra or missing key is refused.
     - **Who derives the Mac.** Main, from the id's prefix only: never from `mac`, a label or anything else the page sends. An id with no prefix is refused; This Mac's records never use these two handlers.
     - **What main checks, in order**, each with its reason word: (1) the sender is the laptop's own window, `linkSender(event) && linkFilesPermitted(event)` (`unavailable`); (2) that window shows All (`unavailable`); (3) the pairing is the owner's (`unavailable`); (4) the request has exactly its form and its id has a prefix (`bad_request`); (5) for a file, the path passes `servablePath` (`not_a_document`); (6) a key press or click in that window under 5 s ago, while focused, used up by this action, one tracker for both actions (`no_gesture`); (7) one open in flight and the rate limits, on the same instance as the hub view's (`busy`); (8) the prefix is the connected hub's id, and that hub is online (`unreachable`); (9) for Open desk, a valid command is saved for that hub (`no_command`). Then main strips the prefix and goes on as the hub view's handler does. A file asked of a hub below 2.16.0 gets its 403, which reads as `old_hub`.
     - **What the hub checks again.** Open desk: main reads the hub's own `GET /api/activity` at the click, through `hubFetch` (never the All view's copy), finds the session, and puts only its pattern-checked desk into the saved command. A file: the hub's `GET /api/remote/file` serves it only if that card links exactly that path and the file passes its own rules.
     - **Never taken from the page:** the Mac, its address, the URL, any header, the desk name, the command, which app opens a copy, and where copies are kept. The copy's folder (first 16 hex of the path's SHA-256) and file name (`copyName`) come from the path, as in the hub view, so neither can lead out of `hub-files/<hub id>/`. The laptop never opens, resolves or reads the path itself.
     - **Still forbidden:** every other bridge call with a hub record: Resume, Continue here, approving or driving a session, changing an agent, `link-open`'s opening and Reveal of a local file, and any terminal command but Open desk's saved one. Copy resume and Copy path are clipboard writes in the page and call no bridge. While the laptop's window shows All, main refuses a local file request unless it carries `mac: 'this'`.
     - **Review.** A reviewer goes through the two handlers, the window's input tracking, the fail-closed link rule and their tests before any release that carries them.
  3. Paths and commands on hub records are shown as text that names the hub.
  4. The channel's route table is tested against `REMOTE_ROUTES`: nothing outside it, and nothing the hub refuses.
- **Words the pictures fix** (exact):
  - Chats chip at the head in All: `Chats`. A studio chat's slot button: `Copy resume`; its hover text: first line exactly the command, then `Run on studio.`, then, for a live chat, the page's own `LIVE_WARNING` (`public/chats.js:24`).
  - Opened studio chat: fact `Mac` with `studio` right after `Tool`; Folder `~/garden (on studio)` with the title `/Users/owner/garden (on studio)`; actions Copy resume (in the slot) and `Jump to session` only.
  - Usage panel: `Usage on this Mac`, then `Usage on studio`, each with its own `read … ago`; one Refresh, in the first block's head. Studio block below 3.9.0: `studio: update to add its figures`; unreadable: `not counted`; greyed: `last read 9:42`.
  - Home's card added: ` of agent time · 3.9M tokens` (no Mac label), the sum's hover text `This Mac 1.92M · studio 1.98M`. Studio below the `end_ms` floor or on another window: ` of agent time · This Mac: 1.9M tokens` and one tools-line entry, the name `studio` then `: update to add its figures`. Read but not usable: the same layout, `studio: not counted`. Checking, offline or gone: the `This Mac:` sum and no studio line.
  - Open desk on a studio session card (`.sc-where`, after `.sc-place`), on a Quiet row and in the session panel before the attach text; only once a command is saved for studio. On a narrow card it shortens the place line; accepted.
  - A studio file chip: title `Open a copy on this Mac: <path>`; its Copy path button's hover text `Copy path (on studio)`; notes `Getting the file from studio…`, `Opened a copy from studio.`; every "the other Mac" in `public/hub-files.js` and `public/link-open.js` reads `studio` in All (Task 8.2's table).

## Review Focus

1. **Both Macs have the same home folder** (`/Users/owner` on each). Today `inferHome` over a merged list would show a studio folder as `~/garden`, reading like This Mac's; with different names it would drop `~` for both. Test: Task 5.2 `never reads studio's folder as This Mac's when both homes are /Users/owner`.
2. **Studio still runs 3.13.1** (no `end_ms`, and its version may not be known yet). It answers on its own window and the card must show picture E, never a sum of two misaligned grids. Test: Task 4.2 `treats a studio that ignored end_ms as below its floor`.
3. **A reused studio copy, and clocks apart.** The 15 s rule hands back a studio body read with an older end; the laptop's half must be counted on that same end, and two clocks near or more than 5 minutes apart must never be asked (the hub refuses at 5 minutes; the viewer stops asking at 4 minutes 50 seconds, so the Date header's one-second reading, the end's rounding up and the trip itself cannot push a good read over the hub's limit). Test: Task 4.2 `adds a reused studio copy on its own window` and `does not ask when the clocks are near or past 5 minutes apart`.
4. **One session panel links a This Mac file and a studio file.** Each chip must take its Mac from the record that linked it; a studio chip marked `data-link-mac="this"` would send studio's path to this Mac's opener. Test: Task 8.1 `decides each chip of a session panel's strip by the record that linked it`.
5. **This Mac's own files after the fail-closed rule.** Once main refuses a file request without `mac: 'this'` in All, any place that draws a file link without `data-link-mac` stops opening This Mac's files. Test: Task 8.1 `every file link drawn in All carries data-link-mac` and Task 8.3 `in All refuses a file request with no mac`.

---

## How the work is sliced, and why

| PR | Slice | Tasks | Rough size (production lines) | Depends on |
|---|---|---|---|---|
| 1 | Hub: `end_ms` on `/api/usage` | 1 | ~40 | — |
| 2 | Main: the channel reads chats and usage | 1 | ~70 | — |
| 3 | Viewer: fresh copies, and chats from both Macs | 2 | ~190 | 2 |
| 4 | Viewer: usage from both Macs | 2 | ~230 | 1, 2, 3 |
| 5 | Page: chats from both Macs (pictures A, B) | 2 | ~260 | 3 |
| 6 | Page: usage per Mac and added (pictures C, D, E) | 2 | ~280 | 4 |
| 7 | Main: Open desk and files from the All window (dormant) | 4 | ~260 | — |
| 8 | Page and preload: Open desk and files on studio records (F, G); local files fail closed | 3 | ~330 | 7 |
| — | Proof on two scratch Macs (closing section, no code) | 1 | — | 1-8 |

Why this cut: each PR sits on one side of a process or trust boundary and has one review question, as in release 1. PR 1 is the only hub-side change and ships first so the hub that will answer `end_ms` exists before anything asks. PRs 2-4 are dormant: the page does not read `/api/all/chats` or `/api/all/usage` until PRs 5 and 6, so each can merge on its own tests. PR 7 is dormant too: the laptop's preload is not changed until PR 8, so nothing reaches the new channels. That matters: if the preload's `available()` said yes before the page gated record by record, the page's current code would offer Open desk on This Mac's sessions and try copies of This Mac's files (Rulings, 7). PRs 7 and 8 carry the narrowed rule 2 and are reviewed for security alone, after the read-only parts. PRs 5, 6 and 8 change what All draws; All has been offered since 3.13.0, so each is visible on main as it merges, and none reaches people before the release is cut after the owner sees the proof pictures (review first).

PR 7 can be built beside PRs 1-6; it touches no file they touch except `electron/main.cjs` (different sections) and none of their tests.

## File Structure

| File | New/changed | Responsibility |
|---|---|---|
| `src/viewer.ts` | changed | `/api/usage` takes `end_ms` with `range` |
| `electron/all-channel.cjs` + `.d.cts` | changed | Chats and usage reads, their query rules, per-query floors, per-route deadline |
| `src/all-cache.ts` | changed | `fresh()`: the 15 s copy rule, one copy per slot, read time and query kept |
| `src/all-ids.ts` | changed | `prefixChat` |
| `src/all-merge.ts` | changed | Chats validator and merge in `MERGES` |
| `src/all-version.ts` | new | `meetsVersion` and the floors and skew limits the viewer shares with main (`USAGE_FLOOR` from Task 3.2; `USAGE_END_FLOOR`, `END_SKEW_MS`, `END_MARGIN_MS` from Task 4.1) |
| `src/all-usage.ts` | new | Usage body validator, adding two timelines, per-project totals |
| `src/all-routes.ts` | changed | `GET /api/all/chats` and `GET /api/all/usage` |
| `public/all-view.js` | changed | `ALL_READS` gains `/api/chats`, `/api/usage`; status keeps `clock_offset_ms` |
| `public/chats.js`, `public/chats-view.js`, `public/find.js` | changed | Per-Mac homes, studio chat's slot, facts, actions; per-Mac usage blocks |
| `public/usage.js`, `public/dash-tokens.js`, `public/dash-usage.js` | changed | Block titles, the card's per-Mac field, the hover number, the studio line |
| `public/app.js`, `public/style.css` | changed | Wiring, chip text, chips on chat rows, the card's lines, record-by-record Open desk and files |
| `electron/main.cjs` | changed | A second press gate for the window; `allWindow` handed to the two handlers; the window's mode to the link opener |
| `electron/desk-open.cjs`, `electron/hub-files.cjs` + `.d.cts` | changed | `availableFromAll`, `openFromAll` beside `available`, `open` |
| `electron/hub-view.cjs` + `.d.cts` | changed | `ALL_DESK_CHANNELS`, registered in `registerHubIpc`; `onDeskCommand` |
| `electron/setup-preload.cjs` | changed | The laptop window's `agentInboxDesk` gains `available`, `open`, `filesAvailable`, `openFile`, a real `onConnection` |
| `electron/link-open.cjs` + `.d.cts` | changed | `openLinkRequest` option `all`: refuses a file request without `mac: 'this'` |
| `public/desk-open.js`, `public/hub-files.js`, `public/link-open.js`, `public/source.js`, `public/agents-home.js` | changed | Prefixed ids, the Mac's label in words, per-link Mac in a strip, studio file elements never reach `agentInboxLinks` |
| `test/all-fixtures.ts`, `test/dom/all-page.ts` | changed | `viewerOf(db, opts)` passes `chatIndex`/`chatUsage`; `fakeChatIndex(chats)`; `fakeUsage(...)`; `bootAll` takes both Macs' chats (Task 5.1) and, from Task 6.1, `laptopUsage`, `studioUsage`, `studioVersion` and `clockOffsetMs` |

---

## PR 1: Hub: `end_ms` on `/api/usage`

Dormant: nothing sends `end_ms` until PR 4. The laptop runs the same code, so its own route takes `end_ms` too, which PR 4 uses.

### Task 1.1: `/api/usage` takes `end_ms` with `range`

**Files:**
- Modify: `src/viewer.ts` (`/api/usage` `:1416-1440`)
- Test: `test/chat-usage-routes.test.ts`

**Interfaces:**
- Produces: `GET /api/usage?range=<24h|7d|30d>&end_ms=<n>`. `USAGE_END_SKEW_MS = 300_000` (module constant). Checked right after `range`, before `passBriefly()`: `end_ms` without `range` → `400 { ok: false, error: 'expected end_ms with range' }`; `end_ms` not `/^\d{1,15}$/`, not a multiple of 1000, or `Math.abs(end_ms - Date.now()) > USAGE_END_SKEW_MS` → `400 { ok: false, error: 'expected end_ms on a whole second within 5 minutes' }`. With a good `end_ms`, `end = end_ms`; without, `end = Math.ceil(at / 1000) * 1000` as today; `start = end - range.ms` either way. The non-range body, the 10 s wait and the stalled answer are unchanged.

- [ ] **Step 1: Write the failing tests** in `test/chat-usage-routes.test.ts` (a stand-in `chatUsage` whose `timeline` spy records its arguments; `vi.setSystemTime(Date.parse('2026-12-22T10:00:00.400Z'))`). Derive every number from the system time in the test, not as a typed literal: `const END = Date.parse('2026-12-22T10:00:00.000Z')` (1797933600000), `const DAY = 86_400_000`, `const CEIL = END + 1000` (the end the route picks for 10:00:00.400Z). The numbers in brackets below are for the reader only:
  - `ends the window at end_ms` — `end_ms=${END}` (10:00:00.000Z, 1797933600000) → spy called with `(END - DAY, END, 300_000, …)`; `body.timeline.startMs === END - DAY` (1797847200000).
  - `answers as before without end_ms` — spy's end `=== CEIL` (1797933601000).
  - `refuses end_ms without range, before counting` — `?end_ms=${END}` → 400, `summary` and `timeline` spies not called.
  - `refuses end_ms that is not a whole second` — `${END + 1}`, `-1`, `abc`, `1.5e12`, 16 digits → 400 each, spies not called.
  - `refuses end_ms more than 5 minutes from this Mac's clock` — `END + 300_000` (299 600 ms ahead of the clock) and `END - 299_000` (299 400 ms behind it) → 200; `END + 301_000` and `END - 301_000` → 400.
- [ ] **Step 2: Run** `npx vitest run test/chat-usage-routes.test.ts` — Expect FAIL on the `end_ms` cases.
- [ ] **Step 3: Implement** in `src/viewer.ts`.
- [ ] **Step 4: Run** `npx vitest run test/chat-usage-routes.test.ts test/remote-routes.test.ts test/viewer-remote.test.ts` — Expect PASS.
- [ ] **Step 5: Commit** `usage: /api/usage?range= may end its window at end_ms (#787)`.

---

## PR 2: Main: the channel reads chats and usage

Dormant: the viewer does not ask these routes until PR 3 and PR 4.

### Task 2.1: two reads, their queries, floors and deadline

**Files:**
- Modify: `electron/all-channel.cjs` (`QUERY_RULES` `:32-36`, `route` `:38`, `ALL_ROUTES` from `:40`, `admit` from `:266`, `read` from `:303`, its timer `:317`), `electron/all-channel.d.cts`
- Test: `test/all-channel-table.test.ts`, `test/all-channel.test.ts`

**Interfaces:**
- Produces:
  - `AllQueryName` adds `'all' | 'usage' | 'range' | 'end_ms'`. `QUERY_RULES`: `all` and `usage` → value `=== '1'`; `range` → one of `24h`, `7d`, `30d`; `end_ms` → `/^\d{1,15}$/`.
  - `AllRoute` gains `queryFloors: Readonly<Record<string, string>>` (empty for release 1's routes) and `deadlineMs: number` (`4_500` unless given). `route(method, path, floor, query, { queryFloors, deadlineMs } = {})`.
  - Exports `USAGE_FLOOR = '3.9.0'`, `USAGE_END_FLOOR = '3.14.0'`. `RELEASE_FLOOR` stays `'2.25.2'` (the All view's availability is unchanged).
  - New entries: `route('GET', '/api/chats', FLOOR, ['all', 'usage'], { queryFloors: { usage: USAGE_FLOOR } })`, `route('GET', '/api/usage', USAGE_FLOOR, ['range', 'end_ms'], { queryFloors: { end_ms: USAGE_END_FLOOR }, deadlineMs: 11_000 })`. 16 reads, 19 writes.
  - `admit(entry, query)`: after the route's floor, each query name present that has a `queryFloors` entry the known version is below → `needs_update` (check 4, same word). A null version passes, as for routes. A query's refusal never changes `status().macs[].state` (that follows `RELEASE_FLOOR` only).
  - `read` arms its timer with `entry.deadlineMs` instead of `READ_MS`.

- [ ] **Step 1: Write the failing tests**:
  - `test/all-channel-table.test.ts`: update `lists exactly release 1's routes` to `lists exactly release 2's routes` (the 33 keys plus `GET /api/chats`, `GET /api/usage`); `pins each floor` adds `GET /api/chats: '2.12.0'`, `GET /api/usage: '3.9.0'` and the query floors `{ 'GET /api/chats': { usage: '3.9.0' }, 'GET /api/usage': { end_ms: '3.14.0' } }`, every other route `{}`; `pins the deadlines` (usage `11_000`, every other `4_500`); `names the query each route may carry` gains the two; in `refuses what is not in the table` drop the `GET /api/chats` line and add `routeFor('GET /api/chats', {}, { all: '0' })`, `{ usage: 'true' }`, `{ scope: 'attention' }`, `routeFor('GET /api/usage', {}, { range: '1h' })`, `{ end_ms: '1.5' }`, `{ end_ms: '1'.repeat(16) }` → null; `builds the hub-relative path` adds `routeFor('GET /api/usage', {}, { range: '24h', end_ms: '1766397600000' })` → `{ path: '/api/usage?range=24h&end_ms=1766397600000' }` and `routeFor('GET /api/chats', {}, { all: '1', usage: '1' })` → `{ path: '/api/chats?all=1&usage=1' }`. `every route is on the hub's REMOTE_ROUTES` covers the two without change.
  - `test/all-channel.test.ts`: `refuses a query below its floor and only that read` — version `3.13.1`: `GET /api/usage { range: '24h', end_ms }` → `needs_update` with 0 `hubFetch` calls; `{ range: '24h' }` → `ok`; version `3.8.0`: `GET /api/chats { usage: '1' }` → `needs_update`, `{}` → `ok`; version `null`: both pass; `status().macs[0].state === 'online'` throughout. `ends a usage read at 11 s and every other at 4.5 s` — fake `setTimeout`/`clearTimeout` as in `ends a read at 4.5 s`: a usage read still pending at 10 999 ms, `timeout` at 11 000 ms; a chats read `timeout` at 4 500 ms.
  - The 3.11.0 floor (Copilot's and OpenCode's parts) is not a constant in main: the hub sends those parts or leaves them out, and nothing in main or the viewer asks for them by version. It is a documented fact (the design's floor table) and its behaviour is pinned where the bodies are read: Task 4.1 `reads a body from 3.9 to 3.10 that has no Copilot or OpenCode part`. A constant that no code reads would fail `test/dead-exports.test.ts`.
- [ ] **Step 2: Run** `npx vitest run test/all-channel-table.test.ts test/all-channel.test.ts` — Expect FAIL.
- [ ] **Step 3: Implement** in `electron/all-channel.cjs` and its `.d.cts`.
- [ ] **Step 4: Run** them again plus `test/remote-routes.test.ts test/dead-exports.test.ts` — Expect PASS.
- [ ] **Step 5: Commit** `all view: the channel reads chats and usage, with floors per query and usage's 11 s`.

---

## PR 3: Viewer: fresh copies, and chats from both Macs

Dormant: the page reads `/api/all/chats` only from PR 5.

### Task 3.1: the fresh-copy rule

**Files:**
- Modify: `src/all-cache.ts` (`HubCache` `:66-70`, `createHubCache` `:79-321`, `admit` `:133-142`, `drop` `:126-131`)
- Test: `test/all-cache.test.ts`

**Interfaces:**
- Produces: `HubCache.fresh(mac: string, route: string, query: Record<string, string>, validate: (b: unknown) => boolean, opts: { slot: string; maxAgeMs: number; waitMs: number }): Promise<{ state: 'live' | 'stale' | 'missing'; body: unknown; readAt: number | null; query: Record<string, string> | null }>`.
- Rule (design, Lists without an ETag): one copy per `(mac, route, slot)`, held apart from `half`'s entries, least recently used out past `maxEntries`. Records `gone` → drop the Mac's copies (with `drop`), answer `missing`. A copy with `now() - readAt < maxAgeMs` → answer it at once, no read. Otherwise, while the Mac refreshes (`online` or `checking`): read `query` (no `If-None-Match`) through the same per-Mac queue as `half`, joining a read already running for that slot, and wait up to `waitMs`; a 200 that passes `validate` stores `{ body, readAt: now(), query }` and is answered; a failure, an invalid body or the wait running out answers the old copy if there is one, else `missing`. A Mac that does not refresh (offline but stale) answers its copy without a read, or `missing`. `state` is `live` or `stale` from `recordsOf`. A changed boot drops fresh copies with every other copy. `dirty()` does not touch them.
- `query` in the answer is the query the copy was read with (so a reused usage copy keeps its own `end_ms`).

- [ ] **Step 1: Write the failing tests** in `test/all-cache.test.ts` (fake channel with held promises, number clock, `vi.useFakeTimers()` for the waits):
  - `answers a copy under 15 s old without reading` — two `fresh` calls 14 999 ms apart, slot `'all=1'`: one channel read.
  - `reads again from 15 s and waits for it` — at 15 000 ms a second read; the answer, given after it resolves, has the new body and `readAt === 15_000 + t0`.
  - `falls back to the old copy when a fresh read fails or outlasts its wait` — the read answers `unreadable` → old body; the read is held and `waitMs` (11 000) passes → old body, state `live`; with no copy → `missing`.
  - `keeps one copy per slot` — slots `'range=24h'`, `''`, `'range=24h'` within 15 s: two reads, the third call reads nothing.
  - `keeps the query each copy was read with` — read with `{ range: '24h', end_ms: 'A' }`; a call 5 s later asking `end_ms: 'B'` answers `query.end_ms === 'A'` and makes no read.
  - `joins a read already running for the slot` — two calls while one read is held: one channel read.
  - `drops fresh copies when the Mac restarts, and when its records are gone`.
  - `answers a stale copy without reading while studio is offline`.
- [ ] **Step 2: Run** `npx vitest run test/all-cache.test.ts` — Expect FAIL.
- [ ] **Step 3: Implement** `fresh` in `src/all-cache.ts`.
- [ ] **Step 4: Run** it again — Expect PASS.
- [ ] **Step 5: Commit** `all view: lists with no ETag reuse a copy under 15 s and otherwise read again`.

### Task 3.2: `GET /api/all/chats`

**Files:**
- Create: `src/all-version.ts`
- Modify: `src/all-ids.ts`, `src/all-merge.ts` (`MERGES` `:231-246`), `src/all-routes.ts` (`QUERIES` `:37-41`, `read` `:135-150`), `test/all-fixtures.ts` (`viewerOf(db, opts?: Partial<ViewerOptions>)`, new `fakeChatIndex(chats)`), `test/remote-routes.test.ts` (`ALL_LOOPBACK` gains `'GET /api/all/chats'`)
- Test: `test/all-ids.test.ts`, `test/all-merge.test.ts`, `test/all-routes.test.ts`, `test/all-version.test.ts` (new)

**Interfaces:**
- Consumes: Task 3.1 `fresh`; Task 2.1's route key `'GET /api/chats'`; the status route's `macs[].version`.
- Produces:
  - `prefixChat(hub8: string, chat: object)`: `id` and `session` (string only) prefixed, `mac: hub8` set last; `markThis` on the laptop's.
  - `MERGES['/api/chats'] = { validate: chatsBody, merge: mergeChats }`. `chatsBody`: `chats` an array whose every entry has string `id` and `tool` and, if present, a string `session`; `counts` with the five numbers `total`, `hidden`, `claude`, `copilot`, `live`; `truncated` boolean; `retention.claudeDays` a number. `mergeChats`: `chats` concatenated and sorted `lastActiveAt` descending, no time last, then `id` (the `chatsResponse` rule); `counts` added field by field; `truncated` true when any half's is; `retention` the laptop's.
  - `src/all-version.ts` (a viewer-side mirror of main's version rule): `USAGE_FLOOR = '3.9.0'` and `meetsVersion(version: string | null | undefined, floor: string): boolean`. As main's `meetsFloor`: a version not known (`null`, `undefined`) meets any floor; a string that is not plain `x.y.z` does not; otherwise the three numbers compare as numbers (`3.10.0` is above `3.9.0`). Task 4.1 adds the other constants to this file.
  - `QUERIES['/api/chats'] = ['all', 'usage']`. `FRESH_WAIT_MS = { '/api/chats': 4_500, '/api/usage': 11_000 }` (exported from `src/all-routes.ts`; Task 4.2 uses its usage entry). A route in `FRESH_WAIT_MS` reads its hub halves with `cache.fresh(mac, route, queryFor(mac), validate, { slot: <that query string without end_ms>, maxAgeMs: 15_000, waitMs: FRESH_WAIT_MS[path] })` instead of `half`. A merged answer whose laptop route sent no ETag carries `Cache-Control: no-store` and no ETag.
  - `queryFor(mac)` for `/api/chats`: the page's query, except that `usage` is left out of a Mac whose known version is below `USAGE_FLOOR` (`!meetsVersion(mac.version, USAGE_FLOOR)`). So a studio from 2.25.2 to below 3.9.0, which release 1 already shows, still lists its chats, with no Tokens fact, instead of having the whole read refused by the channel's per-query floor. A studio whose version is not known yet is asked with `usage` (the channel lets it through; an older hub ignores the query). This Mac's own read keeps `usage`.

- [ ] **Step 1: Write the failing tests**:
  - `test/all-ids.test.ts`: `prefixes a chat's id and session and sets mac last` (`ab12cd34_0f1e2d3c-…`, a chat arriving with `mac: 'this'` comes out `mac: 'ab12cd34'`; `cwd`, `project`, `pr` unchanged).
  - `test/all-merge.test.ts`: `lists both Macs' chats newest first` (interleaved `lastActiveAt`, a chat with none last); `adds counts field by field, takes truncated from either Mac and claudeDays from This Mac` (laptop `claudeDays: 30`, studio `14` → `30`); `refuses a chats body with a chat that has no id` (validator false for `{ chats: [{ tool: 'claude' }], … }`); `merges three halves`.
  - `test/all-routes.test.ts` (two `viewerOf` with `fakeChatIndex`): `merges /api/all/chats from both Macs` (studio chat `ab12cd34_<uuid>`, `mac`); `passes all and usage to both Macs` (each side saw `?all=1&usage=1`); `keeps studio's chats when studio is below 3.9.0` (studio's status version `3.8.0`: its channel read saw `?all=1` only, its chats are in the list with no `usage` field, the header says `ab12cd34=live`, the laptop's read still saw `usage=1`; at `3.9.0` and at `3.10.0` studio is asked with `usage=1`; at `null` it is asked with `usage=1`); `answers no-store and no ETag`; `answers the laptop half alone when studio's chats body is bad` (`x-agent-inbox-all: ab12cd34=missing`); `reads studio's chats again after 15 s` (clock +15 000 → one more channel read); `waits no longer than 4.5 s for studio's chats` (held read: the answer comes at 4 500 ms with the laptop half); `pins each fresh wait to the channel's deadline` (for each key of `FRESH_WAIT_MS`, `electron/all-channel.cjs`'s `ALL_ROUTES` entry for `GET <key>` has the same `deadlineMs`; imports both).
  - `test/all-version.test.ts`: `meetsVersion` table (`null` and `undefined` pass; `'3.8.0'` below `'3.9.0'`; `'3.9.0'` and `'3.10.0'` meet it; `'3.9'`, `'x'`, `'3.9.0-rc1'` do not); `mirrors main's floor` (`USAGE_FLOOR` equals `electron/all-channel.cjs`'s).
  - `test/remote-routes.test.ts`: `classifies every /api/all route as loopback-only` with `GET /api/all/chats` in `ALL_LOOPBACK`.
- [ ] **Step 2: Run** `npx vitest run test/all-ids.test.ts test/all-merge.test.ts test/all-routes.test.ts test/all-version.test.ts test/remote-routes.test.ts` — Expect FAIL.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** them again plus `test/prstate.test.ts test/dead-exports.test.ts test/all-cache.test.ts` — Expect PASS.
- [ ] **Step 5: Commit** `all view: chats from both Macs on /api/all/chats`.

---

## PR 4: Viewer: usage from both Macs

Dormant: the page reads `/api/all/usage` only from PR 6.

### Task 4.1: adding two Macs' figures

**Files:**
- Create: `src/all-usage.ts`
- Modify: `src/all-version.ts` (Task 3.2's file)
- Test: `test/all-usage.test.ts` (new), `test/all-version.test.ts`

**Interfaces:**
- Produces (all pure):
  - In `src/all-version.ts`, beside `USAGE_FLOOR`: `USAGE_END_FLOOR = '3.14.0'`, `END_SKEW_MS = 300_000` (the hub's own limit, mirrored from `src/viewer.ts`'s `USAGE_END_SKEW_MS`) and `END_MARGIN_MS = 10_000`. The viewer asks only while `Math.abs(clock_offset_ms) <= END_SKEW_MS - END_MARGIN_MS` (290 000 ms): the offset comes from a Date header read to the second, the viewer's end is its clock rounded up by as much as 999 ms, and the request takes time, so a clock 299 999 ms apart could have the hub answer 400. A 400 at the very edge anyway reads `not_counted`, which is the safe word.
  - `usageBody(body: unknown): boolean` — `claude` with `today`, `week`, `chats`, `counting`, `uncounted`; optional `copilot`, `opencode` of the same shape; `models` an object; optional `timeline` with finite `startMs`, `bucketMs > 0` and `projects` whose `in`/`out` arrays all have one length.
  - `addTimelines(laptop: Timeline, hub: Timeline): { ok: true; timeline: Timeline } | { ok: false; why: 'update' | 'not_counted' }` — `update` when `startMs`, `bucketMs` or the bucket count differ (a body on another window); `not_counted` when the hub's count gave up (`chats === 0 && uncounted > 0` with no project, the stalled answer `src/viewer.ts:1434`). Otherwise per project `in`/`out` added index by index and `uncounted` added. The same is done for each part: Claude Code (the top level), `copilot` and `opencode`. A part or project only one Mac has is kept as that Mac's. Every part present on both Macs, and the top level, keeps the whole shape `src/copilot-usage.ts`'s `ToolTimeline` has and `readPart` in `public/dash-tokens.js` demands: `total` and `chats` added, `counting` true when either Mac's is, `uncounted` added (a part with any of these missing is dropped silently by `readTimelineBody`).
  - `projectTokens(timeline): Record<string, number>` — per project, `in + out` over every bucket and every tool.
  - `type UsageMac = { mac: 'this' | string; added: boolean; why: null | 'update' | 'not_counted' | 'away'; tokens: Record<string, number> | null }`.
- [ ] **Step 1: Write the failing tests** in `test/all-usage.test.ts`: `adds per project and tool on the same grid` (garden on both, orchard Copilot on studio only; literal arrays, e.g. garden Claude `in` `[1, 2]` + `[10, 20]` → `[11, 22]`); `says update for another window` (startMs off by 1000; bucketMs 300 000 vs 1 800 000; 288 vs 287 buckets); `says not_counted for a count that gave up` (`{ startMs, bucketMs, projects: {}, total: { in: 0, out: 0 }, chats: 0, counting: false, uncounted: 1 }`); `counts while either Mac counts`; `keeps a part only one Mac has`; `projectTokens` literal; `keeps Copilot's whole shape when both Macs have it` (Copilot on both: the added part has `total`, `chats`, `counting`, `uncounted` and `projects`, and `readTimelineBody` from `public/dash-tokens.js` still returns the part); `reads a body from 3.9 to 3.10 that has no Copilot or OpenCode part` (`usageBody` accepts it; `addTimelines` keeps This Mac's Copilot part untouched; this is the 3.11.0 floor's pin); `refuses a usage body of another shape` (`usageBody({})`, uneven arrays). In `test/all-version.test.ts`: `mirrors the floors and the skew` (`USAGE_FLOOR`, `USAGE_END_FLOOR` equal `electron/all-channel.cjs`'s, `END_SKEW_MS === 300_000`, and the hub's `USAGE_END_SKEW_MS` is read from `src/viewer.ts`'s source text).
- [ ] **Step 2: Run** `npx vitest run test/all-usage.test.ts test/all-version.test.ts` — Expect FAIL.
- [ ] **Step 3: Implement** `src/all-usage.ts` and the constants.
- [ ] **Step 4: Run** them again — Expect PASS.
- [ ] **Step 5: Commit** `all view: add two Macs' token timelines only on one grid`.

### Task 4.2: `GET /api/all/usage`

**Files:**
- Modify: `src/all-routes.ts`, `test/remote-routes.test.ts` (`ALL_LOOPBACK` gains `'GET /api/all/usage'`), `test/all-fixtures.ts` (`fakeUsage(timeline, opts)`: a `chatUsage` stand-in whose `timeline(start, end, bucketMs)` answers fixed figures on the grid it is asked, or, with `ignoresEnd`, on its own end)
- Test: `test/all-usage-route.test.ts` (new)

**Interfaces:**
- Consumes: Task 3.1 `fresh`, Task 3.2's `FRESH_WAIT_MS` and `meetsVersion`, Task 4.1, the status route's `version` and `clock_offset_ms`.
- Produces: `GET /api/all/usage[?range=…]`. Only `range` is taken from the page; an `end_ms` or any other query from the page is dropped. A bad `range` answers the laptop route's own 400. `Cache-Control: no-store`, no ETag.
  - **No range (the panel):** the laptop's body plus `hubs: Array<{ mac: string; state: 'live' | 'stale'; why: null | 'update' | 'not_counted'; body: unknown | null }>`, one per Mac whose records are not `gone`. A known version below `USAGE_FLOOR` (`!meetsVersion(version, USAGE_FLOOR)`, Task 3.2) → `why: 'update'`, not asked. Otherwise `fresh(mac, 'GET /api/usage', {}, usageBody, { slot: '', maxAgeMs: 15_000, waitMs: FRESH_WAIT_MS['/api/usage'] })`; `missing` → `why: 'not_counted'`; else `body` is studio's own body, untouched.
  - **With range (the card):** `end = Math.ceil(now() / 1000) * 1000`. Studio's `why`, decided in this order: records not `live` → `away` (not asked); a known version below `USAGE_END_FLOOR` (`!meetsVersion(version, USAGE_END_FLOOR)`) → `update` (not asked); `Math.abs(clock_offset_ms) > END_SKEW_MS - END_MARGIN_MS` → `not_counted` (not asked; a null offset asks); then `fresh(mac, 'GET /api/usage', { range, end_ms: String(end) }, usageBody, { slot: `range=${range}`, maxAgeMs: 15_000, waitMs: FRESH_WAIT_MS['/api/usage'] })`; `missing` → `not_counted`; the copy's own `end = Number(copy.query.end_ms)`; studio's `timeline.startMs !== copyEnd - range ms` → `update` (a hub that ignored `end_ms`). With a usable studio body the laptop half is `local('/api/usage?range=<r>&end_ms=<copyEnd>')`; a 400 there (a fallback copy older than 5 minutes) → studio `not_counted` and the laptop half read with `end`. `addTimelines` decides `added` or its `why`. Without studio added, the laptop half is read with `end`. The answer: the laptop body with `timeline` (added or the laptop's own) and `usage_macs: UsageMac[]`, This Mac first; `tokens` is `projectTokens` of each Mac's own timeline when added, else null.

- [ ] **Step 1: Write the failing tests** in `test/all-usage-route.test.ts` (two `viewerOf` with `fakeUsage`, `fakeChannel` with `version` and `clock_offset_ms`, number clock):
  - `adds studio's figures on one window` — `range=24h`: `timeline.projects.garden.in` is the sum; `usage_macs` `[{ mac: 'this', added: true, … }, { mac: 'ab12cd34', added: true, why: null, tokens: { garden: …, orchard: … } }]`.
  - `asks studio and the laptop with the same end` — the hub's request carried `end_ms === String(Math.ceil(now / 1000) * 1000)`; the laptop's `local` URL carried the same.
  - `adds a reused studio copy on its own window` — call at T, again at T + 10 000: one hub read; the second call's laptop `local` URL carries T's end.
  - `does not ask a studio below its floor` — version `3.13.1` → `why: 'update'`, 0 channel reads, `timeline` the laptop's.
  - `treats a studio that ignored end_ms as below its floor` — version `null`, `fakeUsage({ ignoresEnd: true })` answering on an end 2 000 ms later → `why: 'update'`, not added.
  - `does not ask when the clocks are near or past 5 minutes apart` — `clock_offset_ms: 290_001`, `-290_001` and `300_001` → `not_counted`, 0 reads; `289_999` and `-289_999` → asked and added; `null` → asked.
  - `says not_counted for an unreadable body, a read past 11 s and a count that gave up`.
  - `says away while studio is checking, offline or gone, and asks nothing`.
  - `drops an end_ms the page sends` — `?range=24h&end_ms=1` → 200, both sides asked with the viewer's end.
  - `answers the panel with studio's own body` — no range: `hubs[0].body` deep-equals studio's `/api/usage` body; version `3.8.0` → `why: 'update'`, not asked.
  - `keeps the card's and the panel's studio copies apart` — `range=24h`, no range, `range=24h` within 15 s: two hub reads.
  - `answers no-store and no ETag`.
  - In `test/remote-routes.test.ts`, `GET /api/all/usage` joins `ALL_LOOPBACK`.
- [ ] **Step 2: Run** `npx vitest run test/all-usage-route.test.ts test/remote-routes.test.ts` — Expect FAIL.
- [ ] **Step 3: Implement** the route in `src/all-routes.ts`.
- [ ] **Step 4: Run** them again plus `test/all-routes.test.ts test/all-usage.test.ts test/prstate.test.ts test/dead-exports.test.ts` — Expect PASS.
- [ ] **Step 5: Commit** `all view: usage from both Macs, added on one window or said why not`.

---

## PR 5: Page: chats from both Macs (pictures A, B)

Visible in All on merge. Everything here must match pictures A and B.

### Task 5.1: the page reads both Macs' chats

**Files:**
- Modify: `public/all-view.js` (`ALL_READS` `:15-19`), `public/app.js` (`chatsView`'s `fetch` `:1004-1007` through a new `allFetch(url, init)`, beside `pageFetch` `:206-209`), `public/chats.js` (`readChat` keeps `mac`), `test/dom/all-page.ts` (`bootAll(…, { laptopChats, studioChats })` builds both viewers with `fakeChatIndex`)
- Test: `test/all-view.test.ts`, `test/dom/all-chats.test.ts` (new)

**Interfaces:**
- Produces: `ALL_READS` gains `'/api/chats'` (not `/api/usage` yet: PR 6). `allFetch(url, init?)`: `const target = allView.url(url); return fetch(target, allView.init(target, init))`; the guest branch at `:1007` stays first. `readChat` copies `mac` when it is `'this'` or 8 hex.
- [ ] **Step 1: Write the failing tests**: `test/all-view.test.ts`: `rewrites the chats read with its query` (`/api/chats?all=1&usage=1` → `/api/all/chats?all=1&usage=1`; off → unchanged); `/api/usage` stays unchanged (the pin at `:73`, `expect(allView.url('/api/usage?range=24h')).toBe('/api/usage?range=24h')`, keeps passing in this PR), and the pin at `:74` becomes `expect(ALL_READS).toHaveLength(15)` (release 1's 14 plus `/api/chats`). `test/dom/all-chats.test.ts`: `lists both Macs' chats newest first` (picture A's seven rows: `Map the drip line layout` studio 1m, `Draft the watering schedule` 2m, `Write up the pear pruning` studio 38m, `Sort the pantry list` 1h, `Price a new worktop` studio 2h, `Fix seed tray` studio 4h, `Fix seed tray` 5h); `reads /api/all/chats in All and /api/chats on This Mac`.
- [ ] **Step 2: Run** `npx vitest run test/all-view.test.ts test/dom/all-chats.test.ts` — Expect FAIL.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** them again plus `test/dom/chats-tab.test.ts test/dom/ux-find-chats.test.ts test/chats-model.test.ts` — Expect PASS.
- [ ] **Step 5: Commit** `all view: Find's chats read both Macs`.

### Task 5.2: what a studio chat shows

**Files:**
- Modify: `public/all-view.js` (`present(mac)`), `public/chats.js` (`inferHome` `:148`: new `inferHomes`; `resumeControl` `:195-203`: new `studioResumeControl`), `public/chats-view.js` (`installChatsView` gains `mac: { on(): boolean; label(mac): string | null; grey(record): object | null }`; `beginPaint` `:363-388`, `slotKind` `:393`, `paintCopy` `:395-401`, `copy` `:222-232`, `buildBody` `:456-472`, `paintBody` `:549-617`, `paintContinue`), `public/find.js` (`chatRows` `:145-150`, chat search adds the Mac label in All), `public/app.js` (chip text `:10167`; chat rows' chips and grey `:10384-10398`; `installChatsView` gets `mac`), `public/style.css` (`#findList.find-macs { --find-project: var(--find-project-mac); }`), `test/dom/all-hub-only.test.ts` (`:214` now `Chats`)
- Test: `test/chats-model.test.ts`, `test/dom/all-chats.test.ts`, `test/launch-electron.test.ts`

**Interfaces:**
- Produces:
  - `inferHomes(chats): Map<string, string | null>` — `inferHome` over each Mac's chats on their own, keyed by `macOf(chat)`. Every caller of `inferHome` on a list (`chats-view.js beginPaint`, `find.js chatRows`, `filterChats`) passes the chat's own Mac's home.
  - `studioResumeControl(chat, label): { command: string | null; title: string }` — `resumeControl({ ...chat, id: unprefixed(chat.id) })`; with a command, `title` is `[command, \`Run on ${label}.\`, ...(chat.live ? [LIVE_WARNING] : [])].join('\n')`; without, the same reason titles as `resumeControl`.
  - In `chats-view.js`, for a chat that is not `isThis`: `slotKind` is always `'copy'`; `drivenByKey` is `NOT_DRIVEN` (no `chatLaunch` lookup); `copy` writes `studioResumeControl`'s command; `paintCopy` uses its title; `paintContinue` draws nothing; `resumeChat` returns without calling the bridge; `paintBody` shows the fact `Mac` (a new `dt`/`dd.chats-mac` right after Tool, hidden for This Mac's chats) with the label, the Folder `displayFolder(cwd, homeOfMac) + ' (on <label>)'` and its title `<cwd> (on <label>)`. Jump to session stays (a merged session id, no bridge).
  - Chips on chat rows: `chipsFor(chatRecords, chatTitleKey)` where `chatTitleKey(chat)` is `` `t:${chat.title}` `` for a non-empty string title and `` `id:${chat.tool}:${chat.id}` `` otherwise (so an untitled chat never clashes; case counts). Studio chat rows grey with `macGrey`, Copy resume disabled with the reason.
  - The Chats chip reads `Chats` in All. `#findList` gets `find-macs` while `allView.on()`.
  - **Leaving after 10 minutes.** The page reads chats only on entering Find, on Refresh and while a count runs, never on the 3 s tick, so the viewer dropping a `gone` Mac's copy (Task 3.1) is never seen by a list already on screen. `allView.live(mac)` is `records !== 'stale'` and so reads true for `gone`. So the page does the dropping: a new `allView.present(mac)` is `mac === 'this'` or the status lists that Mac with `records` `live` or `stale` (a Mac the status does not list, or lists as `gone`, is not present); `chatRows`, the counts (Show all's number, the tool toggle's counts) and `filterChats` take only chats whose Mac is present, on every paint. The list repaints from the same place that repaints Find's other rows when the 3 s snapshot's status changes a Mac's `records`, so studio's chats leave the screen when its records go `gone` without any re-read. `allView.live` keeps its meaning (greyed or not); present-but-not-live chats grey, as above.
  - Find's chat search matches the Mac's label while All is on (`studio` finds studio's chats; `This Mac` This Mac's).
- [ ] **Step 1: Write the failing tests**:
  - `test/chats-model.test.ts`: `builds a studio chat's command from its own id` (`{ id: 'ab12cd34_0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b', tool: 'claude', cwd: '/Users/owner/garden', hidden: [], live: false }` → command `cd '/Users/owner/garden' && claude --resume 0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b`, title lines exactly `[command, 'Run on studio.']`; `live: true` adds `LIVE_WARNING` as the third line; Copilot gives `copilot --resume=<uuid>`); `resumeCommand refuses a prefixed id` (null; regression pin, `chats.js` already refuses a non-UUID, so this passes before the change); `never reads studio's folder as This Mac's when both homes are /Users/owner` (Review Focus 1: laptop chats in `/Users/owner/kitchen`, studio in `/Users/owner/garden` → each home `/Users/owner`; and studio `/Users/other/garden` beside laptop `/Users/owner/kitchen` → laptop's home stays `/Users/owner`, studio's `/Users/other`).
  - `test/dom/all-chats.test.ts` (every press pointerdown/up/click as `test/dom/press-link.ts`): `chips studio's chats and This Mac's only on an exact title clash` (both `Fix seed tray` chipped; studio `fix seed tray` with laptop `Fix seed tray` → no `This Mac` chip; two untitled chats → none); `offers Copy resume on a studio chat and Resume only on This Mac's`; `copies studio's command with its own id` (clipboard equals the command above; `agentInboxChats.resume` never called; the button's `title` lines as above); `opens a studio chat with Mac: studio after Tool and its folder on studio` (the visible `dt` texts begin `['Tool', 'Mac', 'Branch', 'Folder']`; Folder `~/garden (on studio)`, its title `/Users/owner/garden (on studio)`; no `.chats-continue`, `.chats-show` or `.chats-resume` in the body; `.chats-jump` present for the live chat); `jumps to a studio chat's session` (lands on the merged `ab12cd34_…` session card); `heads the list Chats in All`; `adds both Macs' hidden chats to Show all's count`; `greys studio's chats while it is offline, with Copy resume off`; `drops studio's chats when its records go gone, with no chats re-read` (open Find with studio's chats on screen, take studio offline, move the clock 10 minutes and let the status tick run: the rows, the Show all count and the tool counts no longer include studio's, and the chats route was asked no more than once); `finds studio's chats by typing studio`; `widens the project column in All` (CSS pin: the rule above exists, and `.find-slot`'s `right` still reads `var(--find-project)`).
  - `test/launch-electron.test.ts`: `the preload refuses Resume and Continue here for a prefixed id` (regression pin, passes before the change: the preload already requires a UUID, `setup-preload.cjs:442-473`; it stays so the page's `resumeChat` guard is never the only one) (`agentInboxChats.resume({ tool, id: 'ab12cd34_<uuid>' })` and `continueChat({ …, id: 'ab12cd34_<uuid>' })` answer their `invalid` refusal with no IPC call).
- [ ] **Step 2: Run** `npx vitest run test/chats-model.test.ts test/dom/all-chats.test.ts test/launch-electron.test.ts` — Expect FAIL, except the tests marked regression pins, which pass already: their green is not proof the change works.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** them again plus `test/dom/all-hub-only.test.ts test/dom/chats-resume.test.ts test/dom/chats-continue.test.ts test/dom/chats-jump.test.ts test/dom/ux-find-chats.test.ts test/dom/ux-find-chats-followups.test.ts test/chats-style.test.ts test/look-shape.test.ts test/look-stray.test.ts` — Expect PASS.
- [ ] **Step 5: Commit** `all view: a studio chat says its Mac and copies the command to run there`.

---

## PR 6: Page: usage per Mac and added (pictures C, D, E)

Visible in All on merge. Both tasks land in one PR: Task 6.1 sends Home's card read through All, and only Task 6.2 draws the added answer right.

### Task 6.1: the usage panel, one block per Mac

**Files:**
- Modify: `public/all-view.js` (`ALL_READS` adds `'/api/usage'`; `macEntry` `:74-83` keeps `clock_offset_ms` as `clockOffsetMs`), `public/app.js` (`dashUsage`'s `fetch` `:220` through `allFetch`; `installChatsView` gets `macs: () => allView.status()?.macs ?? []`), `public/usage.js` (`panelTitle(label)`, `readUsageHubs(body)`), `public/chats-view.js` (`buildPanel` `:661-690`, `paintPanel` `:700-719`: one block per Mac in one `section` host; Refresh only in the first block, the others keep an invisible spacer so their `read … ago` lines up, as picture C), `test/all-view.test.ts` (`:73` now rewrites; `:74` becomes `toHaveLength(16)`), `test/dom/all-page.ts` and `test/all-fixtures.ts` (`bootAll` gains `laptopUsage`, `studioUsage` (each a `fakeUsage` figure set), `studioVersion` (the studio entry's `version` in the channel stand-in's status) and `clockOffsetMs` (its `clock_offset_ms`); `fakeUsage` is Task 4.2's)
- Test: `test/dom/all-usage.test.ts` (new), `test/usage-model.test.ts`

**Interfaces:**
- Produces: `panelTitle(label: string | null)` → `'Usage on this Mac'` for null, else `` `Usage on ${label}` ``. `readUsageHubs(body): Array<{ mac: string; state: 'live' | 'stale'; why: null | 'update' | 'not_counted'; usage: ReturnType<typeof readUsageBody> }>` ([] outside All). Studio's block: `panelView(usage, nowMs + clockOffsetMs)` (its `readAt` is on studio's clock); greyed (`state: 'stale'`) it carries `mac-stale` and `last read 9:42` (`macGrey`) in place of `read … ago`; `why: 'update'` draws the one line `studio: update to add its figures`; `why: 'not_counted'` the line `not counted`.
- [ ] **Step 1: Write the failing tests**: `test/usage-model.test.ts`: `panelTitle`, `readUsageHubs` table (bad entries dropped). `test/dom/all-usage.test.ts`: `draws Usage on this Mac, then Usage on studio` (titles and `aria-label`s); `gives each block its own read time` (studio `readAt` 60 s before studio's now, `clock_offset_ms: -120_000` → studio block `read 1 min ago`, not `read 3 min ago`); `has one Refresh that reads both` (press it with the clock 15 s on: one `/api/all/usage` read, one more channel read); `never adds the blocks` (studio's `today 1.3M in · 19k out` only in its own block); `says studio: update to add its figures below 3.9.0`; `has no Copilot row for a 3.10 studio`; `greys studio's block with last read while offline`; `says not counted when studio's body could not be read`. `test/all-view.test.ts`: `/api/usage` and `/api/usage?range=24h` now rewrite while on (the `:73` expectation changes to `/api/all/usage?range=24h`), and `ALL_READS` has length 16 at `:74`.
- [ ] **Step 2: Run** `npx vitest run test/usage-model.test.ts test/dom/all-usage.test.ts test/all-view.test.ts` — Expect FAIL.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** them again plus `test/dom/chats-usage.test.ts test/look-shape.test.ts test/look-stray.test.ts` — Expect PASS.
- [ ] **Step 5: Commit** `all view: the usage panel shows each Mac's own block`.

### Task 6.2: Home's card adds both Macs, or says why not

**Files:**
- Modify: `public/dash-tokens.js` (`readUsageMacs(body)`, `splitTitle`, `studioToolLine`; `sumText` `:278-288` unchanged), `public/usage.js` (`formatTokensSplit`), `public/dash-usage.js` (`read` `:39-80` keeps `usage_macs` on the reply), `public/app.js` (`paintDashUsage` `:4092-4107`; `renderDashTools` `:4016-4032` takes an entry's `joiner`; `dashUsage.reset()` on an All mode change and when studio's `state` or `version` changes, beside `:14898`), `test/dom/all-hub-only.test.ts` (`:215`)
- Test: `test/dash-tokens.test.ts`, `test/usage-model.test.ts`, `test/dash-usage.test.ts`, `test/dom/all-usage.test.ts`

**Interfaces:**
- Produces:
  - `readUsageMacs(body): UsageMac[] | null` (null when absent or malformed); `dash-usage.js` stores `entry.reply = timeline && { ...timeline, macs: readUsageMacs(body) }`.
  - `formatTokensSplit(n)`: as `formatTokens`, but two decimals, rounded down, under 10 of a unit: `1_925_000 → '1.92M'`, `1_983_400 → '1.98M'`, `577_500 → '577k'`, `4_100 → '4.1k'`, `950 → '950'`.
  - `splitTitle(macs, include, labelOf): string` — `` `${labelOf(mac)} ${formatTokensSplit(sum)}` `` per Mac in order, joined with ` · `, each sum over the projects `include` keeps; `labelOf('this') === 'This Mac'`.
  - In All, the card: studio `added` → `sumText(figure, { mac: null })` and the sum's `title` is `splitTitle(...)`; else `sumText(figure, { mac: 'This Mac' })`, no title, and for `why: 'update'` or `'not_counted'` one more tools-line entry `{ name: label, rest: 'update to add its figures' | 'not counted', joiner: ': ' }`; for `away`, no entry. Outside All nothing changes.
- [ ] **Step 1: Write the failing tests**: `test/usage-model.test.ts`: `formatTokensSplit` table above. `test/dash-tokens.test.ts`: `readUsageMacs` table; `splitTitle` gives `This Mac 1.92M · studio 1.98M`, and leaves out a closed project. `test/dash-usage.test.ts`: `keeps each Mac's part of the reply`. `test/dom/all-usage.test.ts`: `adds both Macs on Home's card` (picture D: `.dash-ribbon-sum` text ` of agent time · 3.9M tokens`, its `title` `This Mac 1.92M · studio 1.98M`, Claude Code's line ends `2.9M tokens`, orchard's tail ends `· 577k`); `keeps This Mac's tokens and says studio: update to add its figures` (picture E: sum ` of agent time · This Mac: 1.9M tokens`, a `.dash-ribbon-tool` whose `.dash-ribbon-tool-name` is `studio` and whose text is `studio: update to add its figures`, orchard's tail ends `· —`); `says studio: not counted when its figures could not be used`; `shows This Mac's tokens with no studio line while studio is offline`; `drops its figures when All is chosen or left, and when studio's state or version changes` (each change → the next paint reads again and shows `calculating…` until it lands); `asks nothing while counting is off` (regression pin, passes before the change: the card already reads nothing with the setting off). `test/dom/all-hub-only.test.ts:215` follows (the added case).
- [ ] **Step 2: Run** `npx vitest run test/usage-model.test.ts test/dash-tokens.test.ts test/dash-usage.test.ts test/dom/all-usage.test.ts` — Expect FAIL, except the regression pin named above.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** them again plus `test/dom/all-hub-only.test.ts test/dom/dashboard-hours-tokens.test.ts test/dom/dashboard-ribbon.test.ts test/dashboard-tokens.test.ts test/dashboard-hours-tokens-style.test.ts` — Expect PASS.
- [ ] **Step 5: Commit** `all view: Home's card adds both Macs' tokens, or says why it cannot`.

---

## PR 7: Main: Open desk and files from the All window (dormant)

Dormant: the laptop window's preload is not changed until PR 8, so no page reaches the new channels. This PR and PR 8 carry security rule 2's narrowed part; a reviewer goes through both before any release.

### Task 7.1: the All window's own press gate

**Files:**
- Modify: `electron/main.cjs` (beside `relayPress` `:1029-1035`; the window's `input-event` listener `:1642`)
- Test: `test/main-ipc.test.ts`

**Interfaces:**
- Consumes: `createPressGate` (`electron/relay-client.cjs:232`), unchanged.
- Produces: `const allPress = createPressGate()`, recorded by the window's one `input-event` listener (`main.cjs:1642`), which becomes a block that records into `relayPress` and then `allPress`; `allPressFrom(event): boolean` — the sender is `linkWindow.webContents` and `allPress.take(win.webContents.isFocused())`. One gate for Open desk and files; the relay keeps its own.
- [ ] **Step 1: Write the failing tests** in `test/main-ipc.test.ts`: `a press in the window opens one desk or file, once` (record a `mouseDown`, take → true, take again → false); `a relay press does not spend it, nor it the relay's`; `refuses a press older than 5 s, from another sender, or in an unfocused window`; `a mouse move is not a press`. These four reach `allPressFrom` directly with `main.evaluate`, after `linkWindow` is the harness window (line 280): `main.evaluate('allPress.record({ type: \'mouseDown\' })')`, then `main.evaluate('allPressFrom({ sender: linkWindow.webContents })')`. The harness never runs `createWindow` (`app.whenReady()` does not resolve), so none of them shows that the real window feeds the gate. `the window's input-event listener feeds both gates` is a source pin, as the `ipcMain` pins at `:315-322` are: `read('electron/main.cjs')` contains `win.webContents.on('input-event', (_event, input) => {` followed, in that block, by `relayPress.record(input)` and `allPress.record(input)`, and no other `input-event` listener is added.
- [ ] **Step 2: Run** `npx vitest run test/main-ipc.test.ts` — Expect FAIL.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** it again plus `test/relay-preload.test.ts` — Expect PASS.
- [ ] **Step 5: Commit** `all view: the window keeps its own fresh press for Open desk and files`.

### Task 7.2: Open desk from the All window

**Files:**
- Modify: `electron/desk-open.cjs` (`createDeskOpen` `:141-298`), `electron/desk-open.d.cts`
- Test: `test/desk-open.test.ts` (new block `createDeskOpen: from the All window`)

**Interfaces:**
- Produces:
  - Options gain `allWindow?: () => { owns(event): boolean; showsAll(): boolean; takePress(event): boolean } | null` and `connection?: () => Record<string, unknown> | null` (the connection's state, `remoteConnect.connection()`: `createDeskOpen` is given no controller today, only `storedHub`, `hubFetch` and `hubBase`).
  - `ALL_SESSION = /^([0-9a-f]{8})_([A-Za-z0-9][A-Za-z0-9_.:-]{0,127})$/` (exported for the page's mirror).
  - `openFromAll(event, args): Promise<{ ok: true; notice?: string } | { ok: false; reason }>`, in this order: `allWindow()?.owns(event)` else `unavailable`; `showsAll()` else `unavailable`; `storedHub()` read, `guest === true` or unreadable → `unavailable`; `args` exactly `[{ session }]` and `session` matches `ALL_SESSION` else `bad_request`; `takePress(event)` else `no_gesture`; `inFlight || !mayOpen(t)` (the same `opens` and `inFlight` as `open`) else `busy`; `connection()` (the new option) has `mode: 'hub'`, `id === prefix`, `state: 'online'` and `hubBase(prefix)` is a string, else `unreachable`; then `openChecked(prefix, bareSession)` (which answers `no_command` first). The first four refusals log nothing, as `open`'s first three.
  - `availableFromAll(event, args): Promise<{ open: boolean }>` — `{ open: true }` only with no argument, from the owned window showing All, an owner pairing, a valid stored command for the stored hub, that hub connected and online and `hubBase` a string.
- [ ] **Step 1: Write the failing tests** (the existing fakes: `hubFetch` answering `/api/activity`, a recorded `terminal.run`, a scratch `scriptDir`):
  - `opens studio's desk from a prefixed session, the prefix stripped` — `{ session: 'ab12cd34_studio-garden-1' }`; the activity row `session: 'studio-garden-1'`, `desk: 'garden-2'` → `{ ok: true }`, one script naming `garden-2`.
  - `refuses each check in order, with its word` — a table, each row breaking one check and every later spy unchanged: not owned → `unavailable`; not All → `unavailable`; guest, and a `storedHub` that throws → `unavailable`; `{ session: 'studio-garden-1' }`, `{ session: 'AB12CD34_x' }`, `{ session: 'ab12cd34_x', extra: 1 }`, two arguments → `bad_request`; no press, unfocused → `no_gesture`; a second open under 2 s → `busy`; prefix `cd56ef78` → `unreachable`; studio `retrying` → `unreachable`; no saved command → `no_command`.
  - `shares one rate limit with the hub view` — `open` from the hub view, then `openFromAll` under 2 s → `busy`.
  - `reads studio's activity at the click, never a copy` — the `hubFetch` spy sees `GET <base>api/activity` once per open.
  - `availableFromAll` table (each condition off → `{ open: false }`).
- [ ] **Step 2: Run** `npx vitest run test/desk-open.test.ts` — Expect FAIL.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** it again — Expect PASS.
- [ ] **Step 5: Commit** `open desk: a studio session's desk from the All window, checked in order`.

### Task 7.3: a studio card's file from the All window

**Files:**
- Modify: `electron/hub-files.cjs` (`createHubFiles` `:332-511`), `electron/hub-files.d.cts`
- Test: `test/hub-files.test.ts` (new block `createHubFiles: from the All window`)

**Interfaces:**
- Produces:
  - Options gain `allWindow` (as Task 7.2). `ALL_ENTITY_ID = /^([0-9a-f]{8})_([A-Za-z0-9][A-Za-z0-9_-]{0,127})$/` (exported for the page's mirror).
  - `openFromAll(event, args)`, in this order: `owns` → `unavailable`; `showsAll` → `unavailable`; guest (from `connect().storedHub()`, unreadable counts as guest) → `unavailable`; exactly `[{ kind, id, path }]`, `kind` `item`/`row`, `id` matches `ALL_ENTITY_ID`, `linkedPathForm(path)` → else `bad_request`; `servablePath(path)` → else `not_a_document`; `takePress` → else `no_gesture`; `inFlight || !mayOpen(t)` → `busy`; the controller's `.connection()` has `mode: 'hub'`, `id === prefix`, `state: 'online'`, and its `hubBase(prefix)` is a string → else `unreachable`; then `openChecked(prefix, { kind, id: bareId, path })`. `createHubFiles` already holds the connection controller (`options.connect()`, wrapped by its private helper `connection()`), so the `unreachable` check reads that controller's `.connection()` state; no new option is added.
  - `availableFromAll(event, args)` → `{ files: true }` only from the owned window showing All, an owner pairing, the hub connected and online.
- [ ] **Step 1: Write the failing tests**:
  - `opens a copy of studio's file from a prefixed id` — `{ kind: 'item', id: 'ab12cd34_0f1e2d3c', path: '/Users/owner/garden/watering-plan.md' }` → the hub asked `api/remote/file?kind=item&id=0f1e2d3c&path=<base64url>`; the copy written under `<dir>/ab12cd34/<16 hex>/watering-plan.md`; `openCopy` called with it.
  - `refuses each check in order, with its word` (table as Task 7.2, plus `/Users/owner/garden/.notes/x.md` and `/Users/owner/Library/Prefs/x.json` → `not_a_document`).
  - `never touches the path on this Mac's disk` — `fs` spies: no call names the requested path.
  - `keeps every copy inside hub-files/<hub id>/` — paths with `..`, a right-to-left mark, a 300-character name: refused or saved under `join(dir, 'ab12cd34') + sep`.
  - `reads a 403 from a hub below 2.16.0 as old_hub`.
  - `shares one rate limit with the hub view`.
  - `availableFromAll` table.
- [ ] **Step 2: Run** `npx vitest run test/hub-files.test.ts` — Expect FAIL.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** it again — Expect PASS.
- [ ] **Step 5: Commit** `hub files: a studio card's file from the All window, checked in order`.

### Task 7.4: the channels, and main's wiring

**Files:**
- Modify: `electron/hub-view.cjs` (+ `.d.cts`: `ALL_DESK_CHANNELS` beside `DESK_CHANNELS` `:74-96`; `registerHubIpc` `:1206` gains `onDeskCommand = () => {}`, the four handlers after `:1408`; the `deskCommand` handler `:1302-1312` calls `onDeskCommand()` after `{ ok: true }`), `electron/main.cjs` (`deskOpenFor` `:955-967` passes `allWindow` and `connection`, and `hubFilesFor` `:977-989` passes `allWindow` only; `registerHubIpc` call `:992-1010` passes `onDeskCommand`)
- Test: `test/hub-view.test.ts`, `test/main-ipc.test.ts`

**Interfaces:**
- Produces:
  - `ALL_DESK_CHANNELS = { available: 'agent-inbox:all-desk-available', open: 'agent-inbox:all-desk-open', filesAvailable: 'agent-inbox:all-files-available', openFile: 'agent-inbox:all-open-file' }`. Each handler calls `deskOpen()?.availableFromAll / openFromAll` or `hubFiles()?.…` with `(event, args)`; a null handler answers `{ open: false }`, `{ files: false }` or `{ ok: false, reason: 'unavailable' }`; a throw answers `failed`.
  - main's `allWindow = () => ({ owns: (e) => linkSender(e) && linkFilesPermitted(e), showsAll: () => hubView?.mode() === 'all', takePress: allPressFrom })`; `connection: () => remoteConnect?.connection() ?? null`, for `deskOpenFor` only.
  - `onDeskCommand` in main sends `CONNECT_CHANNELS.changed` to the owned page (the same send as `hubChanged` `:1097`), so the page asks again whether Open desk is offered.
- [ ] **Step 1: Write the failing tests**: `test/hub-view.test.ts`: `registers the All channels apart from the hub view's` (names; no overlap with `DESK_CHANNELS`); `the hub view's page gets nothing on the All channels` (an event from the hub view → `unavailable` / `{ open: false }`); `the laptop's window still gets nothing on the hub view's channels` (regression pin, passes before the change); `a saved desk command tells the owned page` (`onDeskCommand` once; not on a refused save). `test/main-ipc.test.ts`: `the All channels reach the handlers with the window's mode and press` (mode `this` → `unavailable`; mode `all` with a press → handler reached).
- [ ] **Step 2: Run** `npx vitest run test/hub-view.test.ts test/main-ipc.test.ts` — Expect FAIL, except the regression pin named above.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** them again plus `test/desk-open.test.ts test/hub-files.test.ts test/remote-preload.test.ts` — Expect PASS.
- [ ] **Step 5: Commit** `all view: main serves Open desk and files to the All window on channels of their own`.

---

## PR 8: Page and preload: Open desk and files on studio records (pictures F, G)

Visible in All on merge. Security review with PR 7.

### Task 8.1: record by record

**Files:**
- Modify: `public/app.js` (`hubFileOwner` `:3009`, `hubFileChips` `:3012`, the session panel's strip `:3600-3621`, `paintPlace` `:3630-3646`, `cardLinksHtml` `:6318-6327`), `public/agents-home.js` (`deskFor` `:335-338`), `public/desk-open.js` (`deskSession` `:42-46` accepts the prefixed form in All), `public/hub-files.js` (`hubFileEntity` `:113-118`, `valid` in `installHubFiles`, prefixed ids), `public/source.js` (`linkStripHtml` options `mac` and `fileOn` may be functions of the link; `fileChipHtml` `:398-421`: the Copy path button's title `Copy path (on <label>)` for a studio chip), `public/link-open.js` (click handler `:248-275`)
- Test: `test/dom/all-files-desk.test.ts` (new), `test/link-strip.test.ts`

**Interfaces:**
- Produces:
  - Open desk on a session record: `deskOpen.available() && (allView.on() ? !isThis(row) && allView.live(macOf(row)) : true) ? deskSession(row) : ''`, in `paintPlace`, `agents-home.js` `deskFor` (card and Quiet row) alike. Studio's panel keeps its `<command> (on studio)` text after the Open desk button (picture F).
  - Files on a record: `hubFileOwner(entity) = hubFiles.available() && (allView.on() ? !isThis(entity) && allView.live(macOf(entity)) : true) ? hubFileEntity(entity) : null`. In All, a studio link's strip chip goes through `hubFileGroupHtml` with `data-link-mac="<hub8>"`; a path in a card's own text stays `fileElsewhereHtml` (`(on studio)` text); while studio is not live or files are not available every studio chip stays the `file-elsewhere` text chip.
  - The session panel's strip: a `macs` map `link.key → macOf(first record that linked it)`; `mac: (link) => macs.get(link.key)`, `fileOn: (link) => (studio link and studio chips not live) ? label : null`. The strip-wide `mac: 'this'` and `fileOn: macElsewhere(...)` go.
  - `public/link-open.js`: a file element (chip or `data-link-action`) whose `data-link-mac` is present and not `this` never reaches `agentInboxLinks.open`: with copy attributes it opens a studio copy (`hubFiles.request`), otherwise Copy path copies its path and a press copies it and says why (`hubFileCopyReason`). Reveal on such an element does nothing.
  - Page mirrors of main's forms: `ALL_SESSION`, `ALL_ENTITY_ID` (Task 7.2, 7.3), used only while `allView.on()`.
- [ ] **Step 1: Write the failing tests** in `test/dom/all-files-desk.test.ts` (real input events; spies on `agentInboxDesk.openFile`, `.open`, `agentInboxLinks.open` and the clipboard; the desk bridge's `available()` answers `{ open: true }`, `filesAvailable()` `{ files: true }`):
  - `opens a copy of a studio card's file from its chip` (picture G) — `openFile` once with `{ kind: 'item', id: 'ab12cd34_<id>', path: '/Users/owner/garden/watering-plan.md' }`; `agentInboxLinks.open` never.
  - `copies studio's path from Copy path, titled Copy path (on studio)` — a repo-relative link copies the path joined with its folder; no bridge call.
  - `keeps This Mac's files opening through agentInboxLinks with data-link-mac="this"` — no `data-hub-file-*` attributes; `agentInboxLinks.open` with `mac: 'this'`; `openFile` never.
  - `copies a studio file without copy attributes and says why` — `/Users/owner/garden/.notes/x.md` → `Copied the path. Hidden files stay on studio.`; no bridge call.
  - `decides each chip of a session panel's strip by the record that linked it` (Review Focus 4) — a This Mac ask linking `a.md` and a studio row linking `b.md` in one panel: `a.md` `data-link-mac="this"` without hub attributes, `b.md` `data-link-mac="ab12cd34"` with them; no element with hub attributes has `data-link-mac="this"`.
  - `every file link drawn in All carries data-link-mac` (Review Focus 5) — Home with an open This Mac card, an open studio card, a session panel, a plan row and a session message: every `[data-link-kind="file"]` and `[data-link-action]` has `data-link-mac` of `this` or `ab12cd34`.
  - `keeps a path in a studio card's text as (on studio) text`; `draws studio chips as (on studio) text while studio is offline or files are not available`.
  - `shows Open desk on a studio session card, Quiet row and panel, and never on This Mac's` (picture F) — `.desk-open[data-desk-session="ab12cd34_…"]` on the studio card; none on This Mac's; a press calls `agentInboxDesk.open({ session: 'ab12cd34_…' })`.
  - `shows no Open desk until the bridge says a command is saved, then after the change message` (the fake `onConnection` callback fires → asked again → drawn).
  - `hides Open desk on a greyed studio session`.
  - `test/link-strip.test.ts`: `takes each chip's Mac from a function`.
- [ ] **Step 2: Run** `npx vitest run test/dom/all-files-desk.test.ts test/link-strip.test.ts` — Expect FAIL.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** them again plus `test/dom/hub-files.test.ts test/dom/desk-open.test.ts test/dom/card-links.test.ts test/dom/all-hub-only.test.ts test/dom/hub-file-chip-css.test.ts test/links.test.ts` — Expect PASS.
- [ ] **Step 5: Commit** `all view: studio's sessions and files get Open desk and copies, record by record`.

### Task 8.2: words that name the Mac

**Files:**
- Modify: `public/hub-files.js` (`HUB_FILE_REFUSALS` `:43-56`, `ONLY_THERE`, `hubFileCopyReason` `:104-111`), `public/link-open.js` (`openCopy` `:176-195`, the copy notes)
- Test: `test/dom/hub-files.test.ts`

**Interfaces:**
- Produces: `hubFileWords(label: string | null): { getting: string; opened: string; refusal(reason: string): string; copyReason(path: string, root?: string | null): string }`. `null` gives today's words exactly (the hub view). With `'studio'`: `getting` `Getting the file from studio…`; `opened` `Opened a copy from studio.`; `unreachable` `studio’s Inbox could not be reached. Try again.`; `old_hub` `studio runs an older Agent Inbox that can’t send files. Update it once on studio: Agent Inbox → Check for Updates…`; `refused` `studio didn’t accept this Mac’s request. Check that this Mac is still listed under Settings → Macs on studio.`; `not_a_document` `Only documents and images open from studio.`; `not_found` `The file isn’t there on studio.`; `unreadable` `studio couldn’t read the file.`; copy reasons `Hidden files stay on studio.`, `Apps and system files stay on studio.`, `This file opens only on studio.`; `no_gesture`, `busy`, `not_linked`, `too_large`, `open_failed` and the fallback unchanged. `link-open.js` takes the label from the element's `data-link-mac` through `allView.label` (passed in as `labelOf`), and uses `hubFileWords(null)` outside All.
- [ ] **Step 1: Write the failing tests**: `names the Mac in every file note in All` (the table above, exact); `keeps the hub view's words` (`hubFileWords(null)` equals today's constants).
- [ ] **Step 2: Run** `npx vitest run test/dom/hub-files.test.ts` — Expect FAIL.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** it again plus `test/dom/all-files-desk.test.ts` — Expect PASS.
- [ ] **Step 5: Commit** `all view: file notes say studio, not the other Mac`.

### Task 8.3: the preload, and local files fail closed in All

**Files:**
- Modify: `electron/setup-preload.cjs` (`agentInboxDesk` `:662-675`), `electron/link-open.cjs` (+ `.d.cts`; `openLinkRequest` `:485-490`), `electron/main.cjs` (the `open-link` handler from `:444` passes `all: hubView?.mode() === 'all'`)
- Test: `test/remote-preload.test.ts`, `test/electron-links.test.ts`

**Interfaces:**
- Produces:
  - The laptop's `agentInboxDesk` (in `setup-preload.cjs`, which has no access to `hub-view.cjs`: it uses the literal names `'agent-inbox:all-desk-available'`, `'agent-inbox:all-desk-open'`, `'agent-inbox:all-files-available'`, `'agent-inbox:all-open-file'` and `'agent-inbox:connect-changed'`, pinned equal to `ALL_DESK_CHANNELS` and `CONNECT_CHANNELS.changed` by the test below): `available()` → invoke the `all-desk-available` channel, answer `{ open: answer?.open === true }`; `open(request)` → sends a fresh `{ session }` (a string of at most 137 characters, else `{ ok: false, reason: 'bad_request' }` without a call), answers `{ ok, reason?, notice? }` rebuilt field by field; `filesAvailable()` → `{ files: … === true }`; `openFile(request)` → a fresh `{ kind, id, path }`; `connection()` stays `{ mode: 'local' }`; `onConnection(callback)` subscribes to `'agent-inbox:connect-changed'` and returns its unsubscribe.
  - `openLinkRequest(raw, { …, all = false })`: a `kind: 'file'` request with `mac` present and not `'this'` → `unavailable` (as today); with `all === true`, one with no `mac` → `unavailable` too, before any other check.
- [ ] **Step 1: Write the failing tests**: `test/remote-preload.test.ts`: `the local agentInboxDesk asks the All channels, with only the checked fields` (each member's IPC channel and argument; an extra key never sent; a long session refused locally); `onConnection follows the connect change message`. `test/electron-links.test.ts`: `in All refuses a file request with no mac` (shell spy never called); `in All opens a file request with mac this`; `outside All handles a request with no mac as before` and `still refuses a mac other than this` (release 1's case): both are regression pins that pass before the change and guard it. `test/remote-preload.test.ts` also has `the preload's channel names equal ALL_DESK_CHANNELS and CONNECT_CHANNELS.changed`: `setup-preload.cjs` requires only `electron` and writes its channel names as literal strings (`'agent-inbox:connect-changed'`, as at `:973`), so the test reads the preload's source for its four new literals and `onConnection`'s and compares each with `electron/hub-view.cjs`'s exports.
- [ ] **Step 2: Run** `npx vitest run test/remote-preload.test.ts test/electron-links.test.ts` — Expect FAIL, except the regression pins named above.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** them again plus `test/main-ipc.test.ts test/dom/all-files-desk.test.ts test/dead-exports.test.ts` — Expect PASS.
- [ ] **Step 5: Commit** `all view: the window's desk bridge reaches main; local files need mac this in All`.

---

## Proof (the design's Tests and proof for release 2)

### Task 9: two scratch Macs, then the security review

**Files:** none in the repository; rig and results under the session scratchpad (`all-r2-proof/`), never committed.

- [ ] **Step 1: Confirm the automated half is in the branch and green**, running each file: `test/chat-usage-routes.test.ts`, `test/all-channel-table.test.ts`, `test/all-channel.test.ts`, `test/all-cache.test.ts`, `test/all-merge.test.ts`, `test/all-routes.test.ts`, `test/all-version.test.ts`, `test/all-usage.test.ts`, `test/all-usage-route.test.ts`, `test/remote-routes.test.ts`, `test/desk-open.test.ts`, `test/hub-files.test.ts`, `test/hub-view.test.ts`, `test/main-ipc.test.ts`, `test/remote-preload.test.ts`, `test/electron-links.test.ts`, and `test/dom/all-chats.test.ts`, `all-usage.test.ts`, `all-files-desk.test.ts`. Expected: all PASS.
- [ ] **Step 2: Scratch rig, one Mac, real viewer code, pictures A to G retaken.** Reuse the picture rig's recipe (its `prepare.sh`, `start-hub.sh`, `start-laptop.sh`, `start-chrome.sh`, `laptop.mjs` and `standin.js`). The rig lives only in the coordinator's session scratch folder, which macOS can clear: the coordinator copies it to a durable folder first and gives the builder its absolute path in the brief. It needs these changes before it can take this proof; the builder makes them in the copy and the plan lists them so none is a surprise:
  - **Point it at the branch.** `prepare.sh`, `reseed.sh`, `start-hub.sh` and `start-laptop.sh` each set `WT=` to the old working clone; set it to the branch's worktree (built: `npm ci`, `npm run build`), so the viewers are the branch's, not another checkout's. No script may name the live install.
  - **A desk and files stand-in for F and G.** `standin.js` answers `agentInboxDesk.available` with `{ open: false }` and `filesAvailable` with `{ files: false }`, so neither Open desk nor a studio file chip would be offered. Give it `available: { open: true }`, `filesAvailable: { files: true }`, `open(request)` and `openFile(request)` that post the request they were given to the rig's control server (4485) and answer `{ ok: true }`, and a working `onConnection`. F and G on the rig therefore prove what the page draws and what it sends (the exact `{ session }` and `{ kind, id, path }`), and that nothing for a This Mac record reaches these calls. They do not prove main's side: that is Step 4 and the unit tests.
  - **A clock force.** `laptop.mjs`'s `/force` has `recheck`, `version`, `refused`, `guest`, `failArchive` and `mode` only. Add `clock_offset_ms`: the rig's hub fetch shifts the `Date` header it passes back by that many milliseconds, which is how the real channel reads the offset (`electron/all-channel.cjs:298`).
  - **Folders.** Seed chats as the rig does, each Mac's own transcripts under its scratch `HOME`, with project folders written `/private//tmp/…` so the temp rule does not hide them. These do not start with `/Users/<name>` or `/home/<name>`, so `inferHome` finds no home on either Mac and every folder shows in full, with `(on studio)` after studio's. The rig therefore cannot show picture B's `~/garden (on studio)`, nor the same-home case of Review Focus 1; those are covered by Task 5.2's unit and DOM tests alone, and the retaken B differs from the approved picture in that one line, which the report says. Likewise the resume command's `cd` path is the scratch folder, not `/Users/owner/garden`; its shape (`cd '<cwd>' && claude --resume <unprefixed id>`) is what is compared.

  Then, on built viewers from the branch: the hub on 4481 with its remote entry on 4482, the laptop on 4483 (control 4485), headless Chrome on CDP 4484 with `--use-mock-keychain`, every viewer with `AGENT_INBOX_DB`, `AGENT_INBOX_MESH_DIR` and `HOME` under the scratch folder. Record each pid. Nothing is drawn this time: every row, figure and button comes from the merged routes. Take each of A to G at 1440×900, light and dark, every press with CDP `Input.dispatchMouseEvent` (pressed, released) on the element's measured centre, and compare each with its approved picture: same elements, same words, same order (ages, figures and the folder text above may differ). Measure A's slot, chip, project name and age boxes at 1440, 1280 and 600 px (the narrow layout): no box overlaps another. Hover texts are read from the DOM (`title`), not pictured: Copy resume's three lines and the card's split.
- [ ] **Step 3: The states pictures could not show**, same rig, light and dark: studio offline (A's studio rows greyed with Copy resume off; C's studio block `last read …`; D's card shows `This Mac:` and no studio line), studio's version forced to `3.13.1` (picture E's line) and to `3.8.0` (C's `studio: update to add its figures`, and A's studio chats still listed with no Tokens fact), the clock offset forced past 290 seconds with the new force (`studio: not counted`). Send the gallery of steps 2 and 3 to the owner through the coordinator and wait for "approved" before Step 4.
- [ ] **Step 4: Real app, two Macs, scratch Inboxes** (as release 1's Task 7.4, Step 4, with the gaps filled in). A packaged build of the branch on both Macs. Each app is started with the scratch folder's own `--user-data-dir=<scratch>/userdata`, because on macOS Electron's `app.getPath('userData')` does not follow `HOME`; also with `HOME`, `AGENT_INBOX_DB`, `AGENT_INBOX_MESH_DIR` and `AGENT_INBOX_PORT` set to scratch values, viewer ports 4451 (laptop) and 4452 (hub). Before anything is paired the builder checks that the scratch `userdata` folder now holds the app's own files (`Partitions/`, `Local Storage/`), that the app's log names no path outside the scratch folder, and, by modification time only (never opening it), that the real userData folder did not change; if any check fails, stop and report. The scratch hub's own Tailscale Serve port is a security setting, so the coordinator asks the owner first and this step waits. How each action is made possible, and how far it can be checked:
  - **A studio chat's Copy resume.** Studio's scratch `HOME` gets a Claude Code transcript (the seed rig's way) in a real folder on studio. The step presses Copy resume on the laptop and compares the clipboard with `cd '<folder>' && claude --resume <the transcript's file name>`, and runs the `cd` part in a terminal on studio. A scratch `HOME` has no Claude login, so the chat itself is not resumed: the report says the check stops at the command, unless the owner supplies a throwaway login.
  - **A studio card's file.** A card on the scratch hub links a document in a real folder on studio; the step presses its chip on the laptop. The copy opens, and the note reads `Opened a copy from studio.` This needs nothing beyond the pairing.
  - **Open desk.** It needs a tmux desk on studio, a saved Open desk command on the laptop (Settings → Macs) and a way into studio's desk. The builder makes a scratch tmux server on studio (`tmux -L r2proof new-session -d -s garden-2`), a session record on the scratch hub whose desk is `garden-2`, and saves a command on the laptop for studio. Attaching from the laptop needs SSH into studio, which is a system setting (Remote Login) the coordinator asks the owner about first. Without it, the saved command is a script that writes the filled-in command to a scratch file, and the step checks that the file names `garden-2` and nothing else from studio; the report says the attach itself was not run.
  - **Home's card total.** Compare the card's total with each Mac's own card for the same 24 hours (the sum equals the two, within the hover split's rounding). Install 3.13.1 on the scratch hub and see picture E.
- [ ] **Step 5: Security review** of the narrowed rule 2 (Tasks 7.1-7.4, 8.1, 8.3 and their tests), by a reviewer who did not write them, before the release is cut. Findings go back as fixes on the branch, two rounds at most.
- [ ] **Step 6: Report** to the coordinator: what ran, results, picture paths, anything that differed. Stop every rig process by its recorded pid; move scratch folders to `~/.Trash`.

---

## What each pull request needs from the others

| PR | Needs | Gives |
|---|---|---|
| 1 | — | `end_ms` on every Mac's `/api/usage` (PR 4 asks studio and the laptop's own route with it) |
| 2 | — | `GET /api/chats`, `GET /api/usage` in `ALL_ROUTES`; `USAGE_FLOOR`, `USAGE_END_FLOOR`; per-query floors; the 11 s deadline |
| 3 | 2 (route key) | `HubCache.fresh`; `GET /api/all/chats`; `fakeChatIndex`, `viewerOf(db, opts)` |
| 4 | 1 (laptop's `end_ms`), 2 (route, floors), 3 (`fresh`) | `GET /api/all/usage` with `hubs` (panel) and `usage_macs` (card) |
| 5 | 3 | Chats in All (A, B); `inferHomes`; `allFetch` |
| 6 | 4, 5 (`allFetch`) | Usage panel per Mac (C); card added or not (D, E) |
| 7 | — | `ALL_DESK_CHANNELS`; `openFromAll`/`availableFromAll` on both handlers; `allPress`; `ALL_SESSION`, `ALL_ENTITY_ID` |
| 8 | 7 | The page's record-by-record Open desk and files (F, G); the preload; local files fail closed in All |
| Proof | 1-8 | Pictures A to G from real data; the two-Mac run; the security review |

## Rulings made in this plan (the owner can change any)

1. **`end_ms`'s floor is `3.14.0`**, assuming release 2 ships as 3.14.0. If the release is cut under another number, the release PR changes `USAGE_END_FLOOR` (main and its mirror in `src/all-usage.ts`) and the floor test's pin in one commit. Cost if wrong: a hub on the misnamed version is either never added or asked and then caught by the `startMs` check (it would show picture E, not a wrong sum).
2. **Field names of the merged usage answer:** `hubs` for the panel and `usage_macs` for the card, `why` one of `update`, `not_counted`, `away` (`away`: checking, offline or gone, not asked). The design left these to the builder.
3. **The window's input tracking reuses `createPressGate`** (`electron/relay-client.cjs`), as a second gate fed by the window's existing `input-event` listener. The design says only the hub view tracks input today; in fact the main window already feeds the relay's gate, so no new mechanism is added. One gate covers Open desk and files; the relay keeps its own, so neither spends the other's press.
4. **How the page learns Open desk became available:** main sends the existing `connect-changed` message to the owned page after a saved or removed command (`onDeskCommand`), and the laptop's `agentInboxDesk.onConnection` now follows that message; `installDeskOpen` and `installHubFiles` already ask again on it. No new page API.
5. **The laptop window's checks run inside the two handlers** (through an injected `allWindow`), not in `registerHubIpc`, so the nine checks are one ordered list tested in one file per handler.
6. **The preload and the fail-closed rule ship in PR 8, not PR 7.** If the preload's `available()` said yes before the page gated record by record, today's page code would offer Open desk on This Mac's sessions and try copies of This Mac's files (both refused by main, but broken for the person). So PR 7 stays dormant.
7. **The viewer does not ask studio below a known floor** (it reads the status route's version): it leaves `usage` out of a chats read and does not ask `/api/usage` at all below 3.9.0, and does not send `end_ms` below `USAGE_END_FLOOR`. When the version is not known it relies on the channel's per-query floor (which lets an unknown version through) and the `startMs` check. Cost if wrong: none beyond one refused read.
8. **A tool part or project only one Mac has is kept as that Mac's** when adding (missing counts as zero). A studio count that gave up is `chats === 0 && uncounted > 0` with no project, the hub's own stalled answer.
9. **The sum's hover numbers keep two decimals** (`formatTokensSplit`), so "This Mac 1.92M · studio 1.98M" reads as the design writes it while the card's own figures keep `formatTokens`.
10. **The studio line in the tools list** is an ordinary tools-line entry with the name `studio` and a `': '` joiner, so it reads `studio: update to add its figures` with the name in the tool-name style, as picture E.
11. **Studio's panel block corrects its read time** by passing `now + clock_offset_ms` to `panelView`; the page's status entry keeps `clock_offset_ms`.
12. **The `Mac` fact shows only on studio chats**, and Find's chat search matches the Mac's label in All, as every other record's does since release 1.
13. **"The slot never covers a chip"** is a CSS pin in jsdom (it has no layout) plus a measurement at 1440, 1280 and 600 px in the proof, as picture A was measured.
14. **A chats copy's slot is its query** (`all`, `usage`), so toggling Show all and back reuses the copy under 15 s.
15. **A fallback studio usage copy older than 5 minutes** (when the fresh read failed) is not added: the laptop's own route refuses that `end_ms`, so studio reads `not_counted` for that answer.

## Self-review notes

- Spec coverage, release 2: chats merged, newest first, chips by exact title, untitled never clashes, head chip `Chats` (3.2, 5.1, 5.2); Copy resume with the unprefixed id and its three-line hover, Resume and Continue only on This Mac's, main refuses a prefixed id (5.2); Mac fact, folder `(on studio)`, Copy resume and Jump only (5.2); `inferHome` per Mac (5.2); counts added, `truncated` either, This Mac's `claudeDays`, Show all's count (3.2, 5.2); grey rule on studio chats (5.2); `--find-project-mac` (5.2, proof); the 15 s copy rule, one copy per slot, read time kept, the route's deadline (3.1, 3.2, 4.2); usage panel per Mac with its own read time and one Refresh, `update` below 3.9.0, no Copilot row below 3.11.0, `not counted`, grey (4.2, 6.1); `end_ms` on the hub with its three refusals (1.1); the viewer picks the end, checks the clock offset, adds on the copy's own window, checks `startMs` when the version is unknown (4.2); the card's four states and the hover split (6.2); the token setting decides for both (6.2); `dashUsage.reset()` on All and on studio's state or version (6.2); the channel's two reads, query rules, per-query floors, 11 s (2.1); Open desk on cards, Quiet rows and the panel once a command is saved (7.2, 7.4, 8.1); files from the Links strip only, copies, Copy path's title and text, plain chips that copy and say why, `(on studio)` text inline and while studio is away (7.3, 8.1); words name the Mac (8.2); per-chip Mac in a session panel (8.1); every file link in All carries `data-link-mac` and main fails closed (8.1, 8.3); security rule 2's nine checks in order, the hub re-checks, nothing taken from the page, one rate limit, input tracking, new channels apart from `DESK_CHANNELS` (7.1-7.4); the review (proof, Step 5); the proof list (Task 9). Not in release 2 by the spec: Agent cards, Settings labels.
- Names used across tasks: `USAGE_FLOOR`, `USAGE_END_FLOOR`, `queryFloors`, `deadlineMs` (main, `electron/all-channel.cjs`); `ALL_DESK_CHANNELS`, `onDeskCommand` (`electron/hub-view.cjs`); `availableFromAll`, `openFromAll`, `allWindow`, `ALL_SESSION` (`electron/desk-open.cjs`), `ALL_ENTITY_ID` (`electron/hub-files.cjs`); `allPress`, `allPressFrom` (`electron/main.cjs`); `HubCache.fresh` (`src/all-cache.ts`); `prefixChat` (`src/all-ids.ts`); `MERGES['/api/chats']` (`src/all-merge.ts`); `usageBody`, `addTimelines`, `projectTokens`, `UsageMac` (`src/all-usage.ts`); `meetsVersion`, `USAGE_FLOOR`, `USAGE_END_FLOOR`, `END_SKEW_MS`, `END_MARGIN_MS` (`src/all-version.ts`); `FRESH_WAIT_MS` (`src/all-routes.ts`); `allView.present` (`public/all-view.js`); `hubs`, `usage_macs` (the usage answer); `allFetch` (`public/app.js`); `inferHomes`, `studioResumeControl`, `chatTitleKey` (`public/chats.js`, `public/app.js`); `panelTitle`, `readUsageHubs`, `formatTokensSplit` (`public/usage.js`); `readUsageMacs`, `splitTitle` (`public/dash-tokens.js`); `hubFileWords` (`public/hub-files.js`); `fakeChatIndex`, `fakeUsage`, `viewerOf(db, opts)` (`test/all-fixtures.ts`).
- Checked against the code at `8557c9dd`: `relayPress` and `createPressGate` exist (Ruling 3); `hub-files.cjs` checks `servablePath` before the press, which matches the narrowed rule's order; `inferHome` returns null for two different homes and one shared home for the same name, so both cases in Review Focus 1 are real today; `src/viewer.ts:1434`'s stalled answer is the "count gave up" shape.
