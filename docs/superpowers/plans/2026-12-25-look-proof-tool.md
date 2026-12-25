# One at a time, release 0: the proof tool. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A script under `scripts/look-proof/` that starts its own viewer and headless Chrome with every byte of state in one temporary folder, seeds the store through real MCP calls, runs cases (press with real input, keys, pictures, overlap, clipped text, contrast, boxes that hold still through polls) across dark and light at 1440×900 and 1000×700, and writes a JSON report and pictures; plus a list of the tests that pin each surface's selectors.

**Architecture:** Plain Node 24 ES modules with a `.d.mts` beside each one a test imports, as `scripts/launch-locale-probe.mjs` and `scripts/acts/` do. The tool speaks the Chrome DevTools Protocol over Node's built-in `WebSocket` and `fetch`, spawns `src/viewer-server.ts` and `src/mcp-server.ts` through the tsx loader with an environment built from an allowlist, and imports nothing from `src/`. Cases are JSON; the tool expands each into views × themes × sizes and runs every combination on a fresh store and a fresh viewer port, so each combination is also a fresh browser origin with empty storage. Page-side code is written as self-contained functions that the driver sends with `Function.prototype.toString`, so the press recorder is unit-tested in jsdom.

**Tech Stack:** Node 24 (`WebSocket`, `fetch`, `node:util` `parseArgs`), `@modelcontextprotocol/sdk` 1.32.1 client (already a dependency), `better-sqlite3` (already a dependency, only for the `age` seed), tsx 4.23.0 loader, Google Chrome on macOS, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-23-one-at-a-time-design.md`, sections 3 and 7. The approved design is not in the repository yet (today it is a file outside any checkout); it must land at this path before PR 1 merges, and the coordinator decides how (see open questions).

Code read for this plan: this worktree at `ebcd4a49` (3.15.1). Line numbers are for that commit; re-find them by the quoted text if main has moved.

Outside sources, all read on 2026-12-25:
- DevTools methods and parameters: `ChromeDevTools/devtools-protocol` master, `json/browser_protocol.json` and `json/js_protocol.json` (protocol 1.3); the HTTP endpoints (`/json/version`, `/json/list`, `PUT /json/new?{url}`, `/json/close/{targetId}`, `/json/protocol`) from chromedevtools.github.io/devtools-protocol. Task 1.5 also checks each method against the running browser's own `/json/protocol`.
- Chrome flags: `--headless` and `--remote-debugging-port` from Chrome's documentation; every other flag in Task 1.1 from Puppeteer's own launcher, `packages/puppeteer-core/src/node/ChromeLauncher.ts` on `main` (lines 218-280: its default list, and `--hide-scrollbars` and `--mute-audio` for headless); `--host-resolver-rules` and its `MAP * ^NOTFOUND` and `EXCLUDE` syntax from Chromium `main`, `services/network/public/cpp/network_switches.cc` and `net/dns/mapped_host_resolver.h`. None of them was run against the installed Chrome 159 for this plan; Task 1.6's live test is the first run.

## Global Constraints

From the design, verbatim:

- Section 7: "**Every proof** runs release 0's tool in dark and light, at 1440×900 and 1000×700, in the four views: update the other Mac, then take the pictures from the viewing Mac; press with real input; measure contrast; boxes hold still through an answer and three polls. A release with a live picture also seeds a temporary store through real `status`, `flag` and `board_row` calls and proves every pill matches a span, every rail an open ask, every figure its sum, and an empty store the empty line."
- Section 7: "Release 0 saves, for each surface, the test files that pin its selectors (a grep) to `design/one-at-a-time/tests-by-surface.md`, and each release works from that list."
- Section 7: "**0. The proof tool.** *Sees:* nothing. *Builds:* a script under `scripts/` that presses with real input events, measures boxes, takes pictures and seeds a store, keeping state in a temporary folder; pictures of the other Mac's and a guest's view may be taken by hand where it cannot reach. *Size:* 1-2 PRs."
- Section 3: "**Contrast**: text 4.5 to 1, marks 3 to 1, both themes, with the decorative exceptions section 9 names; colour never alone."

Project rules:

- Public repository: fixture names only. Projects `garden`, `kitchen`, `orchard`; Macs `laptop` and `studio`; `owner@example.com`, `guest@example.com`; homes `/Users/owner/...`. No person names.
- Never touch the live install `~/Development/agent-inbox`, `~/.agent-inbox`, `~/.claude`, `~/.copilot`, `~/.config/opencode` or the app's userData. Never use port 4319 (packaged app) or 4392 (a checkout's `npm run electron`). Every port the tool opens or writes into a setting is in 4400-4499 and is checked by `checkPort`.
- The tool never launches Electron or the app. It stops only processes it started, by the pid it recorded, after `ps -o pid=,command= -p <pid>` shows the command it started; the MCP servers the SDK spawns are recorded and checked the same way. No `rm`, `pkill`, `killall`, `bash -c` or `sh -c` anywhere, in code or in steps. The tool deletes nothing: it leaves its run folder in `$TMPDIR` and prints its path, and `docs/workspace-hygiene.md` step 5 sweeps `look-proof-` folders older than two hours, which it finds only because the prefix is a literal inside the `mkdtempSync(...)` call (`scripts/workspace-sweep.sh:317-335`).
- No new dependency. Nothing under `scripts/look-proof/` imports from `src/` (tests may). Nothing is added to `public/`, `electron/` or `src/`. No line is added to `CLAUDE.md` (11,992 of 12,000 characters, `test/instructions-budget.test.ts`).
- Pictures and reports are never written inside the repository: the tool refuses an `--out` inside it.
- Workers run only the test files their task names (`npx vitest run <files>`) plus `npm run typecheck`; never the full `npm test`. Run the `unslop-code` skill on touched `.mjs`/`.ts` files before each commit. Every commit ends with the session's two attribution lines, and its subject names the issue the coordinator gives.

## Review Focus

1. **A press that the page rebuilds between press and release.** This is the defect `element.click()` hid. Chrome then sends no click, or sends it to an ancestor; the tool must report "did not land", never pass. Today's page guards against it (`public/poll.js`, `PRESS_GRACE_MS`), so a passing Home proves nothing about detection. Tests: Task 1.3 `reports a click on another element as not landed`, `reports no click as not landed`; Task 1.6 `reports a press on a button rebuilt on pointerdown as not landed` (real Chrome).
2. **Real state leaking in.** A child that inherits `HOME`, `XDG_*`, `OPENCODE_DB`, `TMUX` or `GH_TOKEN` from the person's shell, or a database path whose `..` segments or symlinks resolve under the real `~/.agent-inbox`, must be refused before any process starts, in run mode and in attach mode. Tests: Task 1.1 `childEnv copies nothing else from process.env`, `chromeEnv has exactly four keys, all inside the run folder`, `refuses a path that leaves the run folder through ..`, `refuses a database whose folder is a symlink into .agent-inbox`, `checkAttach refuses a database outside the temporary folder`; Task 1.4 `refuses to start a session when the guard reports a problem`.
3. **Pictures written into the public repository.** `--out .` or `--out docs/x` from the worktree would leave untracked PNGs that hold seeded text. Test: Task 1.5 `refuses an --out inside the repository`.
4. **"Holds still" over polls that repaint nothing.** A quiet poll skips the paint (`public/poll.js`, idle frame), so three quiet polls pass trivially. A still step must carry a change. Tests: Task 1.2 `refuses a still step with no press and no seed in during`; the standard case seeds a status change inside its hold.
5. **Translucent text and backgrounds.** The stylesheet mixes colours (`color-mix`), so a text colour with alpha over a card is common; a ratio from the raw colours, or a silent pass on an image background, would mislead. Tests: Task 1.3 `composites a half-transparent text colour over its background` (3.977 on white), `puts text over an image background in unmeasured`.

---

## How the work is sliced, and why

| PR | Slice | Tasks | Rough size (production lines) | Depends on |
|---|---|---|---|---|
| 1 | The tool, This Mac, and the first standard case proving today's Home | 1.1-1.6 | ~800 | none |
| 2 | The other Mac's view and a guest's view, and `tests-by-surface.md` | 2.1-2.2 | ~250 | 1 |
| after 2 | Proof (closing section, no code) | 3 | no code | 1, 2 |

PR 1 is useful alone: release 1 can prove This Mac with it. PR 2 adds what the four-view rule needs and the surface list; the views reuse PR 1's run loop unchanged. The All view and the strip above another Mac's page are taken by hand (Rulings 4 and 5).

## File Structure

| File | Responsibility |
|---|---|
| `scripts/look-proof/env.mjs` + `.d.mts` | The run folder, the child environment allowlists, the safety guard, port checks and choice, the pid record and check, starting and stopping the viewer and Chrome |
| `scripts/look-proof/cases.mjs` + `.d.mts` | Case validation, the view × theme × size matrix, `{ref}` placeholders, loading case files |
| `scripts/look-proof/cases/home-today.json` | The first standard case: today's Home |
| `scripts/look-proof/measure.mjs` + `.d.mts` | Pure maths (contrast, overlap, clipped text, still boxes, protocol check) and the self-contained page functions (recorder, probes) |
| `scripts/look-proof/seed.mjs` + `.d.mts` | Fake agent sessions over real MCP stdio, human answers over the page's HTTP routes, the `age` seed |
| `scripts/look-proof/cdp.mjs` + `.d.mts` | The DevTools client: connect, send, events, mouse, keys, pictures, emulation |
| `scripts/look-proof/proof.mjs` + `.d.mts` | The command: `run` and (PR 2) `surfaces`; the per-combination loop and its steps; the report |
| `scripts/look-proof/views.mjs` + `.d.mts` (PR 2) | `remote.json` for studio, the header proxy standing in for Tailscale Serve, the hub-mode page bridge |
| `scripts/look-proof/surfaces.mjs` + `.d.mts`, `surfaces.json` (PR 2) | Surface → selectors, harness helpers and test names; the matching; the Markdown |
| `scripts/look-proof/README.md` | How to run it, what it keeps where, the case format, what is taken by hand |
| `design/one-at-a-time/tests-by-surface.md` (PR 2) | Generated list |
| `test/look-proof-env.test.ts`, `-cases.test.ts`, `-measure.test.ts`, `-probes.test.ts` (jsdom), `-seed.test.ts`, `-cdp.test.ts`, `-cli.test.ts`, `-live.test.ts` (opt-in), `-views.test.ts`, `-surfaces.test.ts` | Tests |
| `package.json` | One script: `test:look-proof` |
| `docs/dev/README.md`, `docs/architecture/testing.md` | The new switch and a pointer to the tool |

---

## PR 1: The tool, This Mac, and today's Home

### Task 1.1: one run folder, closed environments, a guard

**Files:**
- Create: `scripts/look-proof/env.mjs`, `scripts/look-proof/env.d.mts`
- Test: `test/look-proof-env.test.ts`

**Interfaces:**
- Produces:
  - `PORT_RANGE = { from: 4400, to: 4499 }`, `FORBIDDEN_PORTS = [4319, 4392]` (frozen). `type Mac = 'laptop' | 'studio'`.
  - `TSX = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href`, the form of `test/hook.test.ts:29`. An absolute URL, because the MCP servers run with their cwd in a plain temp folder where a bare `tsx` would not resolve.
  - `class UnsafeRunError extends Error` (`name = 'UnsafeRunError'`).
  - `macPaths(runRoot: string, mac: Mac): { home, db, mesh, runtime, work, tmp }` → `<root>/<mac>/home`, `<root>/<mac>/db/inbox.db`, `<root>/<mac>/mesh`, `<root>/<mac>/runtime`, `<root>/<mac>/work`, and `<root>/tmp` shared.
  - `childEnv(o: { runRoot: string, mac: Mac, port: number, ownerToken: string, path?: string, db?: string }): Record<string, string>` with exactly these keys: `PATH` (default `process.env.PATH`), `TMPDIR`, `TZ: 'UTC'`, `HOME`, `AGENT_INBOX_DB` (`db` when given, attach mode only; else `macPaths().db`), `AGENT_INBOX_MESH_DIR`, `AGENT_INBOX_RUNTIME_ROOT`, `AGENT_INBOX_PORT`, `AGENT_INBOX_MACHINE` (the mac), `AGENT_INBOX_GH: '/usr/bin/false'`, `AGENT_INBOX_OWNER_TOKEN`. The token makes a spawned viewer exit when the tool dies (`src/exit-with-parent.ts`, `src/viewer-server.ts:28-31`); `/usr/bin/false` makes any `gh` call fail at once (`src/prstate.ts:424`).
  - `chromeEnv(runRoot: string, path?: string): Record<string, string>`: exactly `PATH` (default `process.env.PATH`), `HOME: <root>/chrome-home`, `TMPDIR: <root>/tmp`, `TZ: 'UTC'`. Chrome never gets `process.env`.
  - `resolvedPath(p: string): string`: `path.resolve(p)`, then `realpathSync` of the deepest ancestor that exists, with the rest appended. So `..` segments and symlinks anywhere along the existing part are resolved before any comparison.
  - `forbiddenRoots(homes: string[] = [os.userInfo().homedir, process.env.HOME]): string[]`: for each defined home, `<home>/.agent-inbox` and `resolvedPath(<home>/.agent-inbox)`, unique. A real `.agent-inbox` that is itself a symlink is therefore caught by its target too.
  - `checkPort(port: unknown, taken?: ReadonlySet<number>): string | null` (pure): a sentence when `port` is not an integer in `PORT_RANGE`, is in `FORBIDDEN_PORTS`, or is in `taken`; else `null`.
  - `checkRun(env: Record<string, string>, o: { runRoot: string, forbidden: string[] }): string[]` (one sentence per problem; `[]` is safe; reads the file system only through `resolvedPath`). Checks: `HOME`, `TMPDIR`, `AGENT_INBOX_DB`, `AGENT_INBOX_MESH_DIR`, `AGENT_INBOX_RUNTIME_ROOT` present and absolute; each `resolvedPath` inside `resolvedPath(runRoot)` and not inside any `forbidden` root; `resolvedPath(runRoot)` itself not inside one; `checkPort(AGENT_INBOX_PORT)`.
  - `checkAttach(o: { db: string, viewerPort: number, devtoolsPort: number, forbidden: string[], tmp?: string }): string[]`: `db` absolute; `resolvedPath(db)` inside `resolvedPath(tmp ?? os.tmpdir())` and not inside any `forbidden` root; `checkPort` for both ports, which must also differ.
  - `assertSafe(problems: string[]): void`: throws `UnsafeRunError` joining the problems with `; `.
  - `pickPort(isFree: (port: number) => Promise<boolean>, taken: Set<number>): Promise<number>`: the lowest port with `checkPort(port, taken) === null` that is free, added to `taken`; throws `UnsafeRunError('no free port in 4400-4499')`. `portIsFree(port)` binds `127.0.0.1:<port>` and closes. Every port the run opens or writes into a setting comes from `pickPort` with the run's one `taken` set.
  - `isOurProcess(psLine: string, pid: number, executable: string): boolean` (pure): true only when the line's first field is `pid` and the command starts with `executable`.
  - `recordPid(runRoot: string, entry: { pid: number, executable: string, what: string }): void`: rewrites `<runRoot>/pids.json` with the entry added, at the moment the process starts, so a person can stop a leftover by its recorded id after the tool itself was killed.
  - `stopRecorded(pid: number, executable: string, signal: () => void): boolean`: runs `/bin/ps -o pid=,command= -p <pid>` with `execFileSync` (exit 1 means gone: returns `false`), and calls `signal` only when `isOurProcess` is true.
  - `makeRun(): string`: `realpathSync(mkdtempSync(join(tmpdir(), 'look-proof-')))`, the literal written inside the call, then makes `tmp` and `chrome-home`.
  - `type Started = { pid: number, executable: string, tail(): string, stop(): Promise<void> }`. Each start keeps the last 8 KiB of the child's stdout and stderr through `data` listeners (so a pipe never fills) and puts `tail()` in every error it throws. `stop()` uses `stopRecorded` to send `SIGTERM` to the child object, waits for `exit` (5 s), then `SIGKILL` the same way.
  - `startViewer(o: { repo: string, runRoot: string, env: Record<string, string>, forbidden: string[] }): Promise<Started>`: `assertSafe(checkRun(env, …))` first; `spawn(process.execPath, ['--import', TSX, 'src/viewer-server.ts'], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] })`; `recordPid`. Ready only when the child has printed `agent-inbox viewer on http://127.0.0.1:<port>` (`src/viewer-server.ts:96`) and has not exited, and `GET /api/version` answers 200 (100 ms step, 30 s limit). A child that exits first fails with its tail, so a leftover viewer on the port is never taken for ours.
  - `startChrome(o: { chrome: string, port: number, runRoot: string }): Promise<Started>`: `checkPort(port)` first; `env: chromeEnv(runRoot)`; args, in this order: `--headless`, `--remote-debugging-port=<port>`, `--user-data-dir=<runRoot>/chrome`, `--no-first-run`, `--no-default-browser-check`, `--use-mock-keychain`, `--password-store=basic`, `--disable-background-networking`, `--disable-background-timer-throttling`, `--disable-backgrounding-occluded-windows`, `--disable-renderer-backgrounding`, `--disable-breakpad`, `--disable-crash-reporter`, `--disable-client-side-phishing-detection`, `--disable-component-extensions-with-background-pages`, `--disable-default-apps`, `--disable-extensions`, `--disable-sync`, `--metrics-recording-only`, `--force-color-profile=srgb`, `--mute-audio`, `--hide-scrollbars`, `--host-resolver-rules=MAP * ^NOTFOUND, EXCLUDE 127.0.0.1`, `about:blank`; `recordPid`; ready when `GET /json/version` answers and the child has not exited. Export the list as `CHROME_ARGS(port, runRoot)` so the test can pin it.

- [ ] **Step 1: Write the failing tests** in `test/look-proof-env.test.ts` (a `scratchDir('look-proof-env-')` root, `afterEach(removeScratchDirs)` and `afterEach(vi.unstubAllEnvs)`; forbidden roots from `forbiddenRoots([<root>/fakehome])`, with `<root>/fakehome/.agent-inbox` made as a real folder, so nothing reads the real home):
  - `childEnv copies nothing else from process.env`: `vi.stubEnv('LOOK_PROOF_SENTINEL', 'x')` and `vi.stubEnv('XDG_DATA_HOME', '/x')`; `Object.keys(childEnv(...)).sort()` equals the eleven names above; `HOME === <root>/laptop/home`.
  - `chromeEnv has exactly four keys, all inside the run folder`: keys `HOME, PATH, TMPDIR, TZ`; `HOME` and `TMPDIR` start with `<root>/`.
  - `CHROME_ARGS fences the network`: includes `--disable-background-networking`, `--disable-crash-reporter` and `--host-resolver-rules=MAP * ^NOTFOUND, EXCLUDE 127.0.0.1`, and `--user-data-dir=<root>/chrome`.
  - `checkRun accepts childEnv's own output` → `[]` for port 4400.
  - `refuses a path outside the run folder`: `AGENT_INBOX_DB: '/Users/owner/elsewhere/inbox.db'` → one problem naming `AGENT_INBOX_DB`.
  - `refuses a path that leaves the run folder through ..`: `AGENT_INBOX_DB: <root>/run/laptop/../../fakehome/.agent-inbox/inbox.db` → problems naming `AGENT_INBOX_DB`.
  - `refuses a database whose folder is a symlink into .agent-inbox`: `symlinkSync(<root>/fakehome/.agent-inbox, <run>/laptop/db)`; `AGENT_INBOX_DB: <run>/laptop/db/inbox.db` → a problem naming `AGENT_INBOX_DB`.
  - `refuses a run folder under .agent-inbox`: runRoot `<root>/fakehome/.agent-inbox/x`, every path under it → problems include the run folder.
  - `forbiddenRoots follows a symlinked .agent-inbox`: a home whose `.agent-inbox` is a symlink to `<root>/elsewhere` → the result contains both paths.
  - `checkPort refuses 4319, 4392, 4399, 4500, 4400.5 and a taken port`; `refuses a relative HOME`.
  - `checkAttach refuses a database under .agent-inbox`, `checkAttach refuses a database outside the temporary folder` (`tmp: <root>/t`, db `<root>/other/inbox.db`), `checkAttach refuses one port for both`, and accepts `<root>/t/r/db/inbox.db` with ports 4401 and 4402.
  - `pickPort skips taken and busy ports`: `isFree` false for 4400, taken `{4401}` → 4402 and `taken` now has 4402; all busy → throws `no free port in 4400-4499`.
  - `isOurProcess`: `' 4242 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome --headless'` true for 4242 and that path; false for pid 4243; false for `' 4242 /usr/bin/other'`.
  - `recordPid keeps every entry`: two calls → `pids.json` holds both.
- [ ] **Step 2: Run** `npx vitest run test/look-proof-env.test.ts`. Expect FAIL (module missing).
- [ ] **Step 3: Implement** `env.mjs` and `env.d.mts` to the interfaces above, with a header comment (purpose, the state it pins, why `HOME` matters: `src/viewer.ts:953` reads chats under `homedir()`).
- [ ] **Step 4: Run** `npx vitest run test/look-proof-env.test.ts` and `npm run typecheck`. Expect PASS.
- [ ] **Step 5: Commit** `look-proof: one temporary folder per run, closed environments and a guard`.

### Task 1.2: cases as data, and the standard Home case

**Files:**
- Create: `scripts/look-proof/cases.mjs`, `scripts/look-proof/cases.d.mts`, `scripts/look-proof/cases/home-today.json`
- Test: `test/look-proof-cases.test.ts`

**Interfaces:**
- Produces:
  - `THEMES = ['dark', 'light']`, `SIZES = [[1440, 900], [1000, 700]]`, `VIEWS = ['this-mac']` (PR 2 adds `'other-mac'`, `'guest'`). `type View = typeof VIEWS[number]`.
  - A case: `{ name, about, views?: View[], storage?: Record<string, string>, exceptions?, marks?, seed: SeedOp[], steps: Step[] }`. `name` matches `/^[a-z0-9-]{1,40}$/`. `exceptions`: `{ contrast?, clip?, overlap?: Array<{ selector, reason }> }`, every `reason` non-empty. `marks`: selectors checked at 3:1.
  - `SeedOp`: `{ op: 'status', session, project, doing, agent? }` (`agent` `'claude-code'` default or `'copilot'`), `{ op: 'flag', session, ref, title, options: string[] }` (2-4, the first recommended), `{ op: 'row', session, board, label, options }` (a blocked row on a new board), `{ op: 'reply', ref, text }`, `{ op: 'age', session, minutes }` (1-29).
  - `Step`: each may carry `views?: View[]` (the step runs only in those views). `{ do: 'press', selector }`, `{ do: 'key', key, meta?, ctrl?, shift? }`, `{ do: 'type', text }`, `{ do: 'blur' }`, `{ do: 'wait', polls }`, `{ do: 'picture', name }`, `{ do: 'measure', scope, checks: Array<'overlap' | 'clip' | 'contrast'> }`, `{ do: 'still', selectors, polls, during: Step[] }`, `{ do: 'see', selector, text?, exact? }` (`exact`: the trimmed `textContent` equals `text`; otherwise it includes it), `{ do: 'gone', selector }`, `{ do: 'count', selector, equals }` (the number of matching elements), `{ do: 'seed', ...SeedOp }`.
  - `validateCase(json: unknown): string[]`: `[]` when valid. Every `N` in a message is 1-based, for steps, seeds and exception entries alike. Exact messages: `name: expected 1 to 40 of a-z, 0-9 and -`; `step 2: unknown do "click"`; `step 3: a still step needs a press or a seed in during`; `seed 1: flag needs 2 to 4 options`; `seed 4: age minutes must be 1 to 29`; `exceptions.contrast 1: a reason is required`; `seed 2: session "g9" has no status before it`; `step 6: views must name views the case runs`; `step 5: count needs a whole number in equals`.
  - `expandCase(c, filter?: { views?, themes?, sizes? }): Combo[]`, `Combo = { case: c, view, theme, width, height, id }`, `id = '<name>-<view>-<theme>-<w>x<h>'`; order views, then themes, then sizes. A case without `views` runs every entry of `VIEWS`.
  - `stepsFor(c, view): Step[]`: the case's steps without those whose `views` leaves `view` out, applied inside `during` too.
  - `fill(text: string, refs: Record<string, string>): string`: replaces `{ref}`; throws `unknown ref {x}`.
  - `loadCase(file: string): Case`: reads JSON, throws `<file>: <first problem>` when `validateCase` finds any.
- `home-today.json` (exact content decisions): `storage: { "agent-inbox-default-sort": "newest" }` (so the first-seeded ask is drawn last, `public/app.js:343-348`, `public/rowview.js:31-44`). Seed: `status` g1 garden "Weeding the beds"; `flag` g1 `soil` "Which soil for the raised beds?" [Loam, Compost mix]; `flag` g1 `tomatoes` "Plant the tomatoes this week?" [Yes, Wait a week]; `flag` g1 `fence` "How tall should the fence be?" [Four feet, Six feet]; `row` g1 board "Spring plan" label "Order seeds" [Order now, Wait]; `status` k1 kitchen "Sorting the spice rack". Steps: `picture home`; `count #needsYouList .nrow` equals 3; `measure` scope `main` checks all three; `still` selectors `.tab[data-tab="dashboard"]`, `#needsYouList .nrow[data-card-id="{fence}"]`, `#needsYouList .nrow[data-card-id="{tomatoes}"]`, polls 3, during: press `#needsYouList .nrow[data-card-id="{soil}"] .nrow-title`, `picture open`, press `#needsYouList .nrow[data-card-id="{soil}"] .opt-pill.rec`, `seed status` k1 kitchen "Labelling the jars"; then `see #needsYouList .nrow.answered[data-card-id="{soil}"]` (class from `public/app.js:9713`); `picture answered`. Selectors come from `test/dom/harness.ts:418-460` and `public/app.js:13386`.

- [ ] **Step 1: Write the failing tests**: one test per exact message above, each from a minimal case that is valid except for that one fault; `refuses a still step with no press and no seed in during` (the message `step 3: …`); `home-today.json validates` (`validateCase(loadCase(...))` is `[]`); `expandCase gives four combinations in order` (ids `home-today-this-mac-dark-1440x900`, `…-dark-1000x700`, `…-light-1440x900`, `…-light-1000x700`); `a theme filter keeps two`; `stepsFor drops a step limited to another view, inside during too`; `fill replaces refs and refuses an unknown one`.
- [ ] **Step 2: Run** `npx vitest run test/look-proof-cases.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement** `cases.mjs`, `cases.d.mts`, `home-today.json`.
- [ ] **Step 4: Run** `npx vitest run test/look-proof-cases.test.ts` and `npm run typecheck`. Expect PASS.
- [ ] **Step 5: Commit** `look-proof: cases as data, and today's Home as the first case`.

### Task 1.3: the measurements and the page functions

**Files:**
- Create: `scripts/look-proof/measure.mjs`, `scripts/look-proof/measure.d.mts`
- Test: `test/look-proof-measure.test.ts`, `test/look-proof-probes.test.ts` (first line `// @vitest-environment jsdom`)

**Interfaces:**
- Produces (pure, Node side): `type RGBA = [number, number, number, number]` (0-255 channels, alpha 0-1); `type Box = { x, y, width, height }`.
  - `composite(top: RGBA, bottom: RGBA): RGBA`: straight alpha over, no rounding.
  - `contrastRatio(fg: RGBA, bg: RGBA): number`: WCAG relative luminance with the 0.04045 threshold, `(L1 + 0.05) / (L2 + 0.05)`.
  - `contrastFailures(texts: TextSample[], floor = 4.5): { failures, unmeasured }`, `TextSample = { path, text, color: RGBA, opacity: number, backgrounds: RGBA[] (nearest first), image: boolean, excepted: boolean }`. Text alpha is multiplied by `opacity`; backgrounds are composited from the farthest up to the nearest, and the text over that. A sample with `image: true`, or whose backgrounds never reach alpha 1, goes to `unmeasured` with its reason; an excepted one is neither. Each failure carries `{ path, text, ratio }` with `ratio` to two places.
  - `markFailures(marks: Array<{ path, fill: RGBA | null, backgrounds: RGBA[] }>, floor = 3)`: the same rule for a mark's fill; `fill: null` → unmeasured.
  - `overlappingPairs(controls: Array<{ path, box: Box, within: number[], excepted }>, tol = 0.5)`: pairs `i < j`, neither inside the other (`within` lists the indices of controls that contain it), whose intersection is wider and taller than `tol`.
  - `clippedText(entries: Array<{ path, scrollWidth, clientWidth, scrollHeight, clientHeight, overflowX, overflowY, excepted }>, tol = 1)`: flagged when `clientWidth > 0` and a scroll size exceeds its client size by more than `tol` on an axis whose overflow is not `auto` or `scroll`.
  - `movedBoxes(before: Record<string, Box | null>, after: Record<string, Box | null>, tol = 0.5)`: `[{ selector, before, after }]` for any field off by more than `tol`, or a box that appeared or went.
  - `missingMethods(protocol: { domains }, used: string[]): string[]`; `USED_METHODS` lists `Page.enable`, `Page.navigate`, `Page.reload`, `Page.addScriptToEvaluateOnNewDocument`, `Page.captureScreenshot`, `Runtime.enable`, `Runtime.evaluate`, `Input.dispatchMouseEvent`, `Input.dispatchKeyEvent`, `Emulation.setDeviceMetricsOverride`, `Emulation.setFocusEmulationEnabled`.
- Produces (page functions, self-contained: no imports, no outer names; the driver sends `(${fn})(window, ...args)`):
  - `installRecorder(win)`: `win.__lookProof = { polls: 0, press: null }`; wraps `win.fetch` to add 1 to `polls` when a request's path is `/api/items` or `/api/all/items` (the page's poll reads it once per round, `public/app.js:1218-1300`, and never runs two rounds at once, `:1198-1216`); a capture-phase `click` listener on `win` that, while a press is armed, records `{ landed: Boolean(target.closest('[data-look-proof-press]')), target: <tag#id.classes> }`.
  - `markPress(win, selector)` → `boolean`: sets `data-look-proof-press` on the first match and arms the recorder; `false` when nothing matches.
  - `aimPress(win)` → the marked element's centre `{ x, y, hit }` after `scrollIntoView({ block: 'nearest' })`, where `hit` is true when `elementFromPoint` at the centre is the element or inside it; `null` when the box is empty. The driver calls `markPress`, then `aimPress`.
  - `pressResult(win)` → `{ clicks, landed, target }`, `landed` true only for exactly one click that landed; clears the mark and disarms.
  - `collectTexts(win, scope, exceptions)`, `collectMarks(win, selectors)`, `collectControls(win, scope, exceptions)` (controls: `button, a[href], input, textarea, select, [role=tab], [role=button]`, visible, in the viewport, not `visibility: hidden` or opacity 0), `collectClips(win, scope, exceptions)`, `boxesOf(win, selectors)`. Colours are read through a 1×1 canvas (`fillStyle` then `getImageData`), so `rgb()`, `color(srgb …)` and other computed forms all come back as bytes. The `collect*` functions get no default-suite test (jsdom has no layout and no `elementFromPoint`); Task 1.6's live test asserts what they find.

- [ ] **Step 1: Write the failing tests** in `test/look-proof-measure.test.ts`: `contrastRatio` black on white `21`, `#767676` on white `4.542` (to 3 places), `#777777` on white `4.478`; `composites a half-transparent text colour over its background` (`[0,0,0,0.5]` text on white → `3.977`, a failure at 4.5); `walks backgrounds to the first opaque one`; `puts text over an image background in unmeasured`; `skips excepted samples`; `markFailures passes 3.1 and fails 2.9`, `fill null is unmeasured`; `overlappingPairs` finds two 20×20 boxes offset 10 px, ignores 0.4 px, ignores a parent and its child; `clippedText` flags `overflow: hidden` 120 in 100, ignores `auto`, ignores 0.8 px; `movedBoxes` ignores 0.4 px, reports 0.6 px and a box that went; `missingMethods` reports `Input.dispatchFoo` from a two-domain fixture. In `test/look-proof-probes.test.ts`, each page function is run as `new Function('w', 'a', 'b', 'return (' + fn.toString() + ')(w, a, b)')`, which proves it uses no outer names; presses are simulated with `markPress` and a dispatched `click` (`installRecorder` first): `reports a click on another element as not landed`, `reports no click as not landed`, `reports two clicks as not landed`, `reports a click on a child of the marked element as landed`, `markPress returns false for a missing selector`, `counts /api/items and /api/all/items reads only` (stub `fetch`; `/api/items?x`, `/api/all/items`, `/api/boards/plans` → `polls === 2`), `aimPress reports hit only when elementFromPoint is the element or inside it` (stub `getBoundingClientRect` to a 40×20 box and `document.elementFromPoint` to return a child, then a sibling).
- [ ] **Step 2: Run** `npx vitest run test/look-proof-measure.test.ts test/look-proof-probes.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement** `measure.mjs` and `measure.d.mts`. The probes return plain JSON; all judging is in the pure functions.
- [ ] **Step 4: Run** the two files and `npm run typecheck`. Expect PASS.
- [ ] **Step 5: Commit** `look-proof: contrast, overlap, clipped text and still boxes, and the press recorder`.

### Task 1.4: seeding through real calls

**Files:**
- Create: `scripts/look-proof/seed.mjs`, `scripts/look-proof/seed.d.mts`
- Test: `test/look-proof-seed.test.ts`

**Interfaces:**
- Consumes: `childEnv`, `macPaths`, `TSX`, `assertSafe`, `recordPid`, `stopRecorded` (Task 1.1); `SeedOp` (Task 1.2).
- Produces: `createSeeder(o: { repo: string, runRoot: string, env: Record<string, string>, guard: () => string[], viewerPort?: number }): Seeder`, `Seeder = { apply(op: SeedOp): Promise<void>, refs: Record<string, string>, pids: number[], close(): Promise<void> }`. The caller supplies `guard`: `() => checkRun(env, { runRoot, forbidden })` in run mode, `() => checkAttach({ db, … })` in attach mode. `assertSafe(guard())` runs before each MCP server starts and before `age` opens the database, so neither mode can write anywhere the guard refuses.
  - A `session` name opens, on first use, one `StdioClientTransport({ command: process.execPath, args: ['--import', TSX, '<repo>/src/mcp-server.ts', '--project', <project>], cwd: <env.HOME>/../work/<project> (made first), env, stderr: 'pipe' })` and `new Client({ name: agent === 'copilot' ? 'github/cli' : 'claude-code', version: '1.0.0' })` (as `test/mcp.integration.test.ts:72-80`; the agent names from `src/infer.ts`). Its `stderr` stream is drained into an 8 KiB tail used in error messages. After `connect`, `transport.pid` (`node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js:122-128`) goes to `recordPid` and `pids`. The SDK adds `HOME`, `LOGNAME`, `PATH`, `SHELL`, `TERM`, `USER` from the parent and then the given env over them (`stdio.js:28-70`), so `HOME` and `PATH` come from `env`. The project is fixed by `--project`, and the working folder is not a git checkout, so no repo, branch or `gh` link exists.
  - `status` → `callTool status { doing }`; `flag` → `flag { kind: 'question', title, detail: 'Seeded for a proof.', next_step: 'Choose one option.', action_owner: 'decision', impact: 'The agent waits for this answer.', options: [{ label, recommended: true }, { label }, …] }` and `refs[ref] = JSON.parse(content[0].text).id`; `row` → `board_row { title: board, label, status: 'blocked', note: 'Seeded for a proof.', next_step: 'Choose one option.', action_owner: 'decision', impact: 'The plan waits for this answer.', options }` (a missing board is created, `src/inbox-tools.ts:518-530`); a tool result with `isError` throws with its text.
  - `reply` → `POST http://127.0.0.1:<viewerPort>/api/items/<id>/reply` with `{ text }`, headers `origin: http://127.0.0.1:<viewerPort>` and `content-type: application/json` (`src/viewer.ts:1572`; the Origin rule, `src/viewer-network.ts:66-84`); a non-2xx answer throws.
  - `age` → the one place the tool writes SQL, because the server clock cannot be set: `assertSafe(guard())`, then open `env.AGENT_INBOX_DB` with `better-sqlite3`, find the session's open claim by its last `doing`, and set `activity.started_at` and `activity.last_call_at` and the open `activity_spans.started_at` to now minus `minutes`. `updated_at` is left fresh, so the session stays listed (15-minute presence window, `src/store.ts:4446`), and 29 minutes is the most, so the claim stays warm (`CLAIM_COLD_MS`, `src/store.ts:4408`).
  - `close()`: for each session, `stopRecorded(pid, process.execPath, () => {})` to confirm with `ps` that the pid is still the server it started, then `client.close()`, which ends stdin and signals only its own unreaped child (`stdio.js:143-175`). A pid that `ps` shows as someone else's is reported in the error, not signalled.

- [ ] **Step 1: Write the failing tests** (`scratchDir('look-proof-seed-')`; no viewer; `guard` is `() => checkRun(env, { runRoot, forbidden: forbiddenRoots([<root>/fakehome]) })`): `seeds a claim, two asks and a blocked row`: after `status`, two `flag`s and a `row`, `openDb(<db>)` from `src/store.ts`: `listItems` has the two titles with `project: 'garden'` and `agent: 'claude-code'`, `refs.soil` equals the first item's id, the board "Spring plan" has one `blocked` row, `pids` has one entry and `pids.json` lists it; `ages a claim by 20 minutes`: the activity row's `started_at` is 20 minutes ±5 s before now and `updated_at` is within 5 s of now; `refuses age when the database is outside the run folder` (throws `UnsafeRunError`); `refuses to start a session when the guard reports a problem` (a guard returning `['x']` → `UnsafeRunError`, and `pids` stays empty); `a refused tool call throws its text` (flag with one option); `close leaves no recorded pid running` (after `close()`, `waitUntil` from `test/wait.ts` sees `/bin/ps -p <pid>` exit 1). Use a 60 s timeout per test, as stdio servers start through tsx.
- [ ] **Step 2: Run** `npx vitest run test/look-proof-seed.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement** `seed.mjs` and `seed.d.mts`.
- [ ] **Step 4: Run** the file and `npm run typecheck`. Expect PASS.
- [ ] **Step 5: Commit** `look-proof: seed a store through real MCP calls and the page's own routes`.

### Task 1.5: the driver, the command and the report

**Files:**
- Create: `scripts/look-proof/cdp.mjs`, `scripts/look-proof/cdp.d.mts`, `scripts/look-proof/proof.mjs`, `scripts/look-proof/proof.d.mts`
- Test: `test/look-proof-cdp.test.ts`, `test/look-proof-cli.test.ts`

**Interfaces:**
- Consumes: everything above.
- `cdp.mjs` produces `openPage(devtoolsPort: number, url = 'about:blank'): Promise<Page>`: `PUT /json/new?<url>` then `new WebSocket(webSocketDebuggerUrl)`; `attachPage(target: { id, webSocketDebuggerUrl }): Promise<Page>` for attach mode; `closeStartTabs(devtoolsPort, keepId)`: `/json/close/<id>` for every other `page` target, so only one tab exists and it is in front. `Page = { id, send(method, params?), on(event, cb), evaluate(fnOrExpr, ...args), mouse(x, y), key(spec), type(text), picture(file), size(width, height), close() }`. `evaluate` uses `Runtime.evaluate { expression, returnByValue: true, awaitPromise: true }` and throws on `exceptionDetails`. `mouse` sends `Input.dispatchMouseEvent` `mouseMoved { x, y }`, then `mousePressed { x, y, button: 'left', buttons: 1, clickCount: 1 }`, 60 ms, `mouseReleased { x, y, button: 'left', buttons: 0, clickCount: 1 }`, then `mouseMoved { x: 2, y: 2 }`. `key` sends `keyDown` with `text` for a printable key without Meta or Ctrl, else `rawKeyDown`, then `keyUp`, with `key`, `code`, `windowsVirtualKeyCode` and `modifiers` (Alt 1, Ctrl 2, Meta 4, Shift 8, from the protocol's own description); named keys Enter 13 (text `\r`), Escape 27, Tab 9, Backspace 8, Space 32, ArrowLeft 37, ArrowUp 38, ArrowRight 39, ArrowDown 40; a letter's code is `Key<Upper>`, a digit's `Digit<n>`. `type` sends one `key` per character. `picture` writes `Page.captureScreenshot { format: 'png' }`. `size` sends `Emulation.setDeviceMetricsOverride { width, height, deviceScaleFactor: 1, mobile: false }`. `close` calls `/json/close/<id>`.
- `proof.mjs` produces:
  - `parseRunArgs(argv: string[]): RunOptions` (`parseArgs`, `strict: true`): `run --out <dir> [--case <file>]… [--view v]… [--theme t]… [--size WxH]… [--chrome <path>]`, or `run --attach <devtools-port> --viewer-port <n> --db <file> --out <dir> [--case …]`. Default case `scripts/look-proof/cases/home-today.json`; default Chrome `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`. Errors (exact): `--out is required`; `--out must be outside the repository` (compared after `resolvedPath`); `--size must be one of 1440x900, 1000x700`; `--attach needs --viewer-port and --db`.
  - `pickViewerPage(list: unknown, viewerPort: number): { id, webSocketDebuggerUrl } | undefined` (pure): the one `page` target whose URL origin is exactly `http://127.0.0.1:<viewerPort>`, as `viewerPage` in `scripts/launch-locale-probe.mjs:57-61`; attach mode refuses to run on anything else.
  - `pressStep(page, selector): Promise<{ ok, problems, landed, hit, target }>`: `markPress` (fail when `false`), `aimPress` (fail when `null` or `hit` false), `mouse`, 150 ms, `pressResult` (fail unless `landed`). Exported so the live test can run it on a control page.
  - `reportOf(results: ComboResult[], meta: { commit: string, runRoot: string, pids: number[] }): Report` (pure) = `{ tool: 'look-proof', commit, runRoot, ok, combos: [{ id, ok, gutter, steps: [{ index, do, ok, problems, …measured }] }], unmeasured, pids }`; `gutter` is `innerWidth - documentElement.clientWidth` after load, so the scrollbar's width is on record; a `measure` step records `texts`, `controls` and `clips` counts; `ok` is true only when every step of every combination is.
  - `main(argv)` writes `<out>/report.json` and `<out>/<combo id>-<picture name>.png`, prints one line per combination, and sets `process.exitCode = 1` when the report is not ok or anything throws (`look-proof: <message>` on stderr). Entry guard as `scripts/launch-locale-probe.mjs:163-168`.
- The loop, per run: `makeRun()`, `forbiddenRoots()`, one `taken` set; start Chrome on `pickPort` (in attach mode, `assertSafe(checkAttach(...))` first and connect instead), fetch `/json/protocol` and fail on any `missingMethods`. Per combination, with `stepsFor(case, view)`: pick a fresh viewer port (never reused in the run, so the page's origin, and its `localStorage`, are new), `childEnv` for `laptop`, `startViewer`, `createSeeder` with the run-mode guard and apply the case's seed, `openPage` (the previous combination's page is closed only after this one opens; after the first, `closeStartTabs`), `Page.enable`, `Runtime.enable`, `Emulation.setFocusEmulationEnabled { enabled: true }` (the page reads `document.hasFocus()`, `public/app.js:10141`), `size`, `Page.addScriptToEvaluateOnNewDocument { source }` where the source, only on the viewer's origin and only once per tab (a `sessionStorage` marker), clears `localStorage`, sets `agent-inbox-theme` to the theme (`public/theme-bootstrap.js:2`), `agent-inbox-motion` to `calm` (`public/motion.js:14`), then the case's `storage` (so a case can set motion back to `full`), then runs `installRecorder`; `Page.navigate` to `http://127.0.0.1:<port>/`, then wait for `polls >= 1` and two animation frames. Each step: `press` = `pressStep`; `wait` and `still` wait until `polls` grows by N + 1 (the round after N finished rounds has started), then two animation frames, with a limit of `3000 × (N + 2) + 5000` ms (`setInterval(load, 3000)`, `public/app.js:15607`); `still` records `boxesOf` before `during`, after it, and after each poll, and compares each to the first with `movedBoxes`; `measure` runs the probes and the pure checks; `see`, `gone` and `count` check presence, text and number. Every combination ends in `finally`: `seeder.close()`, viewer `stop()`. The run ends with the last page closed, Chrome `stop()` (its profile is `<runRoot>/chrome`), and prints `run folder: <runRoot>`. `SIGINT` and `SIGTERM` run the same stops. Attach mode skips the viewer start, builds `childEnv({ …, db: --db })` with `HOME` in the run folder, seeds with the attach-mode guard, reloads instead of navigating, and finds its page with `pickViewerPage`.

- [ ] **Step 1: Write the failing tests.** In `test/look-proof-cdp.test.ts`, a fake DevTools endpoint as in `test/launch-locale-probe.test.ts:75-134` (`node:http` on port 0, `/json/new`, `/json/list`, `/json/close/<id>`, and a WebSocket that records every message and answers each with `{ id, result: {} }`): `mouse sends moved, pressed and released with the left button`, asserting the exact five messages and their params; `key sends keyDown with text for a letter and rawKeyDown with Meta`, asserting `code: 'KeyK'`, `windowsVirtualKeyCode: 75` and `modifiers: 4`; `evaluate throws on exceptionDetails`; `closeStartTabs closes every other page`. In `test/look-proof-cli.test.ts`, running the command with `execFile(process.execPath, [script, ...args])`: each exact error above with exit code 1 and the `look-proof: ` prefix; `refuses an --out inside the repository` (`--out <repo>/docs/x`); `parseRunArgs reads two sizes and a theme`; `pickViewerPage takes only the viewer's own origin` (the fixtures of `test/launch-locale-probe.test.ts:54-64` with port 4401); `reportOf is not ok when one step of one combination fails` and `collects unmeasured samples with their combination id`.
- [ ] **Step 2: Run** `npx vitest run test/look-proof-cdp.test.ts test/look-proof-cli.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement** `cdp.mjs`, `cdp.d.mts`, `proof.mjs`, `proof.d.mts`.
- [ ] **Step 4: Run** `npx vitest run test/look-proof-cdp.test.ts test/look-proof-cli.test.ts` and `npm run typecheck`. Expect PASS.
- [ ] **Step 5: Smoke run** `node scripts/look-proof/proof.mjs run --out <scratchpad>/look0-smoke --theme dark --size 1440x900` from the worktree. Expect one combination in `report.json` and a `run folder:` line; a failing check on today's app is fine at this step, a thrown error is not. Every pid in `report.pids` must be gone afterwards (`/bin/ps -p <pid>` exits 1).
- [ ] **Step 6: Commit** `look-proof: the DevTools driver, the run command and its report`.

### Task 1.6: today's Home, proven end to end; the documents

**Files:**
- Create: `test/look-proof-live.test.ts`, `scripts/look-proof/README.md`
- Modify: `package.json` (scripts), `docs/dev/README.md` (the "Test and CI switches" row, line 320), `docs/architecture/testing.md` (a short paragraph at the end of "In brief")

**Interfaces:**
- Consumes: the command, `pressStep` and `openPage` (Task 1.5), `startChrome`, `pickPort` and `portIsFree` (Task 1.1, with a scratch folder as `runRoot`), `installRecorder`, `collectControls` and `overlappingPairs` (Task 1.3).
- Produces: `AGENT_INBOX_LOOK_PROOF=1` turns the live test on: `describe.skipIf(process.env.AGENT_INBOX_LOOK_PROOF !== '1' || !existsSync(CHROME))`, the `describe.skipIf` form of `test/macos-dmg.test.ts:104` with an environment switch as `test/structured-text.test.ts:8-9` reads one. `package.json`: `"test:look-proof": "AGENT_INBOX_LOOK_PROOF=1 vitest run test/look-proof-live.test.ts"`. CI does not set it, so CI runs only the fast tests.

- [ ] **Step 1: Write the live test.** Each `it` runs the command with `TMPDIR` set to a `scratchDir('look-proof-live-')`, so `afterEach(removeScratchDirs)` also removes the run folder and its Chrome profile, and with `--out` in another scratch folder. Timeouts are set on each `it` (the default `testTimeout` is 15 s): 120 s per combination.
  - `proves today's Home on This Mac` (`--view this-mac`, 480 s): exit 0; `report.ok`; four combinations with the ids from Task 1.2; in each, both presses `landed: true`, the still step with five box records and no moves, `measure` with no overlap, clip or contrast failures and at least 20 texts and 5 controls measured, `count` passed; twelve PNG files, each starting with the PNG signature; `gutter` recorded; and every pid in `report.pids` gone, waited for with `waitUntil` from `test/wait.ts`, never a fixed window.
  - `reports a press on a button rebuilt on pointerdown as not landed` (60 s): `startChrome` on a free port, `openPage` with a `data:text/html,` page whose button replaces itself on `pointerdown`, `installRecorder`, then `pressStep` → `ok: false`, `landed: false`.
  - `reports two overlapping buttons` (60 s): a `data:` page with two absolutely placed buttons 10 px apart; `collectControls` then `overlappingPairs` → one pair.
- [ ] **Step 2: Run** `AGENT_INBOX_LOOK_PROOF=1 npx vitest run test/look-proof-live.test.ts` and read `report.json`. Expect PASS. If a check fails on today's app, do not loosen it and do not add an exception: return the failing step, the selector, the ratio or box numbers and the picture path to the coordinator. Report the real text and control counts and the `gutter` either way. The answered row's class is read from `public/app.js:9713`; if the live page shows the answered ask leaving the list instead, report that too.
- [ ] **Step 3: Write `README.md`**: what the tool proves and why (the press that landed on an ancestor); the two commands; what it keeps where (one folder under `$TMPDIR` named `look-proof-…`, with `pids.json`, left for the hygiene sweep; `--out` outside the repository); that motion is forced to calm and a case's `storage` can set `agent-inbox-motion` to `full`; the case format with `home-today.json` as the example; the attach recipe for a development copy of the app, marked as not yet tried: started by hand with its own `HOME`, `AGENT_INBOX_DB` under `$TMPDIR`, `AGENT_INBOX_PORT` and `--remote-debugging-port` in 4400-4499, and the warning that the app's userData (`app.getPath('userData')`, which holds `launch-master-key` and `relay-key`, `electron/main.cjs:641`, `:1097`) may not move with `HOME`, so the person checks where it points before attaching; "If something is off" (a port in use, Chrome not at the default path, a leftover folder and how to stop a leftover pid from `pids.json` after `ps` confirms it). Add the `docs/dev/README.md` switch name and the `testing.md` paragraph (the tool, the switch, and that jsdom cannot replace its presses).
- [ ] **Step 4: Run** `npx vitest run test/look-proof-env.test.ts test/look-proof-cases.test.ts test/look-proof-measure.test.ts test/look-proof-probes.test.ts test/look-proof-seed.test.ts test/look-proof-cdp.test.ts test/look-proof-cli.test.ts test/look-proof-live.test.ts test/dev-docs.test.ts test/instructions-budget.test.ts test/no-raw-control-bytes.test.ts test/google-client.test.ts` and `npm run typecheck`. Expect PASS (the live file skipped without the switch).
- [ ] **Step 5: Commit** `look-proof: prove today's Home in both themes and sizes; document the tool`.

---

## PR 2: The other Mac's view, a guest's view, and the surface list

### Task 2.1: two more views through studio's real remote entry

**Files:**
- Create: `scripts/look-proof/views.mjs`, `scripts/look-proof/views.d.mts`
- Modify: `scripts/look-proof/cases.mjs` (`VIEWS` gains `'other-mac'`, `'guest'`), `scripts/look-proof/proof.mjs` (per-view start), `scripts/look-proof/cases/home-today.json` (`views: ["this-mac", "other-mac", "guest"]` and two view-limited `see` steps), `scripts/look-proof/README.md` (views, and what is taken by hand)
- Test: `test/look-proof-views.test.ts`; extend `test/look-proof-live.test.ts`, `test/look-proof-cases.test.ts`

**Interfaces:**
- Consumes: `checkPort`, `pickPort`, `UnsafeRunError` (Task 1.1); `Step.views` and `stepsFor` (Task 1.2).
- Produces:
  - `HUB = { host: 'studio.example.ts.net', login: 'owner@example.com', guestLogin: 'guest@example.com' }`.
  - `remoteSetting(o: { viewerPort: number, port: number, ownerSecret: string, guestSecret: string, taken: ReadonlySet<number> }): object`: throws `UnsafeRunError` when `checkPort(port)` or `checkPort(viewerPort)` finds a problem or the two are equal (both come from `pickPort`, so both are already in `taken`); returns `{ schema: 1, enabled: true, viewerPort, port, host: HUB.host, logins: [HUB.login], devices: [{ id: '3f9c0a1b2d4e5f60', label: 'laptop', secretSha256 }], guests: [{ id: 'a1b2c3d4e5f60718', label: 'guest laptop', secretSha256, login: HUB.guestLogin, projects: ['garden'], name: 'Guest' }] }`; secrets are 32 random bytes as base64url, their digest the SHA-256 of the 43 ASCII characters (`test/remote-fixtures.ts:19-27`). Written to `dirname(AGENT_INBOX_DB)/remote.json` with mode `0o600` before studio's viewer starts (`src/viewer-remote.ts:63`, `readRemoteSetting` at `:241`). The app itself only requires `port >= 1024` and `port !== viewerPort` (`src/viewer-remote.ts:200`), so the range check is the tool's.
  - `proxiedHeaders(incoming: Record<string, string | string[]>, who: { login: string, secret: string }): Record<string, string | string[]>` (pure): drops `host`, `origin`, `tailscale-user-login`, `tailscale-funnel-request`, `x-agent-inbox-device`; sets `host: HUB.host`, `tailscale-user-login: who.login`, `x-agent-inbox-device: who.secret`, and `origin: https://<HUB.host>` only when the request had an Origin (`src/viewer-remote.ts:455-471`).
  - `startHeaderProxy(o: { listenPort: number, targetPort: number, who }): Promise<{ port, close() }>`: throws `UnsafeRunError` when `checkPort(listenPort)` or `checkPort(targetPort)` finds a problem; `node:http` on `127.0.0.1` only, forwarding to `127.0.0.1:<targetPort>`. It does what Tailscale Serve does in front of the hub; the remote entry and its gate are the real ones.
  - `deskBridge(version: string): string`: source that defines `window.agentInboxDesk = { connection: async () => ({ mode: 'hub', label: 'studio', state: 'online', version }), onConnection: () => () => {}, available: async () => ({ open: false }), filesAvailable: async () => ({ files: false }) }`, the shape of `test/dom/hub-mode.test.ts`; it stands in for `electron/remote-preload.cjs` so the page draws "studio's Inbox" (`public/hub-mode.js:21-40`).
  - In `proof.mjs`, a combination whose view is `other-mac` or `guest` starts one viewer as `studio` (its own folder and a `pickPort` port), takes the remote port and the proxy port from `pickPort` with the same `taken` set, writes `remote.json`, starts the proxy with the owner's or the guest's login and secret, seeds into studio, and opens `http://127.0.0.1:<proxy port>/` with `deskBridge` in the start-up source. The page then runs as the hub serves it; a guest's page sets `html[data-guest]` from `/api/version` (`public/app.js:8251-8290`).

- [ ] **Step 1: Write the failing tests**: `remoteSetting is read by the app as on, with one device and one guest` (write it with mode 0600 to a scratch folder; `readRemoteSetting` from `src/viewer-remote.ts` → `ok`, `setting.guests[0].projects` `['garden']`); `remoteSetting refuses a port outside 4400-4499, 4319, and the viewer's own port`; `startHeaderProxy refuses 4392 and 4500`; `proxiedHeaders sets the hub's host, login and device, and rewrites Origin only when sent`; `proxiedHeaders drops a sent Tailscale-Funnel-Request`; `expandCase gives twelve combinations for home-today`. Extend the live test with one `it` per new view (`--view other-mac`, `--view guest`, 480 s each): four combinations pass in each; in `guest`, `html[data-guest]` is present, in `other-mac` `.brand-copy small` reads `studio’s Inbox` (both are `see` steps in `home-today.json` limited by `views`).
- [ ] **Step 2: Run** `npx vitest run test/look-proof-views.test.ts test/look-proof-cases.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement** `views.mjs`, `views.d.mts` and the changes to `cases.mjs`, `proof.mjs`, `home-today.json`. In `README.md`, write the by-hand steps for the two pictures the tool cannot take: the strip above another Mac's page and the All view, both from the real app on two Macs after updating the other Mac, at both sizes and in both themes; and say that the tool's other-Mac and guest pictures show the real remote entry and gate inside a stand-in shell.
- [ ] **Step 4: Run** the two files, `AGENT_INBOX_LOOK_PROOF=1 npx vitest run test/look-proof-live.test.ts` and `npm run typecheck`. Expect PASS; failures on today's app go back to the coordinator as in Task 1.6.
- [ ] **Step 5: Commit** `look-proof: the other Mac's view and a guest's view through studio's remote entry`.

### Task 2.2: the tests that pin each surface

**Files:**
- Create: `scripts/look-proof/surfaces.mjs`, `scripts/look-proof/surfaces.d.mts`, `scripts/look-proof/surfaces.json`, `design/one-at-a-time/tests-by-surface.md` (generated)
- Modify: `scripts/look-proof/proof.mjs` (`surfaces` sub-command), `scripts/look-proof/README.md`
- Test: `test/look-proof-surfaces.test.ts`

**Interfaces:**
- Produces:
  - `surfaces.json`: `[{ surface, releases, selectors: string[], helpers: string[], tests?: string[] }]`, where `tests` are test-file name prefixes matched against the file's base name. Releases follow design section 7:
    - Look (release 1): no selectors; tests `look-`, `theme.`, `colors.`, `plans-bars.`, `electron-theme.`, `remote-offline.`, `dashboard-tokens.`, `dead-exports.` (the tests release 1 names). Release 1 touches every surface, so the other entries do not list it except where it names a file.
    - Shell (2): `.tab[data-tab=`, `#tabs`, `#sessionsIndicator`, `.brand-copy`, `#pauseHint`; helpers `tabCount`, `showInbox`.
    - Home's asks (6): `#needsYouList`, `.nrow`, `.nrow-card`, `data-card-id`, `.nrow-title`, `.nrow-dismiss`; helpers `rows`, `row`, `rowTitles`, `collapseRow`.
    - An ask's answer (6): `.opt-pill`, `.opt-detail`, `.compare-toggle`, `.reply-input`, `.reply-row`, `data-press-control`, `.write-error`; helpers `answerInput`, `sendButton`.
    - Plans (7): `#boards`, `.board-row`, `.row-panel`, `#plans-view-toggle`, `#missionbox`.
    - Agents and sessions (5): `.sc-doing`, `.dash-ribbon`, `.dash-focus-close`, `.agents-result`.
    - Agent cards (8): `#cards`, `data-tab="cards"`.
    - Settings and the guide sheet (3): `#gear`, `#setup`, `settings-group-`, `.settings-nav`, `.settings-row`, `theme-preference`, `#guideSheet`, `.guide-close`.
    - Search and Find (4, 8): `#search`, `#searchResults`, `#find`, `#findQuery`, `data-tab="find"`, `.find-row`, `data-find-chip`; helpers `searchFor`, `findFor`, `findRowFor`, `openOnFind`, `openFindChats`.
    - Dialogs (4, 6b): `.launch-dialog` (4, `public/launch-ui.js`), `#lightbox`, `#relaybox` (6b).
    - Views (1, 2, 6): `#hubStrip`, `.hub-strip`, `#hubReconnecting`, `data-guest`, `.mac-chip`, `.hub-strip-all`.
    - Keys (2, 9): `#keyboardbox`, `data-go-prefix`, `keys-shown`, `.key-hints-layer`.
  - `filesPinning(surface, files: Array<{ path, text }>): { dom: Row[], other: Row[] }`, `Row = { path, matched: string[] }` (pure), sorted by path. A file counts when (a) its text contains a selector and the next character is not one of `A-Za-z0-9_-` (so `#search` does not match `#searchResults`); (b) for `test/dom/*.test.ts` that imports from `./harness`, it calls a helper as `(?<![\w.$])<name>\(` (so `row(` does not match inside `arrow(`); or (c) its base name starts with one of `tests`. Files are every `*.test.ts` under `test/`.
  - `renderSurfaces(result): string`: a header saying it is generated by `node scripts/look-proof/proof.mjs surfaces --write`, that a file counts by a selector followed by a non-name character, a harness helper call, or a named test, and that it is therefore wider than a plain `grep -rlF`; then per surface its releases, selectors, and the two lists with what matched after each file.
  - `proof.mjs surfaces` prints the Markdown; `--write` writes `design/one-at-a-time/tests-by-surface.md`.

- [ ] **Step 1: Write the failing tests**: `filesPinning finds a literal selector and a helper call` (three in-memory files: one with `.opt-pill`, one dom file importing `./harness` and calling `answerInput(`, one with neither); `a selector followed by more name characters does not count` (`#searchResults` for `#search`); `a helper inside another word does not count` (`arrow(` for `row`); `a helper call outside test/dom does not count`; `a named test counts by its base name` (`test/look-tokens.test.ts` for `look-`); `renderSurfaces lists dom files before other files`; `surfaces.json names only selectors found in public/` (the first class, id or attribute name of each selector, such as `opt-pill` for `.opt-pill` and `data-press-control` for itself, appears in `public/index.html` or some `public/*.js`, so a typo fails).
- [ ] **Step 2: Run** `npx vitest run test/look-proof-surfaces.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement**, then run `node scripts/look-proof/proof.mjs surfaces --write` and read the file: every surface lists at least one test file, Home's asks lists `test/dom/press-items.test.ts`, and Look lists `test/look-tokens.test.ts`.
- [ ] **Step 4: Run** `npx vitest run test/look-proof-surfaces.test.ts test/look-tokens.test.ts test/google-client.test.ts test/no-raw-control-bytes.test.ts` and `npm run typecheck`. Expect PASS.
- [ ] **Step 5: Commit** `look-proof: list the tests that pin each surface's selectors`.

---

## Proof

### Task 3: run it as a later release will

**Files:** none in the repository; output under the session scratchpad, never committed.

- [ ] Run `node scripts/look-proof/proof.mjs run --out <scratch>/look0-proof` from the worktree. Expect exit 0 and twelve combinations in `report.json`.
- [ ] Open the `home`, `open` and `answered` pictures for one combination of each view, in both themes, and check them against `report.json`: the open card shows the pills, the answered row shows the answer, the guest sees only garden.
- [ ] Confirm the printed run folder holds `laptop/`, `studio/`, `tmp/`, `chrome/`, `chrome-home/` and `pids.json`, that every `*.db` the run made is inside it (`find <run folder> -name '*.db'`), that every pid in `pids.json` is gone, and that no picture shows a real host name or person: the Mac names read `laptop` or `studio`.
- [ ] Hand the report, the pictures and any failure found on today's app to the coordinator.

## What each pull request needs from the others

PR 2 needs PR 1 merged: it changes `cases.mjs`, `proof.mjs`, `home-today.json` and the live test. Nothing in either PR changes app code, so no release is cut for them. Both touch `scripts/**`, which starts the release-aggregate and windows-native-folder workflows (`test/release-pipeline.test.ts`), so expect the longer CI wait.

## Rulings made in this plan (the coordinator or the owner can change any)

1. **One fresh viewer port and store per combination.** A press answers an ask, so the store must be fresh, and a new port is a new origin with empty `localStorage`; this replaces clearing the profile between combinations. The run fails cleanly past 100 ports.
2. **Motion set to calm for every combination** unless a case's `storage` sets it back. Infinite animations move boxes between measurements; the user's default is full motion, which the standard pictures do not show.
3. **The `age` seed writes SQL** (two UPDATEs on the temp database, 1 to 29 minutes), behind the same guard as every server start: the server clock cannot be set and no route backdates a record (map 1, `src/store.ts`). Release 5's timeline proof is the first user.
4. **The other Mac's view and a guest's view run through studio's real remote entry**, with a loopback proxy adding the three headers Tailscale Serve adds and a page bridge standing in for the hub view's preload. Both stand-ins are small and copy shapes the repository's tests already use. What they leave out, the 36 px strip and Electron's overlay, is photographed by hand.
5. **The All view is taken by hand.** A browser cannot reach it without a custom server entry and three fake Electron bridges (`src/all-routes.ts:113`, `public/all-view.js`), which no test runs in a real browser; that would be a fake, which the brief rules out.
6. **Contrast is text at 4.5 and declared marks at 3**, against the nearest opaque ancestor background; text drawn over a box that is not its ancestor can read wrong, and the pictures are the check for those. WCAG's luminance uses the 0.04045 threshold.
7. **No freshness test for `tests-by-surface.md`**: it would fail unrelated pull requests that add a test; each release regenerates it first.
8. **The tool imports nothing from `src/`** and runs as `node scripts/look-proof/proof.mjs`, not through npm, so npm does not touch the person's `~/.npm`.
9. **`--hide-scrollbars` stays**, as Puppeteer's headless default; it matches the Mac's default overlay scrollbars, and each combination records `gutter` so the difference from a Mac set to always show scrollbars is visible.
10. **`count` and exact `see` are in the first step list** because section 7's live-picture checks ("every figure its sum", "an empty store the empty line") need them, and each is a few lines.

## Self-review notes

- Coverage: section 7's rule maps to Tasks 1.2-1.6 (themes, sizes, real input, contrast, still boxes through an answer and three polls) and 2.1 (views, with All and the strip by hand); seeding through `status`, `flag` and `board_row` is Task 1.4; the "every pill matches a span" checks belong to release 5's own cases, which this tool runs with `count`, `see` and `exact`. The surface list is Task 2.2.
- Every name used in a later task is defined in an Interfaces block: `Mac`, `TSX`, `childEnv`, `chromeEnv`, `CHROME_ARGS`, `resolvedPath`, `forbiddenRoots`, `checkPort`, `checkRun`, `checkAttach`, `pickPort`, `recordPid`, `stopRecorded`, `startViewer`, `startChrome`, `View`, `validateCase`, `expandCase`, `stepsFor`, `fill`, `loadCase`, the measure functions, `installRecorder`, `markPress`, `aimPress`, `pressResult`, `createSeeder`, `openPage`, `attachPage`, `closeStartTabs`, `parseRunArgs`, `pickViewerPage`, `pressStep`, `reportOf`, `remoteSetting`, `proxiedHeaders`, `startHeaderProxy`, `deskBridge`, `filesPinning`, `renderSurfaces`.
- Each Review Focus line has its test in the owning task.
