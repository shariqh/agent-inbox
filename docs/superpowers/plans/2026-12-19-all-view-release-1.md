# All view, release 1: Home, Plans and Find's history — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A third choice, **All**, beside This Mac and the hub's name: one live page that lists both Macs' cards, plans, sessions and history, sends every action to the Mac that holds the record, and greys then drops the hub's records when it goes offline.

**Architecture:** Main hands the in-process viewer a holder object (`read`, `act`, `status`) before the viewer's import, as it hands over the shared vault; the holder reads and writes only a fixed table of hub routes through `hubFetch`. The viewer serves merged lists on loopback-only `/api/all/*` routes behind the page-only gate secret: it reads its own half through `app.request`, keeps the hub's half in a per-URL cache that answers at once and refreshes in the background, prefixes every hub id with the 8-hex hub id, and routes `/api/all/*` writes by that prefix. The page rewrites its release-1 reads and writes to `/api/all/*` only while All is chosen, draws a Mac chip, greys a dropped hub, and offers the choice in the strip, the View menu and Settings → Macs.

**Tech Stack:** TypeScript on Node (Hono, better-sqlite3), Electron main in CommonJS (`.cjs` + `.d.cts`), page ES modules in `public/`, Vitest (node env; jsdom for `test/dom/*`).

**Spec:** `docs/superpowers/specs/2026-12-17-both-macs-design.md` (approved 2026-12-19; "Both Macs" is now "All", routes `/api/all/*`). Release 1 only: Home, Plans and Find's history. Chats, usage, files, Open desk, Agent cards and Settings labels are releases 2 and 3 and out of scope.

Code read for this plan: `agent-inbox-claude` at `3576b56c` (3.11.1, equal to `origin/main` on 2026-12-18). Line numbers below are for that commit; re-find them by the quoted text if main has moved.

## Global Constraints

- Public repository: no person names, real host names, tailnet or account names. Fixtures are the hub `studio` (id `ab12cd34`), the laptop `laptop`, `owner@example.com`, projects `garden`, `kitchen`, `orchard`.
- Never touch the live install `~/Development/agent-inbox`, `~/.agent-inbox`, or the person's userData. Work in a worktree of `shariqh/agent-inbox`.
- Tests keep state in a temp directory (`test/scratch.ts` `scratchDir`, or `AGENT_INBOX_DB` / `AGENT_INBOX_MESH_DIR` / `HOME` under `mkdtemp(join(tmpdir(), 'ai-'))`). Ports for any real listener or rig are 4400-4499, never 4319.
- Workers run only the test files they touch plus the keep-green list of their task (`npx vitest run <files>`) and `npm run typecheck`; never the full `npm test` (CI is the gate). Run the `unslop-code` skill on touched `.ts`/`.js`/`.cjs` files before each commit.
- No `rm` (move to `~/.Trash`), no `bash -c`/`sh -c`, never `pkill`/`killall`/`kill` by pattern; stop only a recorded pid after `ps -o pid=,command= -p <pid>`.
- Every commit ends with the two trailer lines:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
  `Claude-Session: https://claude.ai/code/session_01PZpW72hYW8y211ive2SsyC`
- UI matches the approved pictures (v2 gallery, kept outside this repository, open its `index.html`; file names `01-strip-all-*`, `02-home-all-*`, `02b-home-working-*`, `03a-home-offline-*`, `03b-home-offline-later-*`, `04-plans-*`, `05-approval-*`, `08-settings-macs-*`, each `-light.png`/`-dark.png`; never copy them into the public repository) and the Bundle look: colours, radii, font sizes and spacing only through the tokens in `design/look-tokens.json` / `public/style.css`; `test/look-shape.test.ts`, `test/look-stray.test.ts`, `test/look-tokens.test.ts` stay green.
- Spec, verbatim values: routes `/api/all/<path>`; `mac: 'this' | '<hub8>'` on every merged record; hub ids prefixed `<hub8>_<id>`; at most **6** hub reads in flight; **4.5 s** deadline per read; bodies up to **8 MB**; offline records greyed, then removed after **10 minutes**; strip **36 px**, no title text, switch **This Mac · studio · All**; Settings → Macs button **Show all Inboxes**; strip words `checking`, `offline since 9:42`, `studio needs update`; quiet line `studio can't be reached since 9:42`; offline write refusal `studio can't be reached; try again`.
- Nothing is offered to people before PR 7: every earlier PR merges dormant (no menu item, strip segment or Settings button reaches All).
- Hub text is drawn with `textContent` / `esc()` only. No bridge call takes an argument from a record whose `mac` is not `'this'`.
- New exports must be used by shipping code (`test/dead-exports.test.ts`). Nothing the stdio MCP server imports may reach the new `src/all-*.ts` modules (`test/prstate.test.ts` `STDIO_GRAPH`).
- `REMOTE_ROUTES`, `GUEST_ROUTES`, the hub's gate, the hub view, the guest pairing, `badgeTotal` and both attention watches keep their behaviour (`test/remote-routes.test.ts` "is exactly the design's list" stays green unchanged). One deliberate exception, Task 1.0: `hubFetch` stops treating a 304 as a redirect, so the hub watch's conditional reads (#287) get the 304s they were built for; its counts are unchanged.
- The title badge equals the Dock badge while studio is `online` or `checking` (both count studio, greyed or not) and while it is `offline` or `refused` (neither counts it). The one exception is `needs_update`: the Dock still counts the hub's asks, All shows the laptop only, so the title badge is lower. `badgeTotal` is not changed to close that gap (ruling 3).
- A record is the hub's when its `mac` is not `'this'` **or** any of its ids matches `HUB_PREFIX` (`/^([0-9a-f]{8})_(.+)$/`), whatever `mac` says. Bridges and hub-only checks use `isThis(record)` (Task 5.1), never `mac` alone.

## Review Focus

1. **The hub restarts while All is on screen.** Its `x-inbox-boot` changes; the page must not reload in a loop or show a half-old plan list; the viewer drops that hub's cache and refills it. Test: Task 2.3 `drops every entry of a Mac whose boot changed` and Task 2.4 `answers with the laptop's boot when the hub's boot changes`.
2. **An answer is being typed on a studio card when studio drops off.** The draft stays, Send is disabled with the reason, and after 10 minutes the card leaves and the draft becomes an unsent response rather than vanishing. Test: Task 6.2 `keeps a typed draft on a studio card through offline and its exit`.
3. **The same project and plan title on both Macs.** Two plan rows, and a laptop session on that project/stream/agent never picks up studio's plan (Working's plan line, Plans' Stalled rule). Test: Task 5.4 `never joins a session to the other Mac's plan`.
4. **A hub on an older or development release** (2.25.1, or `3.12.0-dev`). All must read `studio needs update`, never a removed pairing, and the laptop's half keeps working. Test: Task 1.2 `refuses below the floor and a version that is not x.y.z` and Task 7.1 `says studio needs update`.
5. **A message sent to a studio session from All.** The page's draft id is a plain UUID but the merged list returns `<hub8>_<uuid>`; the draft must reconcile, not read "Not delivered" or send twice. Test: Task 5.3 `matches a message to a studio session with its prefixed id`.

---

## How the work is sliced, and why

| PR | Slice | Tasks | Depends on |
|---|---|---|---|
| 1 | Main: a 304 is not a redirect; the channel and the holder hand-over | 4 | — |
| 2 | Viewer: status route and merged reads | 4 | 1 |
| 3 | Viewer: routed writes, close and reopen on both Macs | 2 | 2 |
| 4 | Main: the third choice, remembered and routed (not offered) | 3 | — (touches no file PR 1 creates: `allLandHash` lives in `electron/hub-view.cjs`; can run beside 1-3) |
| 5 | Page: reads, counts and writes in All (not offered) | 4 | 2, 3, 4 |
| 6 | Page: what All draws (chips, grey, hub-only actions) | 3 | 5 |
| 7 | The offer (strip, View menu, Settings → Macs) and proof | 4 | 6 |

Why this cut: each PR sits on one side of a process or trust boundary and has one review question. PR 1 is the secret's discipline (main only); PR 2 is merge correctness on data; PR 3 is the only data-loss risk (writes, both-Mac close); PR 4 is state memory in main; PR 5 is counts and closure, which must equal the Dock badge (except while studio needs an update); PR 6 is the pictures; PR 7 is the entry points and the proof. Every PR before 7 is dormant because only PR 7 can put `mode: 'all'` into the stored choice or the page, so each can merge on its own proof.

## File Structure

| File | New/changed | Responsibility |
|---|---|---|
| `electron/all-channel.cjs` + `.d.cts` | new | Route table and floors; the holder; ordered checks; limits; hub state words and `since`; clock offset |
| `electron/main.cjs` | changed | Create the holder; hand it over in `startInProcess`; attach it in `startRemoteConnect`; menu and notification wiring |
| `electron/hub-view.cjs` + `.d.cts` | changed | `mode` (`this`/`hub`/`all`), `showAll`, tri-state `report`/`restore`, third menu radio, `allLandHash` |
| `electron/remote-connect.cjs`, `remote-connect-rules.cjs` + `.d.cts` | changed | `isRedirect` leaves out 304; `setShown` / `storedHub` accept and return `'all'` |
| `electron/setup-preload.cjs` | changed | `connectView` passes `mode`; `show('all')`; a file link request carries `mac` |
| `electron/main.cjs` open-link handler, `electron/link-open.cjs` | changed | refuse a file request whose `mac` is not `'this'` |
| `electron/launch-controller.cjs` | changed | `approve` refuses a prefixed item id |
| `public/livebar.js` | changed | `sessionBuild` gives no build hint for a hub row |
| `src/all-channel.ts` | new | The holder's types and `takeAllChannel()` |
| `src/http-tags.ts` | new | `etagMatches` moved out of `src/viewer.ts` (shared by both) |
| `src/all-ids.ts` | new | Prefix and split ids; per-shape prefixers |
| `src/all-merge.ts` | new | Hub-half validators and one merge per route, over a list of halves |
| `src/all-cache.ts` | new | The hub half per URL: answer at once, background refresh, boot drop, stale window |
| `src/all-routes.ts` | new | `allRoutes(app, deps)`: gate, status, 14 merged reads, routed writes |
| `src/viewer-server.ts` | changed | Two lines: take the holder; call `allRoutes` before the static route |
| `public/all-view.js` | new | The page's mode, gate header, URL rewrite, status read, live/countable |
| `public/mac.js` | new | Pure helpers: `macOf`, `isThis`, `shortId`, `closedKey`, `isClosedFor`, `macChips` |
| `public/app.js`, `attention.js`, `dashboard.js`, `relay.js`, `sessions.js`, `rail.js`, `lanes.js`, `boards.js`, `rowview.js`, `agents-home.js`, `plans-lane.js`, `find.js`, `search-index.js`, `hub-strip.js`, `connect-settings.js`, `style.css` | changed | Wiring, closure by record, chips, grey, strip, Settings |
| `test/all-fixtures.ts` | new | `fakeChannel(hubApp, …)` and `allStack(...)`: the real merge code over two `createViewer`s |

---

## PR 1: Main: the channel and the holder hand-over

Dormant: the viewer does not take the holder until PR 2.

### Task 1.0: a 304 from the hub is not a redirect

Why: `isRedirect` (`electron/remote-connect-rules.cjs:315`) counts every 3xx, so `hubFetch` (`electron/remote-connect.cjs:440-443`) drops a 304 and throws `redirect`. The holder sends `If-None-Match` (the spec's Conditional reads), so without this every second read of an unchanged hub list would fail. The fetch already passes `redirect: 'error'`, so a real redirect still never comes back as a response.

**Files:**
- Modify: `electron/remote-connect-rules.cjs` (`isRedirect`), its `.d.cts` only if the comment there names 3xx
- Test: `test/remote-connect.test.ts` (the `hubFetch` block)

- [ ] **Step 1: Write the failing tests**: `hands back a 304 to a conditional read` (a `fetchImpl` answering `new Response(null, { status: 304, headers: { etag: '"x"' } })` → the response comes back, status 304, no `redirect` refusal); `still refuses 301, 302, 303, 307, 308, a redirected response and an opaqueredirect` (table).
- [ ] **Step 2: Run** `npx vitest run test/remote-connect.test.ts` — Expect FAIL on the 304 case.
- [ ] **Step 3: Implement**: `isRedirect = (r) => r.type === 'opaqueredirect' || r.redirected === true || (r.status >= 300 && r.status < 400 && r.status !== 304)`.
- [ ] **Step 4: Run** `npx vitest run test/remote-connect.test.ts test/attention-watch.test.ts test/hub-shared.test.ts` — Expect PASS.
- [ ] **Step 5: Commit** `remote connect: a 304 to a conditional read is an answer, not a redirect`.

### Task 1.1: the route table and its version floors

**Files:**
- Create: `electron/all-channel.cjs`, `electron/all-channel.d.cts`
- Test: `test/all-channel-table.test.ts` (new)

**Interfaces:**
- Produces:
  - `ALL_ROUTES: ReadonlyArray<{ key: string; method: 'GET' | 'POST'; path: string; floor: string; query: ReadonlyArray<'ids' | 'since_ms' | 'project'> }>` — `key` is `` `${method} ${path}` `` with `:param` segments, e.g. `'POST /api/boards/:id/rows/:rowId/handled'`.
  - `RELEASE_FLOOR = '2.25.2'` (the highest floor in the table).
  - `routeFor(key: string, params: Record<string,string>, query: Record<string,string>): { path: string } | null` — fills `:params`, validates each param against `PARAM = /^[A-Za-z0-9._:-]{1,200}$/`, each query against its rule, returns the hub-relative path with query string, else null.
- Table contents (14 GETs, 19 POSTs). GET floors: `/api/boards/tags`, `/api/boards/plans` → `2.25.2` (commit 6f4c1362, first tag v2.25.2); every other release-1 GET → `2.12.0` (commit 4a5844cb, v2.12.0). POSTs: `/api/items/:id/{resolve,acknowledge,dismiss,annotate,reply,snooze,stop-waiting,later}`, `/api/boards/:id/{archive,unarchive}`, `/api/boards/:id/rows/:rowId/{annotate,snooze,stop-waiting,later,handled}`, `/api/projects/{close,reopen}`, `/api/sessions/:session/messages`, `/api/messages/:id/withdraw` → `2.12.0`. Query rules: `ids` `^[A-Za-z0-9_-]{1,64}(,[A-Za-z0-9_-]{1,64}){0,49}$` on `/api/boards/plans` and `/api/boards/archived/plans`; `since_ms` `^\d{1,15}$` and `project` (1–200 chars) on `/api/activity/history`. No `scope` query anywhere.

- [ ] **Step 1: Write the failing tests** in `test/all-channel-table.test.ts`:
  - `every route is on the hub's REMOTE_ROUTES` — for each entry, `remoteRouteAllowed(method, path with params filled by 'x')` from `src/viewer-remote.ts` is true.
  - `lists exactly release 1's routes` — `ALL_ROUTES.map(r => r.key)` equals the literal 33-key list above.
  - `pins each floor` — a literal `{ key: floor }` map equals the table; `RELEASE_FLOOR === '2.25.2'`.
  - `refuses what is not in the table` — `routeFor('GET /api/chats', {}, {})`, `routeFor('GET /api/version', …)`, `routeFor('POST /api/launches/:id/stop', …)`, `routeFor('GET /api/items', {}, { scope: 'attention' })` are null.
  - `refuses a bad parameter or query` — `id: '../x'`, `id: ''`, 201-char id, `ids` with 51 entries, `since_ms: '-1'` → null; `routeFor('GET /api/boards/plans', {}, { ids: 'a,b' })` → `{ path: '/api/boards/plans?ids=a,b' }`.
- [ ] **Step 2: Run** `npx vitest run test/all-channel-table.test.ts` — Expect FAIL (module missing).
- [ ] **Step 3: Implement** the table, `RELEASE_FLOOR` and `routeFor` in `electron/all-channel.cjs`; types in the `.d.cts`.
- [ ] **Step 4: Run** the test file — Expect PASS. Keep green: `test/remote-routes.test.ts`.
- [ ] **Step 5: Commit** `all view: the hub routes the channel may read and write, with their floors`.

### Task 1.2: the holder — ordered checks, limits, state words

**Files:**
- Modify: `electron/all-channel.cjs`, `electron/all-channel.d.cts`
- Test: `test/all-channel.test.ts` (new; model on `test/hub-shared.test.ts`: fake `connect` with `connection()`, `hubBase()`, `hubFetch()`, `tick()`, `storedHub()`, `onConnection()`; the hub answers with real `Response`s; a number clock). The fake `hubFetch` must apply the real rule: import `isRedirect` and `discard` from `electron/remote-connect-rules.cjs` and throw `{ code: 'redirect' }` exactly where `electron/remote-connect.cjs:440-443` does, so a 304 path cannot pass here and fail in the app.

**Interfaces:**
- Consumes: Task 1.1 `ALL_ROUTES`, `routeFor`, `RELEASE_FLOOR`; `readJson`, `marked` from `electron/remote-connect-rules.cjs`; `waitingHubFetch` from `electron/attention-watch.cjs`.
- Produces:
  - `createAllChannel(options: { now?: () => number; inProcess: () => boolean; setTimeout?: typeof setTimeout; clearTimeout?: typeof clearTimeout }): { holder: AllChannelHolder; attach(connect: RemoteConnect): void; status(): AllStatus }`. The timer functions default to the globals and exist so tests can drive the 4.5 s deadline (Vitest's fake timers do not drive `AbortSignal.timeout`).
  - `AllChannelHolder` (frozen): `read(r: { route: string; params?: Record<string,string>; query?: Record<string,string>; ifNoneMatch?: string | null }): Promise<ReadResult>`, `act(r: { route: string; params: Record<string,string>; body: string }): Promise<ActResult>`, `status(): AllStatus`. `route` is always an `ALL_ROUTES` key, method and path with `:param` segments (`'GET /api/items'`, `'POST /api/items/:id/reply'`), never a bare path; the cache (Task 2.3) and the routes (Task 2.4, 3.1) pass the same key.
  - `ReadResult = { ok: true; status: 200 | 304; etag: string | null; boot: string | null; body: unknown } | { ok: false; reason: Refusal }`.
  - `ActResult = { ok: true; status: number; body: unknown } | { ok: false; reason: Refusal | 'not_sent' }`.
  - `Refusal = 'not_ready' | 'route' | 'guest' | 'refused' | 'offline' | 'checking' | 'needs_update' | 'busy' | 'timeout' | 'unreadable' | 'not_paired'` (no separate `too_large`: `readJson` answers `undefined` alike for a body over the limit, bad UTF-8 and bad JSON, so all three are `unreadable`).
  - `AllStatus = { available: boolean; reason: null | 'not_ready' | 'not_in_process' | 'no_hub' | 'guest' | 'refused' | 'needs_update'; macs: Array<{ id: string; label: string; state: 'online' | 'checking' | 'offline' | 'refused' | 'needs_update'; since: string | null; version: string | null; clock_offset_ms: number | null }> }`.
- Rules (spec order, each with its own word): (1) route+params+query in the table else `route`; (2) owner pairing (`storedHub().guest !== true`, read once per connection change, and `!Array.isArray(connection.scope)`) else `guest`; (3) connection `online` else `refused`/`offline`, and `checking` while `hubFetch` throws `not_hub_origin`; (4) version a plain `x.y.z` at or above the route's floor else `needs_update` (a null version — never online this run — passes); (5) reads in flight < 6 else `busy`, writes in flight < 4 else `busy`.
- Read: `hubFetch` with the signal of an `AbortController` that `options.setTimeout(…, 4500)` aborts (hubFetch's `timeoutMs` cannot go below 5 s; the timer is cleared when the body is read), `If-None-Match` forwarded; bare 403 → `needs_update` if the version is below the floor else `not_paired`; unmarked → `unreadable`; 304 (Task 1.0 lets it through) → `{ status: 304, body: null }`; 200 → `readJson(response, 8 * 1024 * 1024, TIMED_OUT)` with a module-private marker object: the marker → `timeout`, `undefined` → `unreadable`; abort before the headers → `timeout`; `not_hub_origin` → `checking`; other throw → `offline`. Each 200/304 sets `clock_offset_ms` from the `Date` header (`Date.parse(date) - midpoint of send and receive`).
- Act: through `waitingHubFetch(connect.hubFetch(), () => connect.tick())` (retries once only when nothing was sent), `POST`, `Content-Type: application/json`, `Origin: base.slice(0, -1)`, body ≤ 256 KB else `route`. A throw after sending → `not_sent`, except `POST /api/items/:id/reply`, which is sent once more (its `item_reply_intents` replay record makes that safe) and then `not_sent`. Marked JSON answers pass through as `{ ok: true, status, body }`; bare 403 as in read.
- `since`: ISO time the connection last left `online` this run (from `onConnection`); `null` while it has never been online this run.
- `state` per Mac, decided in this order: connection `refused` → `refused`; a version below the floor → `needs_update`; connection `retrying` with reason `connecting` and `since === null` (the first probe of this run) → `checking`; connection not `online` → `offline`; connection `online` and the last hub read or write was refused with `not_hub_origin` and no read has succeeded since → `checking`; else `online`. `checking` ends at the next successful read or write. Nothing else has to end it: the connection's own recheck runs on its schedule (`distrust()` leaves the state `online`, so no `onConnection` fires), and the cache keeps sending background refreshes for a `checking` Mac (Task 2.3), each of which fails at once without touching the network until the recheck sets `verified` again; the first that succeeds clears `checking`. A refresh is started by a page read, so at the page's 3 s poll `checking` ends within one tick of the recheck.
- `available`: `inProcess()` and a hub connection and owner pairing and not `refused` and not `needs_update`; `reason` names the first that fails. Before `attach`, every call answers `not_ready`.

- [ ] **Step 1: Write the failing tests** in `test/all-channel.test.ts`:
  - `answers not_ready before attach` (read, act and `status().reason`).
  - `checks in the design's order` — a table where each row breaks one rule and the reason is that rule's word; a route outside the table never calls `hubFetch` (spy count 0).
  - `refuses a guest pairing` — `storedHub()` → `{ guest: true }` → `guest`; `connection.scope = ['garden']` → `guest`; `storedHub` called once across 20 reads with no connection change.
  - `refuses below the floor and a version that is not x.y.z` — `2.25.1` refuses `GET /api/boards/tags` with `needs_update` and reads `GET /api/items`; `3.12.0-dev` refuses all; `status().macs[0].state === 'needs_update'` and `available === false`.
  - `says checking while the pairing re-checks, and ends it with the next good read` — `hubFetch` throws `{ code: 'not_hub_origin' }` once → read is `checking` and `status().macs[0].state === 'checking'`, connection still `online`, no `onConnection` call; then `hubFetch` answers 200 → the next read is `ok` and the state is `online` again.
  - `says checking, with no since, before the first probe of the run` — connection `retrying`/`connecting`, never online → `checking`, `since === null`; then `retrying`/`unreachable` → `offline`, `since === null`.
  - `keeps at most 6 reads in flight` — 7 held reads, the 7th is `busy`; a write is not counted against reads.
  - `ends a read at 4.5 s` — inject `setTimeout`/`clearTimeout` from `vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })`; a hub that never answers but honours its signal; after `vi.advanceTimersByTime(4500)` the read is `timeout`; a hub that sends headers then stalls the body is also `timeout`.
  - `refuses a body over 8 MB, bad UTF-8 and bad JSON as unreadable`; `passes a 304 with the hub's ETag` (through the real `isRedirect`, see below); `sets clock_offset_ms from the Date header`.
  - `never sends what the viewer did not name` — the recorded request URL is `base + path`, headers are only `If-None-Match`/`Content-Type`/`Origin` plus the device header `hubFetch` adds; a `params.id` with `/` never reaches `hubFetch`.
  - `sends a reply again once after a network error, and no other write` — reply: 2 calls then `not_sent`; resolve: 1 call then `not_sent`.
  - `retries a write refused before sending` — first `not_hub_origin`, then 200 → `{ ok: true }`.
  - `records since when the hub goes offline` — connection `retrying` at clock T → `state 'offline'`, `since` = ISO(T).
- [ ] **Step 2: Run** `npx vitest run test/all-channel.test.ts` — Expect FAIL.
- [ ] **Step 3: Implement** `createAllChannel` in `electron/all-channel.cjs` (copy the shapes of `hub-shared.cjs` `resolve`/`send`, not its limits).
- [ ] **Step 4: Run** `npx vitest run test/all-channel.test.ts test/all-channel-table.test.ts` — Expect PASS. Keep green: `test/hub-shared.test.ts`, `test/attention-watch.test.ts`.
- [ ] **Step 5: Commit** `all view: main's channel to the hub, checked in order, with its own limits`.

### Task 1.3: hand the holder to the in-process viewer

**Files:**
- Modify: `electron/main.cjs` (near `:95` create; `startInProcess` `:1482-1503`; `startRemoteConnect` `:1096`)
- Test: `test/main-ipc.test.ts` (extend the hand-over block at `:1205`)

**Interfaces:**
- Consumes: Task 1.2 `createAllChannel`.
- Produces:
  - Global key `ALL_CHANNEL_KEY = 'agent-inbox.all-channel'` (exported from `electron/all-channel.cjs`); `globalThis[Symbol.for(ALL_CHANNEL_KEY)] = allChannel.holder` set in `startInProcess` beside the vault, deleted in the same `finally`.
  - Module variable `viewerInProcess` (true only after `startInProcess` returns true); `allChannel = createAllChannel({ inProcess: () => viewerInProcess && spawnedViewer === null })`.
  - `allChannel.attach(remoteConnect)` in `startRemoteConnect` right after `remoteConnect` is made (macOS only).
- Keep the text `await import(pathToFileURL(entry).href)` verbatim (the harness string-replaces it). The existing frozen vault hand-over keeps exactly `gate, packaged, vault`.

- [ ] **Step 1: Write the failing tests** in `test/main-ipc.test.ts`:
  - `hands the all channel to the viewer's import and removes it after, also when the import throws` — inside the fake import, `globalThis[Symbol.for('agent-inbox.all-channel')]` is a frozen object with keys `['act','read','status']`; after import (and after a throwing import) the key is gone; the vault object's keys stay `['gate','packaged','vault']`.
  - `never hands the channel to a spawned viewer` — the spawn path's env and globals carry no `all-channel` key.
  - `answers not_ready until the connection is up` — `holder.status().reason === 'not_ready'` before `startRemoteConnect`.
- [ ] **Step 2: Run** `npx vitest run test/main-ipc.test.ts` — Expect FAIL.
- [ ] **Step 3: Implement** the wiring in `electron/main.cjs`.
- [ ] **Step 4: Run** `npx vitest run test/main-ipc.test.ts test/shared-vault.test.ts` — Expect PASS.
- [ ] **Step 5: Commit** `all view: main hands its channel to the in-process viewer only`.

---

## PR 2: Viewer: status route and merged reads

Dormant: the page never calls `/api/all/*` until PR 5.

### Task 2.1: id prefixing, and one ETag matcher

**Files:**
- Create: `src/all-ids.ts`, `src/http-tags.ts`
- Modify: `src/viewer.ts` (`etagMatches` `:760` moves to `src/http-tags.ts`, imported back)
- Test: `test/all-ids.test.ts` (new)

**Interfaces:**
- Produces:
  - `src/http-tags.ts`: `export function etagMatches(requested: string | undefined, etag: string): boolean` (body unchanged).
  - `src/all-ids.ts`: `HUB8 = /^[0-9a-f]{8}$/`; `prefixId(hub8: string, id: string): string` (`${hub8}_${id}`); `splitId(id: string): { mac: string | null; id: string }` (`/^([0-9a-f]{8})_(.+)$/`); `prefixItem(hub8, item)`, `prefixBoard(hub8, board)` (rows included, full and brief), `prefixActivity(hub8, row)`, `prefixSpan(hub8, span)`, `prefixMessage(hub8, message)`; `markThis<T>(record: T): T & { mac: 'this' }`. Each prefixer returns a new object, and puts `mac: hub8` on it **and on every nested record** (each board row, full or brief; each plan in a `{ tag, plan }` entry), assigned last so a `mac` the hub sent never survives. `markThis` does the same with `'this'` for the laptop's records, nested ones included.
- Fields prefixed (string, non-null only): item `id`, `session`, `relay_conn`; board `id`, `session`; row `id`; activity `session`, `parent_session`, `driven_launch`; span `session`; message `id`, `session`. Left alone: person ids (`person`, `reply_by`, `annotation_by`, `handled_by`): a friend's stream is stored as `<person>/<stream>` and `public/people.js` `ownStream` strips it by the record's own `person`, so prefixing it would show `p_…/stream` on studio's shared-project cards, and the page needs only null against non-null to tell the owner from others. Also left alone: every integer (`revision`, `response_revision`, `action_version`, span `id`, GitHub numbers), `waits_on` labels, agent names, `host_session`, `machine`/`desk`/`pane`, paths. A `null` person stays `null` (the hub's owner is the laptop's owner on an owner pairing).

- [ ] **Step 1: Write the failing tests** in `test/all-ids.test.ts`:
  - `prefixes every id the design lists, nested ones too` — an item, a board with two rows, an archived brief row, an activity row with `parent_session` and `driven_launch`, a span, a message: each listed field becomes `ab12cd34_<old>`, `mac === 'ab12cd34'`, integers unchanged.
  - `leaves person ids as the hub wrote them` — `person: 'p_0123456789abcdef'`, `stream: 'p_0123456789abcdef/main'` come out unchanged, and `ownStream` of the result is `main`; a null person stays null.
  - `overwrites a mac the hub sent` — a hub item and a hub board whose row both arrive with `mac: 'this'` come out with `mac: 'ab12cd34'` on the item, the board and the row.
  - `splitId never reads a laptop id as prefixed` — a UUID, `ses_01HX…`, `p_0123456789abcdef`, `abcd1234-…` → `mac: null`; `ab12cd34_x` → `{ mac: 'ab12cd34', id: 'x' }`.
  - `does not change the record it was given` (input is frozen).
- [ ] **Step 2: Run** `npx vitest run test/all-ids.test.ts` — Expect FAIL.
- [ ] **Step 3: Implement** both modules; replace `etagMatches` in `src/viewer.ts` with the import.
- [ ] **Step 4: Run** `npx vitest run test/all-ids.test.ts test/viewer-snapshot-cache.test.ts test/boards-tags.test.ts` — Expect PASS.
- [ ] **Step 5: Commit** `all view: hub ids carry the hub's id; one ETag matcher`.

### Task 2.2: validate a hub half and merge each route

**Files:**
- Create: `src/all-merge.ts`
- Test: `test/all-merge.test.ts` (new)

**Interfaces:**
- Consumes: Task 2.1 prefixers.
- Produces: `type Half<T> = { mac: 'this' | string; body: T }` and, for each route, `validate<Route>(body: unknown): boolean` and `merge<Route>(halves: Half<unknown>[]): unknown`, collected in `MERGES: Record<AllRead, { validate(b: unknown): boolean; merge(h: Half<unknown>[]): unknown }>` where `AllRead` is one of the 14 GET paths. The laptop half is passed through `markThis`, hub halves through their prefixer, then merged. All merges take a list of halves (more than two Macs later).
- Merge rules (stores' tie-breakers are not in the bodies, so each adds `mac` (`this` first) then `id`):
  - `/api/items`: regroup `needsYou` and `notes` by project (`localeCompare`), items `created_at` DESC; `done` `created_at` DESC; `history`: `total`, `loaded` summed, `before` the later (null only if all null), `older` merged by `(project, agent)` summing `items` and `outcomes`, `latest` the later, ordered by project then agent.
  - `/api/items/history`: `done` concatenated, `created_at` DESC.
  - `/api/boards`, `/api/boards/archived`, `/api/boards/archived/plans`: concatenated, `updated_at` DESC. Two plans with one title stay two.
  - `/api/boards/archived/summary`: `plans` concatenated, `updated_at` DESC (`omitted` is per plan).
  - `/api/boards/tags`: `plans` concatenated; each tag replaced by `mergedTag(mac, tag)` = first 22 base64url characters of SHA-256 of `all1\n${mac}\n${tag}`. `/api/boards/plans`: `plans` concatenated, each `{ tag: mergedTag(mac, tag), plan: prefixed }`, in the order of the `ids` asked.
  - `/api/activity`: non-idle first by `started_at` ASC, then idle by `last_call_at ?? started_at` DESC.
  - `/api/activity/history`: `started_at` ASC.
  - `/api/projects/closed`: laptop names as they are, plus `closedKey(hub8, name)` = `` `${hub8}\u001f${name}` `` for each hub name; sorted.
  - `/api/links`: deduped on `(repo, branch, head_repo)` keeping the newest `fetched_at`; sorted by the triple; no `mac`.
  - `/api/issues`: union of nodes by `key` (on a clash the node with the later `observed_at` wins whole; equal times keep the laptop's), edges by `(kind, from, to)`, roots and aliases deduped, `truncated` summed field by field (`roots`, `ancestors`, `children`, `dependencies`, `edges`), `version: 1`; no `mac`.
  - `/api/messages`: `open` `created_at` ASC; `closed` `closed_at` DESC, trimmed to the newest 100.
- Validators mirror `public/snapshots.js` `validators` for the same routes, plus: every id the prefixer touches is a string.

- [ ] **Step 1: Write the failing tests** in `test/all-merge.test.ts` (bodies made by two real `createViewer`s on scratch DBs, read with `app.request`):
  - `regroups one project from both Macs into one group, newest first` (garden on both).
  - `keeps two plans with one project and title apart, each with its Mac` (two "Spring planting").
  - `sums history and keeps the later before`.
  - `gives a hub plan a tag that moves when the hub's tag moves, and the same tag in tags and plans`.
  - `keys a hub's closed project apart from the laptop's` — hub closed `garden`, laptop not → `['ab12cd34\u001fgarden']`.
  - `sorts sessions as the activity route does, across Macs`.
  - `dedupes a link both Macs hold`; `unions the issue graph`; `keeps the later observed_at when both Macs hold one issue key in two states`; `sums truncated field by field`.
  - `trims closed messages to 100`.
  - `refuses a hub body with a missing id or wrong shape` — each validator false for `{}`, `[{ id: 1 }]`.
  - `merges three halves` (laptop, `ab12cd34`, `cd56ef78`) for items and boards.
- [ ] **Step 2: Run** `npx vitest run test/all-merge.test.ts` — Expect FAIL.
- [ ] **Step 3: Implement** `src/all-merge.ts`.
- [ ] **Step 4: Run** it again — Expect PASS. Keep green: `test/snapshots.test.ts`, `test/closed-history-api.test.ts`.
- [ ] **Step 5: Commit** `all view: merge each release-1 list from both Macs`.

### Task 2.3: the hub half cache

**Files:**
- Create: `src/all-channel.ts`, `src/all-cache.ts`
- Test: `test/all-cache.test.ts` (new)

**Interfaces:**
- Consumes: holder types (mirror `electron/all-channel.d.cts` in `src/all-channel.ts`).
- Produces:
  - `src/all-channel.ts`: `type AllChannel`, `type AllStatus`, `ReadResult`, `ActResult` (as Task 1.2); `ALL_CHANNEL_KEY`; `takeAllChannel(): AllChannel | null` (reads and deletes the global once; null unless it has the three functions).
  - `src/all-cache.ts`: `recordsOf(mac: AllStatus['macs'][number], nowMs: number, staleMs?: number): 'live' | 'stale' | 'gone'` — `online` → live; `checking` → stale (greyed, and still counted: ruling 3); `offline` with a `since` → stale until `since + staleMs` (default `600_000`), then gone; `offline` with `since === null` (never online this run, so nothing is held) → gone at once; `refused`/`needs_update` → gone.
  - `createHubCache(opts: { channel: AllChannel; now?: () => number; staleMs?: number; maxEntries?: number /* 64 */; maxPlans?: number /* 500 */ }): { half(mac: string, route: string, query: Record<string,string>, validate: (b: unknown) => boolean): Promise<{ state: 'live' | 'stale' | 'missing'; body: unknown; tag: string | null }>; plans(mac: string, ids: string[], validate: (b: unknown) => boolean): Promise<{ state: 'live' | 'stale' | 'missing'; plans: Array<{ tag: string; plan: unknown }> }>; dirty(mac: string): void }`. `route` is the `ALL_ROUTES` key (Task 1.2).
- Behaviour of `half`: one entry per `(mac, route, query)`, least recently used out past 64. With an entry: answer at once; if the Mac is live **or checking** and no refresh of that key is running, start one in the background (a checking Mac's refresh is what ends `checking`, Task 1.2). Without an entry: wait for the read (the channel's 4.5 s), then answer; a failed wait answers `missing`. This is the only wait, and it happens once per key per boot: after All is chosen, or after the hub restarted. A 304 keeps the body; a 200 that fails `validate` deletes the entry (`missing`). A read whose `boot` differs from the Mac's recorded boot clears every entry (and every held plan) of that Mac first. An offline-but-stale Mac is served from the entry without a refresh; `gone` clears the Mac's entries and answers `missing`.
- `dirty(mac)` (after a hub write) never makes a read wait: it marks the Mac's entries due, and the next `half` of each answers at once with the old body and starts its refresh even if the last one ended a moment ago. The page keeps its own optimistic state for the write, so the old body for one tick shows nothing undone.
- Behaviour of `plans` (for `/api/boards/plans?ids=` and `/api/boards/archived/plans?ids=`, keyed by plan, not by query string, because the plans reader asks a new id set whenever a tag moves): a per-Mac store `id → { tag, plan }`, at most 500 plans, least recently used out. Answers at once with every asked id it holds, at whatever tag it holds it (the reader then sees an older merged tag and asks again next round, keeping the old plan on screen meanwhile). Asked ids it does not hold, or holds at a tag older than the Mac's latest tags half says, are read in the background in chunks of 10, one read per chunk in flight. Ids never held are left out of the answer; the reader already drops and re-asks those next round (`public/plans-reader.js:49-55`). The one wait: while the Mac has never had a plans read answered since its boot, the first call waits for its reads (4.5 s cap).

- [ ] **Step 1: Write the failing tests** in `test/all-cache.test.ts` (fake channel with held promises, number clock):
  - `waits for the first read only` — first `half` awaits the read; second answers before the held refresh resolves, and starts exactly one refresh.
  - `runs one refresh per key at a time`.
  - `sends the held ETag and keeps the body on a 304`.
  - `drops every entry of a Mac whose boot changed`.
  - `drops a body that fails validation, for that route only`.
  - `serves stale while offline, then missing after 10 minutes` — `since` T; at T+599 999 `stale`; at T+600 000 `missing` and entries gone.
  - `answers missing at once when offline and never online this run` (`since: null`).
  - `serves stale without a timer while checking, and keeps refreshing` — state `checking`: `half` answers the entry at once and starts one refresh; the fake channel answers 200 and moves the state to `online`; the next `half` is `live`.
  - `answers missing at once when refused or needs_update`.
  - `never waits after dirty` — with an entry, `dirty('ab12cd34')`, then `half` with the channel's read held: answers the old body before the held read resolves, and exactly one refresh started.
  - `answers held plans at once and reads the rest in the background` — store holds plan A at tag 1; ask `[A, B]` with the tags half saying A is at tag 2; the read for `[A, B]` is held; the answer comes before it resolves and holds A at tag 1 only; after it resolves, asking `[A, B]` gives A at tag 2 and B.
  - `waits for plans only on the Mac's first plans read`.
  - `takeAllChannel takes the hand-over once` — set the global, first call returns it, second returns null, global deleted; an object without `read` → null.
- [ ] **Step 2: Run** `npx vitest run test/all-cache.test.ts` — Expect FAIL.
- [ ] **Step 3: Implement** both modules.
- [ ] **Step 4: Run** it again — Expect PASS.
- [ ] **Step 5: Commit** `all view: the viewer's copy of the hub's lists, never waiting once it has one`.

### Task 2.4: the routes — gate, status, merged reads

**Files:**
- Create: `src/all-routes.ts`, `test/all-fixtures.ts`
- Modify: `src/viewer-server.ts` (after `const sharedSet = …` line 31: `const allChannel = takeAllChannel()`; after line 80, before `app.get('/*', staticFiles('./public'))`: `allRoutes(app, { channel: allChannel, gate: sharedSet.gate, local: (path, init) => app.request(path, init) })`). `src/viewer-server.ts` must not contain the letters `chat` in any case anywhere, comments and identifiers included (`test/prstate.test.ts:761`), and the lines pinned at `test/prstate.test.ts:802-807` stay byte for byte.
- Test: `test/all-routes.test.ts` (new); modify `test/remote-routes.test.ts`, `test/prstate.test.ts` (pins of `src/viewer-server.ts` text, only if they break)

**Interfaces:**
- Consumes: Tasks 2.1–2.3.
- Produces:
  - `allRoutes(app: Hono, deps: { channel: AllChannel | null; gate: string | null; local: (path: string, init?: RequestInit) => Response | Promise<Response>; now?: () => number }): void`.
  - Gate: header `x-agent-inbox-shared` equal to `gate` (`timingSafeEqual`), else `403 { ok: false, reason: 'forbidden' }`; `gate === null` refuses always.
  - `GET /api/all/status` → `{ available, reason, macs: [{ id, label, state, since, version, clock_offset_ms, records }] }` from `channel.status()` plus `recordsOf`; `channel === null` → `{ available: false, reason: 'not_in_process', macs: [] }`. No hub read. `Cache-Control: no-store`.
  - `GET /api/all/<route>` for the 14 reads: local half from `local('/api/<route>?<same query>')` (with the laptop's last tag as `If-None-Match`, keeping a per-URL memo of its body); hub halves from the cache for every Mac in `status.macs` whose `recordsOf` is not `gone` (the top-level `available` is not per Mac); merged with `MERGES`. For the two `?ids=` routes the ids are split by `splitId`: the laptop's go to `local` (skipped when there are none), each Mac's go to `cache.plans(mac, unprefixed ids, …)`; the answer keeps the asked order and leaves out ids neither side returned. Header `x-agent-inbox-all: <hub8>=<live|stale|missing>` (comma list). ETag only where the laptop route has one: `"all1-<22 base64url of SHA-256 over route+query, the laptop tag, and per Mac id, hub tag or none, state, records>"`; `If-None-Match` matching → bodyless 304. A failed local half answers the local status (as `/api/items` would). Never copies a hub header.
- `test/all-fixtures.ts`: `fakeChannel(hub: Hono, opts?: { id?: string; label?: string; version?: string; state?: …; since?: string }): AllChannel & { set(p: Partial<…>): void }` (read/act via `hub.request`), and `allApp(laptopDb, hubDb, opts)` returning the laptop `createViewer` with `allRoutes` registered on it and the gate `ALL_GATE = 'a'.repeat(64)` (64 lowercase hex, the only shape the preload and `public/shared-settings.js:202` accept; every test uses this constant).

- [ ] **Step 1: Write the failing tests** in `test/all-routes.test.ts` (two scratch DBs through `test/all-fixtures.ts`):
  - `refuses without the gate secret, and always without one` (403 JSON for a wrong header, no header, and `gate: null`).
  - `says why All is not available` — `channel: null` → `not_in_process`; guest, refused, needs_update rows from a fake status.
  - `merges /api/all/items from both Macs` — a studio question shows as `ab12cd34_<id>` with `mac: 'ab12cd34'`; the laptop's keeps its id with `mac: 'this'`.
  - `answers with the laptop's boot when the hub's boot changes` — `x-inbox-boot` of `/api/all/items` equals `/api/items`'s, across a hub restart.
  - `never passes the hub's x-agent-inbox-scope or ETag through`.
  - `answers 304 to its own ETag, and changes the ETag when studio goes offline` (state `offline` → new tag, header `ab12cd34=stale`).
  - `answers the laptop half alone when the hub body is bad` (hub `/api/items` returns `{}` → laptop items intact, header `=missing`).
  - `serves the plans reader` — tags then `?ids=` with one laptop and one prefixed id return both plans with the tags the tags route gave; `?ids=` of 10 prefixed ids makes one hub read.
  - `never slows the laptop's half once the hub has answered` — after one good round, the fake channel's reads hang: `/api/all/items`, a mixed `/api/all/boards/plans?ids=` with a new set of ids (a laptop plan and a studio plan whose tag moved), and `/api/all/items` right after a studio write each answer in under 100 ms with the laptop's records whole (measured with the real clock; the held hub reads are released after the assertions).
  - `answers the laptop half alone after 10 minutes offline`.
  - In `test/remote-routes.test.ts`: new `it('classifies every /api/all route as loopback-only')` — build `new Hono()`, `allRoutes(app, { channel: null, gate: null, local: () => new Response('') })`, collect `app.routes` under `/api/all/`, expect each `remoteRouteAllowed(method, path) === false`, and the list equals a literal `ALL_LOOPBACK` of 15 GETs and 19 POSTs (the POSTs arrive in PR 3; add them there).
- [ ] **Step 2: Run** `npx vitest run test/all-routes.test.ts test/remote-routes.test.ts` — Expect FAIL.
- [ ] **Step 3: Implement** `src/all-routes.ts` and the two lines in `src/viewer-server.ts`.
- [ ] **Step 4: Run** `npx vitest run test/all-routes.test.ts test/remote-routes.test.ts test/prstate.test.ts test/dead-exports.test.ts test/viewer-remote.test.ts test/slow-link-server.test.ts` — Expect PASS.
- [ ] **Step 5: Commit** `all view: loopback /api/all routes with merged lists and the hub's state`.

---

## PR 3: Viewer: routed writes

### Task 3.1: a write goes to the Mac that holds its record

**Files:**
- Modify: `src/all-routes.ts`, `test/remote-routes.test.ts` (`ALL_LOOPBACK` gains the POSTs)
- Test: `test/all-writes.test.ts` (new)

**Interfaces:**
- Consumes: `splitId`, `createHubCache().dirty`, the channel's `act`.
- Produces: `POST /api/all/<path>` for the 17 single-record writes (items ×8, boards archive/unarchive, rows ×5, session message, withdraw). Ids are read from the path segments (`:id`, `:rowId`, `:session`). No prefix on any → `local('/api/<path>', same method/headers/body)` and its answer. All ids carry the same prefix, and it is a connected Mac → strip it, `channel.act({ route, params, body })`; `{ ok: true }` → the hub's status and JSON body, and `cache.dirty(hub8)`; refusals before sending → `503 { ok: false, reason }`; `not_sent` → `502 { ok: false, reason: 'not_sent' }`. Mixed or unknown prefixes → `400 { ok: false, reason: 'mixed_macs' | 'not_found' }`. A write answer that carries a record (`message` in send/withdraw) has that record prefixed. The body's new message `id` is never prefixed.

- [ ] **Step 1: Write the failing tests** in `test/all-writes.test.ts`:
  - `sends a prefixed id to the hub with the prefix stripped` — reply on `ab12cd34_<id>`: the hub DB has the reply, the laptop DB does not; row `handled` strips both `:id` and `:rowId`.
  - `never sends an unprefixed id to the hub` — resolve on a laptop id: `act` spy never called, laptop item resolved.
  - `refuses mixed prefixes` (`/api/all/boards/<laptop>/rows/ab12cd34_<row>/handled` → 400).
  - `says studio can't be reached without sending` — state offline → 503 `offline`, act not called.
  - `says not sent when the hub may have it` — act → `not_sent` → 502.
  - `refreshes after a hub write without waiting` — after a hub reply, the next `/api/all/items` answers at once (old hub body) and starts a hub read; the one after that read settles shows the reply.
  - `prefixes the message a send returns`.
  - `passes the hub's own refusal through` — a studio `@sessions` approval reply → 200 `{ ok: false, reason: 'launch_ask' }`.
- [ ] **Step 2: Run** `npx vitest run test/all-writes.test.ts` — Expect FAIL.
- [ ] **Step 3: Implement** the write routes in `src/all-routes.ts`.
- [ ] **Step 4: Run** `npx vitest run test/all-writes.test.ts test/all-routes.test.ts test/remote-routes.test.ts` — Expect PASS. Keep green: `test/viewer.test.ts`, `test/action-viewer.test.ts`.
- [ ] **Step 5: Commit** `all view: each write goes to the Mac that holds the record`.

### Task 3.2: close and reopen a project on both Macs

**Files:**
- Modify: `src/all-routes.ts`
- Test: `test/all-writes.test.ts`

**Interfaces:**
- Produces: `POST /api/all/projects/close` and `/reopen` (`{ project }`): every connected Mac must be `online` (else `503 { ok: false, reason: 'offline' | 'checking' | … }`, nothing written); the hub first via `act`; a hub answer other than `{ ok: true }` is returned as it is and nothing is written on the laptop; `not_sent` → 502 and nothing on the laptop; then `local(...)` and its answer. `cache.dirty(hub8)` after a hub write.

- [ ] **Step 1: Write the failing tests**:
  - `closes on both Macs, hub first` (order recorded; both closed sets hold `garden`).
  - `writes nothing on the laptop when the hub write fails` (hub 200 `{ ok: false, reason: 'reserved_project' }`, and a `not_sent`).
  - `refuses while the hub is not online, writing nothing`.
  - `leaves a project already closed on one Mac only as it is` — no write without a press; `/api/all/projects/closed` lists `garden` and not `ab12cd34\u001fgarden`.
  - `reopens on both`.
- [ ] **Step 2: Run** `npx vitest run test/all-writes.test.ts` — Expect FAIL.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** `npx vitest run test/all-writes.test.ts test/remote-routes.test.ts` — Expect PASS.
- [ ] **Step 5: Commit** `all view: close and reopen a project on both Macs or neither`.

---

## PR 4: Main: the third choice, remembered and routed (not offered)

Dormant: nothing in this PR calls `showAll` or `show('all')`; PR 7 adds the menu item, strip segment and Settings button.

### Task 4.1: remember All

**Files:**
- Modify: `electron/remote-connect.cjs` (`setShown` `:827`, `storedHub` `:851`), `electron/remote-connect-rules.cjs` (`activeOf` `:416`), both `.d.cts`
- Test: `test/remote-connect.test.ts` (block 'setShown' `:1182`)

**Interfaces:**
- Produces: `setShown(id: string, shown: boolean | 'all')` writes `shown: true`, `shown: 'all'` or no key; `storedHub().shown: boolean | 'all'`. `activeOf` keeps `shown === true` for the hub view and adds `all: entry.shown === 'all'`, so an older app reads `'all'` as This Mac.

- [ ] **Step 1: Write the failing tests**: `remembers All` (round trip; file holds `"shown": "all"`), `reads All as This Mac for the hub view` (`activeOf(...).shown === false`), `refuses another word` (`setShown(id, 'both')` → `bad_request`), and update 'reads only exactly true from the file' to also expect `'all'` from `storedHub()`.
- [ ] **Step 2: Run** `npx vitest run test/remote-connect.test.ts` — Expect FAIL.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** it again — Expect PASS.
- [ ] **Step 5: Commit** `all view: the pairing file remembers All; older apps read it as This Mac`.

### Task 4.2: the hub view's mode, and the bridge that carries it

**Files:**
- Modify: `electron/hub-view.cjs` (+ `.d.cts`): `show` `:939`, `restore` `:973`, `report` `:390`, `ownerChanged` `:988`, `registerHubIpc` `connect-view` `:1154` and `connect-show` `:1230`, `hubMenuItems` `:241`; `electron/setup-preload.cjs` (`connectView` `:720`, `show` `:921`); `electron/main.cjs` (`onChosen` `:1119`, restore `:1160`)
- Test: `test/hub-view.test.ts`, `test/remote-preload.test.ts`, `test/main-ipc.test.ts`

**Interfaces:**
- Produces:
  - Hub view: `mode(): 'this' | 'hub' | 'all'`; `showAll(chosen?: boolean): { ok: true } | { ok: false, reason: 'destroyed' | 'not_found' | 'not_owned' }` (sets the hub view hidden and All on; reports `(hubId, 'all')` when chosen); `show(null)` without `chosen` keeps All (Settings…, Help, a This-Mac notification); `show(null, true)` and `show(id)` end All; `ownerChanged` that loses `mayShow()` ends All; `restore(id, shown: true | 'all')`. `current()` keeps its meaning (the hub id while the hub's view is on top).
  - `hubMenuItems({ connection, showing, mode, allAvailable, show, showAll, offerAll })`: returns the two radios as today while `offerAll !== true` (PR 7 turns it on); This Mac's `checked` is `mode === 'this'`.
  - `connect-view` answer adds `mode`; `connect-show` accepts the literal `'all'` and calls `showAll(true)`.
  - Preload: `connectView` passes `mode` only if one of the three words; `agentInboxConnect.show('all')` is accepted.
  - `onChosen(id, shown)` passes `'all'` to `remoteConnect.setShown`; the start-up restore calls `restore(hub.id, hub.shown)` for `true` or `'all'`.

- [ ] **Step 1: Write the failing tests**:
  - `test/hub-view.test.ts`: `showAll hides the hub view and reports all once`; `Settings and a notification keep All` (`openSettings` while in All: mode stays `all`, `fromHub` false); `the person's This Mac ends All` (`show(null, true)`); `losing the owned page ends All`; `restores All at start`; `the menu pair is unchanged until All is offered` (`offerAll` false → the two radios exactly as today).
  - `test/remote-preload.test.ts` ('agentInboxConnect' `:477`): `passes mode`, `drops an unknown mode`, `show('all') reaches connect-show`.
  - `test/main-ipc.test.ts`: `connect-show 'all' calls showAll(true)`; `onChosen stores all`.
- [ ] **Step 2: Run** `npx vitest run test/hub-view.test.ts test/remote-preload.test.ts test/main-ipc.test.ts` — Expect FAIL.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** them again plus `test/help-menu.test.ts test/dom/hub-strip.test.ts test/dom/settings-from-hub.test.ts` — Expect PASS.
- [ ] **Step 5: Commit** `all view: main keeps a third mode beside This Mac and the hub`.

### Task 4.3: notifications land in the merged page while All is on

**Files:**
- Modify: `electron/main.cjs` (hub watch `show` `:1278-1282`, lost-hub notice `show` `:1126`), `electron/hub-view.cjs` + `.d.cts` (`allLandHash`, beside `LAND_HASH` `:45`, exported)
- Test: `test/hub-view.test.ts`, `test/main-ipc.test.ts`

**Interfaces:**
- Produces: `allLandHash(hubId: string, hash: string): string | null` in `electron/hub-view.cjs` — `hubId` must match `/^[0-9a-f]{8}$/`; `#item/<rest>` with `LAND_HASH` → `` `#item/${hubId}_${rest}` ``; anything else null. It lives here, not in `electron/all-channel.cjs`, so PR 4 needs nothing from PR 1. In All: the hub watch's click brings the window forward and sets `location.hash` to `allLandHash(id, hash)` on the local page, never `hubView.show(id)` or `land`; the lost-hub notice only brings the window forward. Outside All, both act as today. `badgeTotal` and the Dock badge are untouched.

- [ ] **Step 1: Write the failing tests**: in `test/hub-view.test.ts` the `allLandHash` table (`#item/abc` → `#item/ab12cd34_abc`; `#plans`, `#item/` + 201 chars, bad hub id → null); in `test/main-ipc.test.ts` `a studio notification click in All lands in the merged page` (records `executeJavaScript` with `location.hash = "#item/ab12cd34_…"` and no `hubView.show`), `in the hub view it shows the hub as before`.
- [ ] **Step 2: Run** `npx vitest run test/hub-view.test.ts test/main-ipc.test.ts` — Expect FAIL.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** them again plus `test/attention-watch.test.ts` — Expect PASS.
- [ ] **Step 5: Commit** `all view: a studio notification opens its card in the merged page`.

---

## PR 5: Page: reads, counts and writes in All (not offered)

Dormant: the page enters All only when `agentInboxConnect.view().mode === 'all'`, which nothing can store before PR 7.

### Task 5.1: the page's mode, gate and URL rewrite

**Files:**
- Create: `public/all-view.js`, `public/mac.js`
- Modify: `public/app.js` (fetcher at `:153`, the two plain fetches `:1143`/`:1149`, `load()` start and its `allSettled`, `lastData`, `frameInputs` `:4427`, the `onShowing`/`onChange` wiring near `:14985`), `test/dom/harness.ts` (`BootOptions.extend?: (app: Hono) => void`, called in `mountViewer` after `createViewer`)
- Test: `test/all-view.test.ts` (new, pure), `test/dom/all-reads.test.ts` (new)

**Interfaces:**
- Consumes: PR 2 routes; PR 4 `view().mode`; `window.agentInboxShared.gate()`.
- Produces:
  - `public/mac.js`: `HUB_PREFIX = /^([0-9a-f]{8})_(.+)$/`; `macOf(record): string` — the first of: an 8-hex `record.mac`; the prefix of `record.id`, `record.session` or `record.board_id` when one matches `HUB_PREFIX`; `'this'` (outside All records carry no `mac` and no prefixed id, so they stay `'this'`); `isThis(record): boolean` (`macOf(record) === 'this'`, the only test bridges and hub-only checks use: a hub record that arrived with `mac: 'this'` still fails it by its id); `unprefixed(id: string): string`; `shortId(id: string): string` (first 6 of `unprefixed`); `closedKey(mac: string, project: string): string` (`project` for `'this'`, else `` `${mac}\u001f${project}` ``); `isClosedFor(closed: Set<string>, entity: { project: string; mac?: string }): boolean`.
  - `public/all-view.js`: `ALL_READS` (the 14 paths); `ALL_WRITES` (route patterns of PR 3); `installAllView({ connect, shared, fetchImpl, setTimeout, onChange })` → `{ ready(): Promise<void>; on(): boolean; url(path: string): string; init(url: string, init?: RequestInit): RequestInit; readStatus(signal?: AbortSignal): Promise<AllStatus | null>; status(): AllStatus | null; label(mac: string): string | null; live(mac: string): boolean; countable<T extends { mac?: string }>(records: T[]): T[] }`. `on()` is true when the last `view()` said `mode: 'all'` and the gate secret is held; the secret is kept only if it matches `/^[0-9a-f]{64}$/`, as `public/shared-settings.js:202` does. `ready()` resolves at the first `view()` answer or after 1000 ms, at once without a bridge. `label('this') === 'This Mac'`. `live(mac)` is false when the status says that Mac's `records` is `stale` (draws grey, disables actions). `countable(records)` keeps the laptop's records and those of Macs whose status `state` is `online` or `checking` (the Dock's own rule: it counts the hub while the connection is online, which it still is while checking); it leaves out `offline` Macs' greyed records. A status read that answers 403 turns `on()` false (not in process).
  - `app.js`: `load()` awaits `allView.ready()` first; while `allView.on()`, the snapshot fetcher, activity and closed reads go through `allView.url`/`init`, the tick also reads `/api/all/status` into `lastData.allStatus`, and that body is in `frameInputs`. A mode change calls `forceRender()` and `reloadAndPaint()`. `/api/version`, `/api/launches`, `/api/mesh/*`, `/api/shared-location/files`, `/api/usage`, `/api/chats` stay local.

- [ ] **Step 1: Write the failing tests**:
  - `test/all-view.test.ts`: `rewrites only release-1 routes while on` (`/api/items` → `/api/all/items`; `/api/version`, `/api/launches` unchanged; off → unchanged); `adds the gate header only to /api/all`; `ready resolves after 1 s without an answer`; `drops a gate secret that is not 64 hex`; `countable leaves out an offline Mac's records and keeps a checking Mac's`; `mac.js` table for `shortId('ab12cd34_0f1e2d3c-…') === '0f1e2d'`, `isClosedFor`, and `isThis` false for `{ id: 'ab12cd34_x', mac: 'this' }` and for a board row `{ id: 'ab12cd34_r' }` with no `mac`, true for `{ id: '0f1e2d3c-…' }`.
  - `test/dom/all-reads.test.ts` (harness `extend` registers `allRoutes` with `fakeChannel` over a second DB; fake `agentInboxConnect` answering `{ available: true, hub: { id: 'ab12cd34', label: 'studio', … }, mode: 'all' }`, `agentInboxShared.gate` answering `ALL_GATE` from `test/all-fixtures.ts`, `agentInboxDesk.connection` `{ mode: 'local' }`): `the first tick of a remembered All reads /api/all/items, never /api/items`; `shows both Macs' questions in Needs you`; `keeps /api/version local`; `goes back to This Mac's reads when the mode changes`; `does not reload when studio restarts`.
- [ ] **Step 2: Run** `npx vitest run test/all-view.test.ts test/dom/all-reads.test.ts` — Expect FAIL.
- [ ] **Step 3: Implement** the two modules and the `app.js` wiring.
- [ ] **Step 4: Run** them again plus `test/shell.test.ts test/snapshots.test.ts test/plans-reader.test.ts test/dom/conditional-poll.test.ts test/dom/idle-frame.test.ts test/dom/viewer-restart.test.ts test/dom/hub-mode.test.ts test/dead-exports.test.ts` — Expect PASS (update a `shell.test.ts` source pin only where the text it pins moved, and say so in the commit).
- [ ] **Step 5: Commit** `all view: the page reads both Macs while All is chosen`.

### Task 5.2: closure by record, and counts that equal the Dock badge (but while studio needs an update)

**Files:**
- Modify: `public/attention.js` (`:174-177`, `:199-209`, `:235-244`, `:264-274`), `public/dashboard.js` (`validProject` `:53-73`), `public/relay.js` (`:40-43`), `public/sessions.js` (`:148`, `:294`), `public/app.js` (counts: `applyBadge` `:1722`, `paintTabCounts` `:4376`, `paintQueueCount` `:8605`, `renderRail` `:7580`, `buildDeck` `:4886`, `renderSessionsIndicator` `:8490`; record-level closure: link preview `:1396`, plans and sessions lists `:2348`, `:2352`, `include` `:3967`, the write-state check `:4717` (`'projectClosed'`), `:5889`, Find `:10376`, `:10392`, the answer box's `projectClosed` `:12081` and `:12137`)
- Test: `test/attention.test.ts`, `test/dom/all-counts.test.ts` (new)

**Interfaces:**
- Consumes: Task 5.1 `isClosedFor`, `allView.countable`.
- Produces: every `closed.has(x.project)` / `closedSet().has(x.project)` that asks about one record, in those pure modules and at the `app.js` lines above, becomes `isClosedFor(closed, x)` (for a row, its board: `isClosedFor(closed, owner.board)`; for the link preview, the anchor's card record). Name-level uses keep reading plain names, which are the laptop's closed set: the rail's `hide` `:2788`, rail fold `:7411-7458`, `:7563`, `:13333`, peeking `:13553`, the closed banner, lens, and the Close/Reopen choice. Every count site passes `allView.countable(...)` of its items and boards. The title badge then equals the Dock badge in every state but `needs_update` (Global Constraints).

- [ ] **Step 1: Write the failing tests**:
  - `test/attention.test.ts`: `closes a hub record by the hub's set only` — closed `['ab12cd34\u001fgarden']`: a studio garden ask is out, a laptop garden ask counts; closed `['garden']`: the reverse.
  - `test/dom/all-counts.test.ts`: `the title badge equals laptop asks plus online studio asks`; `an offline studio stops counting at once` (status `offline` → title, Home tab, Needs you header and rail badges show the laptop's 3); `a checking studio is greyed and still counted` (status `checking` → title shows laptop plus studio; Task 6.2 adds the grey); `a needs-update studio shows and counts the laptop only`; `a project closed on studio only still counts the laptop's asks`; `a project closed on the laptop only leaves studio's ask answerable and findable` (closed `['garden']`: a studio garden ask has no `projectClosed` on its answer box, its write state is not `'projectClosed'`, and Find lists it).
- [ ] **Step 2: Run** `npx vitest run test/attention.test.ts test/dom/all-counts.test.ts` — Expect FAIL.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** them again plus `test/dom/closed-projects.test.ts test/dom/render-agreement.test.ts test/dom/reserved-projects.test.ts test/rail.test.ts test/dashboard.test.ts test/relay.test.ts test/sessions.test.ts test/shell.test.ts` — Expect PASS.
- [ ] **Step 5: Commit** `all view: each record closes by its own Mac; greyed records never count`.

### Task 5.3: writes in All

**Files:**
- Modify: `public/app.js` (`postJSON` `:1436`, `closeProjectAction` `:13740`, `reopenProjectAction` `:13789`, `applyProjectMutationIntents` `:13695`, `postMessage` `:8248`, `reconcileMessageDrafts` `:8347`)
- Test: `test/dom/all-writes.test.ts` (new)

**Interfaces:**
- Produces: `postJSON` sends `allView.url(url)` with `allView.init(...)` while All is on (the guest check still reads the original URL). A `502`/`503` from `/api/all/` with a JSON `reason` is handled in a branch placed **before** `postJSON`'s `console.error` (`public/app.js:1466-1469`), because these refusals are expected and the DOM harness fails a test on any unexpected `console.error`; it writes `#status` from `ALL_WRITE_WORDS`: `offline`/`checking`/`busy` → `studio can't be reached; try again`; `not_sent` → `Not sent: studio may not have it. Your draft is kept.` (label from status); it still returns `null`, so callers keep drafts as for any failed write. Close/reopen intents in All add or remove both `name` and `closedKey(hub8, name)`. A message to a session `ab12cd34_<s>` keeps its draft under `ab12cd34_<uuid>` and sends body id `<uuid>`.

- [ ] **Step 1: Write the failing tests** in `test/dom/all-writes.test.ts` (real input events, pointerdown/up/click, as `press-guard.test.ts`):
  - `answers a studio question and a laptop question` (each DB gets its own reply; `bridge.posts` shows `/api/all/items/ab12cd34_…/reply` and `/api/all/items/<laptop id>/reply`).
  - `keeps the draft and says not sent` (hub act → `not_sent`; the typed text is still in the field; `#status` text as above; no `expectConsoleError`, so the test also proves nothing is logged).
  - `closes a project on both Macs from the rail` and `says studio can't be reached when closing while offline`.
  - `matches a message to a studio session with its prefixed id` (no "Not delivered", one POST).
  - `never rewrites a launch write` (`/api/launches/:id/interrupt` stays local).
- [ ] **Step 2: Run** `npx vitest run test/dom/all-writes.test.ts` — Expect FAIL.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** it again plus `test/dom/durable-drafts.test.ts test/dom/stranded-answers.test.ts test/dom/session-messages.test.ts test/dom/closed-projects.test.ts test/shell.test.ts` — Expect PASS.
- [ ] **Step 5: Commit** `all view: the page's writes go through the merged routes`.

### Task 5.4: joins stay on one Mac; ids and builds read right

**Files:**
- Modify: `public/lanes.js` (`linkedPlan` `:73`), `public/sessions.js` (`attributeAsks` `:325`), `public/app.js` (`workingPlanIds` `:10587`, `b.id.slice(0, 6)` `:11069`, `identity.id.slice(0, 6)` `:6051`), `public/livebar.js` (`sessionBuild` `:235`, which both `app.js:3430` and the sessions indicator's `sessionsSummary` at `app.js:8493` call), `public/boards.js` (stalled rule `:71-80`)
- Test: `test/lanes.test.ts`, `test/sessions.test.ts`, `test/livebar.test.ts`, `test/dom/all-joins.test.ts` (new)

**Interfaces:**
- Produces: each join by project+stream+agent also requires `macOf(a) === macOf(b)`; the two `slice(0, 6)` sites use `shortId`; `sessionBuild` itself returns `null` (no hint) for a row that is not `isThis`, so the card and the indicator agree.

- [ ] **Step 1: Write the failing tests**: `never joins a session to the other Mac's plan` (lanes and sessions units, and a DOM case: laptop session on garden/main/claude shows no plan line for studio's garden plan; Plans' Stalled ignores it); `shows a studio plan's own short id` (`#0f1e2d`, not `#ab12cd`); `asks no studio session to update agents` (in `test/livebar.test.ts` for `sessionBuild`, and in the DOM case on both the session card and the sessions indicator); `studio sessions show as ordinary cards with no park, stop or interrupt`.
- [ ] **Step 2: Run** `npx vitest run test/lanes.test.ts test/sessions.test.ts test/livebar.test.ts test/dom/all-joins.test.ts` — Expect FAIL.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** them again plus `test/dom/working-quiet-lanes.test.ts test/dom/ux-plans.test.ts test/boards.test.ts test/livebar.test.ts` — Expect PASS.
- [ ] **Step 5: Commit** `all view: plans and sessions join only on their own Mac`.

---

## PR 6: Page: what All draws

Dormant as PR 5. Everything here must match pictures 02, 02b, 03a, 03b, 04, 05 of the v2 gallery.

### Task 6.1: Mac chips, and Find searches the Mac

**Files:**
- Modify: `public/mac.js` (`macChips`), `public/rowview.js` (`rowModel` `:185`), `public/app.js` (`needsRowEl` `:9270-9335`, card head `cardDetailsHtml` `:6039`, outcomes `:4132-4152`, plan line `:11049`, Find `fillFindMain` `:9905-9919` and `updateFindRow` `:9943`), `public/agents-home.js` (`metaOf` `:345`), `public/plans-lane.js` (`:146-167`, aria `:195-199`), `public/search-index.js` (`itemFields` `:23`, `boardFields` `:48`), `public/style.css`
- Test: `test/mac-chips.test.ts` (new), `test/dom/all-chips.test.ts` (new), `test/search-index.test.ts`

**Interfaces:**
- Produces: `macChips<T>(records: T[], keyOf: (r: T) => string, labelOf: (mac: string) => string | null): Map<T, string | null>` — a hub record always gets its Mac's label; a laptop record gets `This Mac` only when a hub record with the same key is in the same list. Keys per surface: project (Needs you, Working groups, Find), title (Plans, Plans in progress). Chip markup `<span class="mac-chip">label</span>` with `textContent`/`esc`. Chip CSS (pictures report): `border-radius: var(--radius-pill)`, `font-size: var(--fs-tag)`, weight 500, `color: var(--app-text-soft)`, border `color-mix(in srgb, var(--app-text) 16%, transparent)`, fill `color-mix(in srgb, var(--app-text) 4%, transparent)`, height 18px. Places: Needs you rows right side before the age; open card after the project name; session cards after agent · branch; plans after the title; Find after the project. The chip is part of `rowModel`, `metaOf` and `updateFindRow` signatures so it repaints. `search-index` adds a `mac` field (`Mac`, the label) only while All is on (the index builders take an optional `macLabel(record)`; `app.js` passes it only when `allView.on()`): a hub record is indexed with its Mac's label, a laptop record with `This Mac`. Outside All no `mac` field exists, so typing `mac` or `this` in This Mac's Find matches nothing new.

- [ ] **Step 1: Write the failing tests**: `macChips` table (garden on both → both chipped; kitchen laptop-only → none); DOM: `chips studio's records and This Mac's only beside them` (picture 02 rows), `chips both Spring planting plans` (picture 04), `draws a hostile label as text` (label `<img src=x onerror=…>` → no `img` element), `finds studio's cards by typing studio`; `This Mac's Find does not match mac or this` (in `test/search-index.test.ts`: no `macLabel` → no `mac` field; and a DOM case outside All); CSS pin in `test/dom/all-chips.test.ts` that `.mac-chip` uses only the tokens above.
- [ ] **Step 2: Run** `npx vitest run test/mac-chips.test.ts test/dom/all-chips.test.ts test/search-index.test.ts` — Expect FAIL.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** them again plus `test/look-shape.test.ts test/look-stray.test.ts test/look-tokens.test.ts test/rowview.test.ts test/dom/ux-home.test.ts test/dom/plans-lane.test.ts test/dom/ux-find.test.ts test/dom/hub-mode.test.ts` — Expect PASS.
- [ ] **Step 5: Commit** `all view: each record says its Mac where it needs telling apart`.

### Task 6.2: a dropped hub greys, then leaves

**Files:**
- Modify: `public/app.js` (row, card, session, plan, outcome and Find builders; `needsYouHeader` `:8654`; Find status `setFindStatus` `:9816`), `public/agents-home.js`, `public/plans-lane.js`, `public/style.css`
- Test: `test/dom/all-offline.test.ts` (new)

**Interfaces:**
- Produces: records of a Mac with `records: 'stale'` get class `mac-stale` (content at 50% opacity; the open card is not faded), "last read 9:42" in place of their age (time from `since`, `toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })`), and every action control `disabled` with title `studio can't be reached`; the open ask keeps its draft and shows the line `studio can't be reached, so answers wait. Your draft is kept; send it when studio is back.` With `records: 'gone'` and state `offline`, a quiet line above Needs you reads `studio can't be reached since 9:42`, or `studio can't be reached` when `since` is null (never online this run) (none while stale: picture 3a has no line). Find shows `not searched on studio` when the history read's `x-agent-inbox-all` says `missing` or `stale` during a query. `checking` greys without the line and never leaves on a timer (it keeps counting, Task 5.1).

- [ ] **Step 1: Write the failing tests**: `greys studio's records with last read` (picture 3a), `disables studio's buttons with the reason, and keeps This Mac's live`, `keeps a typed draft on a studio card through offline and its exit` (type, go offline, advance 10 min: card gone, the draft is an unsent response), `shows the quiet line only after studio's records leave` (3b), `says only that studio can't be reached when it was never online this run`, `says not searched on studio`, `greys without a line while checking`.
- [ ] **Step 2: Run** `npx vitest run test/dom/all-offline.test.ts` — Expect FAIL.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** it again plus `test/dom/idle-frame.test.ts test/dom/ux-home.test.ts test/dom/stranded-answers.test.ts test/look-shape.test.ts test/look-stray.test.ts` — Expect PASS.
- [ ] **Step 5: Commit** `all view: an unreachable studio fades, then leaves with one quiet line`.

### Task 6.3: what only one Mac can do

**Files:**
- Modify: `public/app.js` (`isLaunchAskItem` sites `:3043, 3443, 8536, 9289, 12083, 12396, 12873, 13142, 13158, 13363`; `sendReply` `:12392`; `initLinkOpening` `:15029`; `paintPlace` `:3503-3511` (Copy attach command); `archiveStalled` `:10915` / `archiveReport` `:11004`; Find's Chats chip `paintFindChatsLines` `:10178`; Home's activity card figure line), `public/launch-ui.js` (`approve` `:280`), `public/link-open.js`, `electron/setup-preload.cjs` (`linkRequest` `:113`), `electron/link-open.cjs` (`openLinkRequest`), `electron/launch-controller.cjs` (`approve` `:1186`)
- Test: `test/dom/all-hub-only.test.ts` (new), `test/launch-electron.test.ts`, `test/electron-links.test.ts` (preload `linkRequest` and main's `openLinkRequest`)

**Interfaces:**
- Produces:
  - A studio `@sessions` approval: no answer buttons; a box (`--app-soft`, `--radius-card`, `--app-border`) with head `Answer on studio`, line `This session runs on studio, and this app drives it there. Approve or deny it in studio's Inbox.` and an outlined **Show studio** button calling `agentInboxConnect.show(hub8)` (picture 05).
  - `launchUi.approve` returns the refusal text without calling the bridge for `macOf(item) !== 'this'`; main's `approve` refuses an item id matching `^[0-9a-f]{8}_` with `refused('This approval is answered on its own Mac.')`.
  - A studio card's or row's file and folder links (and `repo_root`) are drawn as text `… (on studio)`, never through `link-open` (release 2 opens copies). The decision is per entity with `isThis`, so a studio plan's row is text too.
  - Main refuses too (spec Security rule 2, "in the page and again in main"): the page's file link request carries `mac: macOf(record)`; `linkRequest` in the preload passes `mac` through only when it is `'this'` or 8 hex, and drops the request otherwise; main's `openLinkRequest` answers `{ ok: false, reason: 'unavailable' }` for a `kind: 'file'` request whose `mac` is present and not `'this'`. A request without `mac` (every page outside All, older pages) is handled as today. This check is only as good as the page naming the record's Mac; main cannot tell a hub path by itself.
  - A studio session's "Copy attach command" is not offered: `paintPlace` draws the command as text, `tmux attach -t '=<desk>' (on studio)`, with no Copy button, for a row that is not `isThis` (spec Security rule 3). "Open in claude.ai" stays (an ordinary web link from a checked id).
  - `archiveReport(n, done, changed, kept, failed, byMac?: Map<string, { done: number; failed: number }>)`: with more than one Mac in `byMac`, failures say their Mac (`2 on studio could not be archived`).
  - Find's Chats chip reads `Chats on this Mac` while All is on.
  - Home's activity card tokens line says `This Mac` while All is on (its spans cover both Macs; tokens are summed in release 2).

- [ ] **Step 1: Write the failing tests**: `shows a studio approval without buttons, with Show studio` (real press on Show studio → `show('ab12cd34')`); `never calls the approve bridge for a studio item` (spy count 0, also via the keyboard path at `:13363`); in `test/launch-electron.test.ts` `refuses a prefixed item id`; `draws a studio file link as text` (a card and a plan row, the row arriving with `mac: 'this'` and a prefixed id); `main refuses a file link for a record of another Mac` (`openLinkRequest` with `mac: 'ab12cd34'` → `unavailable`, the shell never called; without `mac` → opened as today; the preload drops `mac: '../x'`); `shows a studio session's attach command as text naming studio, with no Copy`; `reports Archive all per Mac`; `labels the Chats chip and the tokens line This Mac`.
- [ ] **Step 2: Run** `npx vitest run test/dom/all-hub-only.test.ts test/launch-electron.test.ts test/electron-links.test.ts` — Expect FAIL.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** them again plus `test/dom/launch-ask-refusal.test.ts test/dom/driven-sessions.test.ts test/dom/archived-plans.test.ts test/dom/dashboard-hours-tokens.test.ts test/dom/ux-find.test.ts` — Expect PASS.
- [ ] **Step 5: Commit** `all view: studio-only actions say where they are done`.

---

## PR 7: The offer, and the proof

### Task 7.1: the strip's three-way switch

**Files:**
- Modify: `public/hub-strip.js` (`build` `:107`, `paint` `:131`, `cover` `:88`, `guardKey` `:68`), `public/style.css` (`.hub-strip` block `:3531-3554`, and the page offsets: `#topbar` `:1145`, `.sidebar-shell` `:839`, `#rail` `:489`, `.inspector-resizer` `:879`, `.nrow-card` and `--card-max` `:1430-1472`, `.dash-focus` `:1938`, `.guide-sheet` `:2868`)
- Test: `test/dom/hub-strip.test.ts`, `test/dom/all-strip.test.ts` (new)

**Interfaces:**
- Consumes: `view().mode`, `view().hub`, `/api/all/status` (through `allView.status()`).
- Produces: the strip draws in the hub view and in All (not in This Mac). No title text. A segmented control (Settings' `.settings-segmented` look, smaller) `This Mac · <label> · All` with the current one pressed (`aria-pressed`); This Mac → `show(null)`, label → `show(hub.id)`, All → `show('all')`; All `disabled` with `title` = the reason when `status.available` is false. The This Mac segment keeps `class="hub-strip-back"`, its click handler and its Enter/Space behaviour, so the existing presses and key guards in `test/dom/hub-strip*.test.ts` keep working. In the hub view it covers the page as today. In All: no `inert`, no key guard; `body.all-strip` sets `--hub-strip-h: 36px`, added to each offset above. State word (`.hub-strip-state`) on the left, muted with a grey dot, only when not online: in All `checking`, `offline since 9:42` (`offline` when `since` is null), `studio needs update`; in the hub view today's `stateWord` for the states that are not online (`Reconnecting…` and the rest, unchanged) and nothing for `online` (picture `01c-strip-crop-hub-*` shows no word).
- A guest pairing keeps its shared note (spec: a guest's pairing works as today): for a guest hub only, a `.hub-strip-note` span beside the switch reads `sharedNote(showing)` without its leading `: ` (`shared with you, garden`, `shared with you, 2 projects`, `nothing shared with you right now`), muted, drawn with `textContent`, given way first in a narrow window. An owner pairing has no note, so the approved pictures are unchanged.
- Rewrite in `test/dom/hub-strip.test.ts` (these pin today's title and words; nothing else in the file changes): `:146-151` (assert no `.hub-strip-title`, the `studio` segment `aria-pressed="true"`, and an empty state word); the state table `:159-166` (`online` → `''`, the `Reconnecting…` rows unchanged); `:176-180` `sets the label as text` (the label in the hub segment, by `textContent`); `:225-248` (`'Online'` → `''`, `Reconnecting…` unchanged); `:370-386` narrow window (`.hub-strip-note` and `.hub-strip-state` give way, the switch is `flex: none`); `:436-449` (no title, the hub segment pressed); `:461-468` guest table (the `.hub-strip-note` text, the three values above). Reason copy (tooltip and Settings): `guest` → `All is for your own Macs.`; `not_in_process` → `All needs Agent Inbox's own viewer.`; `needs_update` → `studio needs update.`; `refused` → `studio removed this Mac.`. Accessibility label stays `Whose Inbox is on screen`.

- [ ] **Step 1: Write the failing tests** in `test/dom/all-strip.test.ts`, every press with pointerdown/up/click: `switches This Mac, studio and All` (calls recorded in order); `leaves the page live in All` (no `inert` anywhere; `j` moves the selection); `has no title text`; `says offline since 9:42`, `says offline with no time when studio was never online`, `says checking`, `says studio needs update` (and All disabled with that title); `offers This Mac only after studio refuses`; `a guest's hub view still says shared with you, garden` (and All disabled with `All is for your own Macs.`); CSS pins: `.hub-strip` still has no `height:`; every offset rule includes `var(--hub-strip-h`.
- [ ] **Step 2: Run** `npx vitest run test/dom/all-strip.test.ts test/dom/hub-strip.test.ts` — Expect FAIL (new file, and the rewritten pins).
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** it again plus `test/dom/hub-strip.test.ts test/dom/hub-strip-keys.test.ts test/dom/hub-strip-deck-keys.test.ts test/dom/hub-mode.test.ts test/look-shape.test.ts test/look-stray.test.ts test/look-tokens.test.ts test/dom/css-cascade.test.ts` — Expect PASS.
- [ ] **Step 5: Commit** `all view: the strip offers This Mac, studio and All`.

### Task 7.2: the View menu's third radio

**Files:**
- Modify: `electron/main.cjs` (`installApplicationMenu` `:1698`, `hubChanged` `:1085`), `electron/hub-view.cjs` (`hubMenuItems`)
- Test: `test/hub-view.test.ts` ('deskConnection, windowTitle and the menu pair' `:199`), `test/main-ipc.test.ts`

**Interfaces:**
- Produces: main passes `offerAll: true`, `mode: hubView.mode()`, `allAvailable: allChannel.status().available && hubView.canShow()`, `showAll: () => hubView.showAll(true)`. Items: `This Mac` (checked in `this`), `<label>` (checked in `hub`), `All` (checked in `all`, `enabled: allAvailable`). The window title stays `Agent Inbox` in All. The menu is rebuilt when the channel's status changes (from the connection listener).

- [ ] **Step 1: Write the failing tests**: `offers three radios` (labels, `checked`, `enabled` table for each mode and availability); `All's click is the person's choice` (`showAll(true)`); `keeps the window title in All`.
- [ ] **Step 2: Run** `npx vitest run test/hub-view.test.ts test/main-ipc.test.ts` — Expect FAIL.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** them again plus `test/help-menu.test.ts` — Expect PASS.
- [ ] **Step 5: Commit** `all view: the View menu offers All`.

### Task 7.3: Settings → Macs: Show all Inboxes

**Files:**
- Modify: `public/connect-settings.js` (`hubActions` `:332-335`, `paint` `:446-545`, handlers `:920-936`), `public/style.css`
- Test: `test/dom/settings-connect.test.ts` ('with a Mac connected' `:526`)

**Interfaces:**
- Produces: button `#connect-all` **Show all Inboxes** beside `#connect-show` (picture 08 v2: All primary, Show its Inbox outlined), calling `api.show('all')`; when `mode === 'all'` a line under the row in the setup-hint style: `On now: all Inboxes, This Mac's and studio's together.`; disabled with the reason copy of Task 7.1 in the `said` line when not available, and for a guest pairing.

- [ ] **Step 1: Write the failing tests**: `shows all Inboxes` (real press → `show('all')`), `says All is on`, `disables it for a guest with the reason`, `disables it when studio needs update`.
- [ ] **Step 2: Run** `npx vitest run test/dom/settings-connect.test.ts` — Expect FAIL.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** it again plus `test/dom/settings-from-hub.test.ts test/dom/guest-hub.test.ts test/look-shape.test.ts test/look-stray.test.ts` — Expect PASS.
- [ ] **Step 5: Commit** `all view: Settings → Macs offers Show all Inboxes`.

### Task 7.4: proof (the design's Tests and proof)

**Files:** none in the repository; rig and results under the session scratchpad (`scratchpad/all-view-proof/`), never committed.

- [ ] **Step 1: Confirm the automated half of the design's list** is in the branch and green, running each file: `test/remote-routes.test.ts` (every `/api/all/*` loopback-only), `test/all-channel-table.test.ts` and `test/all-channel.test.ts` (table vs `REMOTE_ROUTES`, guest, offline, floor), `test/all-merge.test.ts`, `test/all-routes.test.ts`, `test/all-writes.test.ts`, and the `test/dom/all-*.test.ts` files (labels, disabled hub-only actions, stale grey, the strip with real input events). Expected: all PASS.
- [ ] **Step 2: Pictures for the owner, before the build is cut** (review-first): from a worktree build, the real page on port 4431 with scratch DB, HOME and mesh dir (headless Chrome on CDP 4432), light and dark, of the states the v2 gallery could not show: the strip's `checking`, `offline since`, `studio needs update`; All disabled with each reason (strip tooltip, View menu cannot be pictured, Settings → Macs); Find with chips and `not searched on studio`; Archive all per Mac; the closed-on-both rail. The hub half comes from a second scratch viewer through `fakeChannel` wired by a rig script that imports `dist/all-routes.js`. Send the gallery to the owner through the coordinator and wait for "approved" before Step 4.
- [ ] **Step 3: Scratch rig, one Mac, real viewer code**: two built viewers from the worktree (`AGENT_INBOX_DB`, `AGENT_INBOX_MESH_DIR`, `HOME` under `mkdtemp`), the hub on port 4441 with its remote entry on 4442 (the `test/remote-fixtures.ts` setting), the laptop on 4443 with a rig holder whose `read`/`act` call the hub's real gate over loopback. Record each pid. In Chrome on CDP 4444: answer a studio question and a laptop question from All (each lands in its own DB); stop the hub by its recorded pid and watch the grey state, then the 10-minute exit and the quiet line; restart it and watch the records return without a page reload; close and reopen a project on both. Expected: each step as the design says; screenshots saved.
- [ ] **Step 4: Real app, two Macs, scratch Inboxes** (the design's "Real-app proof on two Macs"): a packaged build of the branch on both Macs, each started with a scratch HOME whose `app.getPath('userData')` is checked in the app's log to be under the scratch folder before anything is paired (if it is not, stop and report: never pair or run against the real userData or `~/.agent-inbox`), viewer ports 4451/4452. The scratch hub needs its own Tailscale Serve port: that is a change to a security setting, so the coordinator asks the owner first and this step waits for the answer. Then: choose All from the View menu, the strip and Settings; answer a studio and a laptop question; switch the hub's network off and watch the grey state and its 10-minute exit; check the Dock badge equals the title badge while studio is online, checking (sleep and wake the laptop) and offline, and never counts a card twice (needs_update is the one known gap, Global Constraints; not tested on real Macs); a studio notification click lands on `#item/ab12cd34_…` in the merged page. Expected: all as the design says.
- [ ] **Step 5: Report** to the coordinator: what ran, results, picture paths, anything that differed. Stop every rig process by its recorded pid; move scratch folders to `~/.Trash`.

---

## Rulings made in this plan (the owner can change any)

1. **`hubFetch` lets a 304 through (Task 1.0)** rather than the holder never sending `If-None-Match`. Why: the spec asks for conditional hub reads, and full bodies every round would undo the slow-link work. Cost if wrong: the hub watch's conditional reads change from "every second read fails and re-reads" to real 304s; if some caller relied on a 304 throwing, it would now get a bodyless response.
2. **`checking` ends by itself**: the cache keeps refreshing a checking Mac and the first good read clears it; the channel does not call `tick()`. Why: the connection's own recheck already runs, and refreshes cost nothing until it ends. Cost if wrong: if a recheck ever leaves `verified` false while the state stays `online`, All stays greyed with no timer (the Dock would also keep a stale count, as it does today).
3. **`checking` records are greyed and still counted; `needs_update` is the one state where the title badge is lower than the Dock badge.** Why: the Dock counts the hub while its connection is online, which includes checking, and `badgeTotal` is out of bounds. Cost if wrong: for a few seconds after a wake the title badge counts greyed asks; with a hub below 2.25.2 the two badges differ until the hub updates.
4. **A merged read never waits after a write, and plans are cached by plan, not by query** (Task 2.3). Why: spec Timing and requirement 6. Cost if wrong: an answered studio card may show its old state for one tick where the page has no optimistic state for that write; a new studio plan appears one tick late.
5. **Person ids are not prefixed** (Task 2.1). Why: `ownStream` and name lookups read them, and no write or bridge takes one. Cost if wrong: if a later feature routes by person id, it must add the prefix there.
6. **`too_large` folds into `unreadable`** (Task 1.2). Why: `readJson` cannot tell them apart. Cost if wrong: logs and status say "unreadable" for an oversized hub body.
7. **Main's file-link refusal trusts the page to name the record's Mac** (Task 6.3). Why: main receives only a path and cannot tell a hub path by itself. Cost if wrong: a page bug that drops `mac` falls back to the page-side check alone.
8. **The hub view's strip drops the word `Online`, keeps `Reconnecting…`, and a guest keeps its shared note beside the switch** (Task 7.1). Why: the approved picture shows no word when online; the spec keeps a guest's pairing as today. Cost if wrong: one muted note in a guest's strip that the pictures do not show.

## Self-review notes

- Re-checked after the two reviews (2026-12-18): every task's interfaces name the `ALL_ROUTES` key as `route`; no test uses a non-hex gate; every 304 path runs through the real `isRedirect`; no PR before 7 offers All; PR 4 touches no file PR 1 creates; the names list below matches the tasks.
- Spec coverage: the choice and memory (4.1, 4.2, 7.1-7.3); channel (1.1-1.3); status route (2.4); 14 merged reads (2.2, 2.4); id prefixing (2.1); routed writes, close/reopen (3.1, 3.2); labels (6.1); offline two steps, checking, refused, needs update (1.2, 2.3, 6.2, 7.1); version floor (1.1, 1.2); conditional hub reads (1.0, 2.3); timing, never waiting once a body is held (2.3, 2.4); notifications (4.3); title badge = Dock badge, but while studio needs an update (5.2, ruling 3); security rules 1-4 (6.1 hostile label; 2.1 and 5.1 `mac` set last and `isThis` by id; 6.3 bridges, main's file-link and approve refusals, attach command as text; 1.1 table); a guest's strip note kept (7.1); Find's label search and "not searched" (6.1, 6.2); Chats chip text (6.3); more than two Macs (merges and status take lists, 2.2 three-halves test). Not in release 1 by the spec: chats, usage sums, Open desk, opening card files, Agent cards, Settings labels.
- Names used across tasks: `ALL_ROUTES`, `RELEASE_FLOOR`, `routeFor`, `createAllChannel`, `ALL_CHANNEL_KEY` (main, `electron/all-channel.cjs`); `allLandHash` (main, `electron/hub-view.cjs`); `takeAllChannel`, `AllChannel`, `AllStatus`, `prefixId`, `splitId`, `MERGES`, `mergedTag`, `recordsOf`, `createHubCache`, `allRoutes`, `etagMatches` (viewer); `installAllView`, `ALL_READS`, `ALL_WRITES`, `macOf`, `isThis`, `shortId`, `unprefixed`, `closedKey`, `isClosedFor`, `macChips`, `ALL_WRITE_WORDS` (page). `closedKey` uses `\u001f` in both `src/all-merge.ts` and `public/mac.js`.
