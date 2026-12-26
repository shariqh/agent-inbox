# Look release 1, proof tool: seeds, the live test over cases, and the cases. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The proof tool can seed every plan state, done notes and notes, OpenCode sessions, archived plans, closed projects and the mesh; its live test runs a list of cases with `TODAY` keyed by combination across all of them; `home-today` measures the whole page; and nine new cases picture and measure every release 1 surface the tool can reach, each with what it finds on today's look recorded in `TODAY` and the README.

**Architecture:** Seeds go through the doors an agent and the owner use: the MCP tools (`board_row`, `board_archive`, `flag`, `status`), the viewer's route `/api/projects/close` (as the `reply` seed already does), and one file the viewer reads (`mesh.json` in the combination's own mesh folder). Cases stay JSON, checked by `validateCase`; a step may now be limited by size as by view. The live test's pure helpers move to a module with fast tests, and the test runs one `it` per case and view, comparing each combination's findings with `TODAY`. No check is loosened and no case has an exception.

**Tech Stack:** Node 24 ES modules with a `.d.mts` beside each, the MCP SDK client (already a dependency), Vitest, Google Chrome on macOS for the opt-in live test.

**Spec:** `docs/superpowers/specs/2026-12-23-one-at-a-time-design.md` (sections 3, 5 and 7). The plan carries out steps 2 (`look/1-proof-seeds`) and 3 (`look/1-proof-cases`) of the release 1 build decisions as one pull request on branch `look/1-proof-cases`, and their proof rulings P2, P7, P9, P10, P13, P14, P16, P17, P18 and P20, with section 4.1's rows for steps 2 and 3 and section 4.4's hand list.

Code read for this plan: the default branch plus the proof tool clean-up, the state `look/1` is cut from. Line numbers are from that tree, before the measures pull request (step 1) merges; step 1 edits `cases.mjs`, `proof.mjs`, the README and the live test, so re-find every place by the quoted name.

## Global Constraints

From the design, verbatim:

- Section 7: "**Every proof** runs release 0's tool in dark and light, at 1440×900 and 1000×700, in the four views: update the other Mac, then take the pictures from the viewing Mac; press with real input; measure contrast; boxes hold still through an answer and three polls."
- Section 7, release 1: "*Sees:* today's layout and behaviour in section 5's look on every screen, dialog, sheet and Electron-owned surface (Plan flow, today's plan dialog; the agent and set-up pages; the archived-projects popover; the guest's view; `electron/remote-offline.html`; the Mac strip)".

From the release 1 build decisions (binding; the builder does not have that file):

- Case names, exactly: `home-today`, `look-plans`, `look-find`, `look-agents`, `look-sheets`, `look-dialogs`, `look-calm`, `look-empty`, `look-offline`, `look-cards`.
- `TODAY` key: `<case>-<view>-<theme>-<width>x<height>`, the combination id. Views `this-mac`, `other-mac`, `guest`; themes `dark`, `light`; sizes `1440x900`, `1000x700`. A page case (`look-offline`) runs `other-mac` only.
- Finding strings (the live test's): `<state>: contrast <ratio> at <path>`, `<state>: clip <path>`, `<state>: overlap <a> and <b>`, `<state>: mark <ratio> at <path>`, `<state>: colour <family or rgb(r, g, b)> at <path>`, `<state>: cvd <a> and <b> <distance> <normal|protan|deutan>`, `moved <selector as the case writes it>`. `<state>` is the name of the last `picture` step before the measure step.
- Seed fields: `row.status` one of `done`, `partial`, `missing`, `tracked`, `na`, `blocked`; `row.waits_on`; `flag.kind` one of `question`, `done`, `note`; `status.agent: "opencode"`; ops `archive` and `close`. `close` is a POST to the viewer's `/api/projects/close` with the same `Origin` header the reply seed sends (`http://127.0.0.1:<viewer port>`), body `{"project": "<name>"}`.
- New cases use the checks `overlap`, `clip` and `contrast` only. No `marks` list (no new mark exists yet), no `colours`, no `cvd`, no `allow`, no `pairs`, no `exceptions` (P14; `look/1-green` adds `allow`, `look/1-discs` turns the checks on).
- This pull request records `TODAY` for every case; from `look/1-strip` on, no pull request may add a line (P13). Every `TODAY` list must be empty before `look/1` reaches the default branch.
- Reports, `pids.json` and pictures are never committed (P18).

Project rules:

- Public repository: fixture names only (projects garden, kitchen, orchard, cellar, attic, porch, workshop; Macs laptop and studio; owner@example.com, guest@example.com; homes under `/Users/owner/`). No person names.
- Nothing under `scripts/look-proof/` imports from `src/`. Nothing is added to `public/`, `electron/` or `src/`. No new dependency.
- Every port comes from `pickPort` in 4400-4499. No `rm`, `pkill`, `killall`, `bash -c` or `sh -c` in code, steps or tests; a test's stand-in server is closed through its own handle.
- Workers run only the files their task names (`npx vitest run <files>`), `npm run typecheck`, and the live test limited to their cases: `AGENT_INBOX_LOOK_PROOF=1 npx vitest run test/look-proof-live.test.ts -t "<case>"`, output to a file under `$TMPDIR`, reading only the failing tail. Only Task 10 runs `npm run test:look-proof` whole. Never the full `npm test`. Workers do not run the `unslop-code` skill; the coordinator runs it once over the branch before the pull request. Every commit ends with the session's two attribution lines, and its subject starts with `look-proof:` and carries no issue number (the pull request names issue 818).

## Review Focus

1. **A second row on one plan.** `board_row` refuses a write to an existing board without `board_version` ("existing board ... requires board_version", `src/inbox-tools.ts:525-527`), so a seeder that sends rows as today stops at the second row. Test: Task 1 `seeds a row of every status on one plan, with waits_on, and archives another plan`.
2. **A seed that quietly reopens a closed project.** The store reopens a project as soon as an item or board is created in it after its close (`closedProjects`, `src/store.ts:7638-7648`), so the archived-projects surfaces would silently vanish. Test: Task 2 `refuses a flag or row in a project after its close`.
3. **The mesh switch seen too late, or written outside the run.** The viewer caches its read of `mesh.json` for 5 s and its readiness probe already read it (`src/mesh-agents.ts:287-289`, `scripts/look-proof/env.mjs:513`), so a page opened at once can show the mesh off. Tests: Task 2 `turns the mesh on in the run folder and waits for the viewer to read it`, `mesh fails when the viewer never reads it`, `mesh refuses when the guard reports a problem`.
4. **A combination with no `TODAY` key, whose findings are never compared.** Test: Task 5 `TODAY names every combination of every case, and nothing else`.
5. **A size-limited step that lets `gone` pass on a selector never seen at that size.** Tests: Task 3 `a see limited by sizes does not count for a later gone` and `a hover limited by sizes does not count for a later gone`.

---

## File Structure

| File | What changes |
|---|---|
| `scripts/look-proof/seed.mjs` | `row` with status, `waits_on`, `action_owner` and board versions; `flag` kinds; `opencode`; ops `archive`, `close`, `mesh` |
| `scripts/look-proof/cases.mjs` + `.d.mts` | `AGENTS`, `seedProblems` for every new field and op; step key `sizes`; `stepsFor(c, view, size?)` |
| `scripts/look-proof/proof.mjs` | passes the size to `stepsFor` |
| `scripts/look-proof/cases/*.json` | `home-today` widened; nine new cases |
| `scripts/look-proof/README.md` | seeds, sizes, the per-case findings section, the hand list, commands |
| `scripts/look-proof/surfaces.json`, `design/one-at-a-time/tests-by-surface.md` | new selectors; the list written again |
| `test/look-proof-findings.ts` (new) + `test/look-proof-findings.test.ts` (new) | the live test's pure helpers and their fast tests |
| `test/look-proof-live.test.ts` | a case list, `TODAY` across cases, one `it` per case and view |
| `test/look-proof-seed.test.ts`, `test/look-proof-cases.test.ts` | the tests each task names |

---

### Task 1: plan rows of every status, and archived plans

Carries out step 2 (T2.1, rows) of the release 1 build decisions, ruling P7.

**Files:**
- Modify: `scripts/look-proof/seed.mjs:38-43` (seeder state), `:141-188` (`apply`: the `row` case at `:167-180`, a new `archive` case)
- Modify: `scripts/look-proof/cases.mjs:26-67` (`seedProblems`), `:198` (the `state` object); `scripts/look-proof/cases.d.mts:9-15` (`SeedOp`)
- Modify: `scripts/look-proof/README.md` (the `seed` bullet under "Cases", today `:223-226`)
- Test: `test/look-proof-seed.test.ts`, `test/look-proof-cases.test.ts`

**Interfaces:**
- Produces:
  - `type RowStatus = 'done' | 'partial' | 'missing' | 'tracked' | 'na' | 'blocked'`.
  - `SeedOp` row: `{ op: 'row'; session: string; board: string; label: string; status?: RowStatus; waits_on?: string[]; action_owner?: 'decision' | 'approval'; options?: string[] }`. `status` defaults to `blocked`, so `home-today` is unchanged.
  - `SeedOp` archive: `{ op: 'archive'; session: string; board: string }`.
  - What the seeder sends to `board_row`: always `title`, `label`, `status`, `note: 'Seeded for a proof.'`, and `board_version` when this seeder has already written that board; `waits_on` when given. A `blocked` row adds `next_step: 'Choose one option.'`, `action_owner` (default `decision`), `impact: 'The plan waits for this answer.'` and the options (first recommended). It keeps the `board_version` of every answer (the JSON text of the result carries `board_version`) in a map keyed by `<project>\u0000<board>`.
  - `archive` calls `board_archive { title, board_version }` with the kept version; a result whose `ok` is not `true` throws `archive of <board> was refused`.
  - `validateCase` messages, exact (each prefixed `seed N: ` as today): `row status must be one of done, partial, missing, tracked, na, blocked`; `row options are only for a blocked row`; `row action_owner is only for a blocked row`; `row action_owner must be decision or approval`; `row waits_on must be a list of labels`; `row waits_on "<label>" names no earlier row of <board>`; `row "<label>" is already on <board>`; `row on <board> comes after its archive`; `archive needs board`; `archive needs an earlier row on <board> in the same project`; `<board> is already archived`. A blocked row keeps today's `row needs 2 to 4 options`. Boards are tracked per project: `state.sessions` becomes a `Map` from session to project, and `state.boards` maps `<project>\u0000<board>` to `{ labels: Set<string>, archived: boolean }`.

- [ ] **Step 1: Write the failing tests.**
  - `test/look-proof-seed.test.ts`, `seeds a row of every status on one plan, with waits_on, and archives another plan` (`SLOW`): status `a` in garden; rows on `Spring plan`: `Clear the beds` done; `Turn the soil` partial, `waits_on: ['Clear the beds']`; `Order seeds` blocked, options `['Order now', 'Wait']`; `Mend the fence` missing; `Plant the beans` tracked, `waits_on: ['Turn the soil', 'Order seeds']`; `Paint the shed` na; `Approve the budget` blocked, `action_owner: 'approval'`, options `['Approve', 'Decline']`; then `Rake the leaves` done on `Autumn plan` and `{ op: 'archive', session: 'a', board: 'Autumn plan' }`. Assert with `getBoardByTitle` from `src/store.js`: `Spring plan`'s rows as `[label, status]` equal the seven in order; `Turn the soil`'s `waits_on` equals `['Clear the beds']`; `Approve the budget`'s `action_owner` is `'approval'` and `Order seeds`'s is `'decision'`; `Clear the beds`'s `options` is null or empty; `Autumn plan`'s `status` is `'archived'`; still one MCP server (`seeder.pids` length 1).
  - Same file, `archive throws when the store refuses it`: archive a board this seeder never wrote is refused by validation, so here seed one row, then archive twice; the second rejects with `archive of Spring plan was refused`.
  - `test/look-proof-cases.test.ts`, one test per message above, built on `base()`, for example `refuses a row status the store does not know` (`status: 'waiting'` → `['seed 3: row status must be one of done, partial, missing, tracked, na, blocked']`), `refuses options on a row that is not blocked`, `refuses waits_on naming a row not seeded before it`, `refuses a second row with the same label on one board`, `refuses a row on a board after its archive`, `refuses an archive of a board with no row`; and `accepts every status, waits_on, an approval row and an archive` → `[]`.
- [ ] **Step 2: Run** `npx vitest run test/look-proof-cases.test.ts test/look-proof-seed.test.ts`. Expect FAIL (unknown op `archive`; the second row refused by the store with `requires board_version`).
- [ ] **Step 3: Implement** the row and archive branches of `apply` and `seedProblems`, the board-version map, and the `SeedOp` types. README: the `seed` bullet names `row` with `status`, `waits_on` and `action_owner`, and `archive`.
- [ ] **Step 4: Run** the two files and `npm run typecheck`. Expect PASS, every existing cases test among them (step 1 adds some to that file, so no count is given).
- [ ] **Step 5: Commit** `look-proof: seed plan rows of every status, waits_on and archived plans`.

### Task 2: notes, OpenCode sessions, a closed project and the mesh switch

Carries out step 2 (T2.1, the rest) of the release 1 build decisions, rulings P7 and P10.

**Files:**
- Modify: `scripts/look-proof/seed.mjs:26-27` (`CLIENT_NAMES`), `:153-166` (`flag`), `:103-116` (beside `reply`), `apply`; `scripts/look-proof/seed.d.mts` (no shape change; the header comment names the ops)
- Modify: `scripts/look-proof/cases.mjs:17` (`AGENTS`), `:26-67` (`seedProblems`); `scripts/look-proof/cases.d.mts:9-15`
- Modify: `scripts/look-proof/README.md` ("What it keeps where", the run-folder bullet, today `:173-183`: the mesh folder is made by a `mesh` seed; the `seed` bullet under "Cases")
- Test: `test/look-proof-seed.test.ts`, `test/look-proof-cases.test.ts`

**Interfaces:**
- Consumes: Task 1's `state.sessions` map and per-project tracking.
- Produces:
  - `CLIENT_NAMES` gains `opencode: 'opencode'` (`inferAgent` reads a client name `opencode` as the agent `opencode`: `OPENCODE_AGENT` and `OPENCODE_NAME` at `src/infer.ts:53-55`, the reading at `:64-73`); `AGENTS` is `['claude-code', 'copilot', 'opencode']`; the message becomes `status agent must be claude-code or copilot or opencode`.
  - `SeedOp` flag: `{ op: 'flag'; session: string; kind?: 'question' | 'done' | 'note'; ref?: string; title: string; options?: string[]; next_step?: string }`. A question (the default) keeps today's rules (`ref` and 2 to 4 options required) and call. A `done` or `note` flag sends `kind`, `title`, `detail: 'Seeded for a proof.'` and `next_step`: the op's own when it gives one, else exactly `'No action'`. The flag tool requires `next_step` (`src/inbox-tools.ts:98`, `z.string().min(1)`), and the store makes a done flag a handoff only when its next step is not a "No action" phrase (`NO_ACTION_STEP`, `isHandoffInput`, `src/store.ts:1416-1422`). It sends no options, `action_owner` or `impact`. Its `ref` is optional and recorded when given. Messages: `flag kind must be question, done or note`; `flag options are only for a question`.
  - `SeedOp` close: `{ op: 'close'; project: string }`. Seeder: `checkPort(viewerPort)` else `UnsafeRunError('close needs the viewer: <problem>')`; POST `http://127.0.0.1:<viewerPort>/api/projects/close`, headers `origin` (that origin) and `content-type: application/json`, body `{"project": "<project>"}`, 10 s timeout. Not ok: `close of <project> answered <status>: <text>`; a body whose `ok` is not `true`: `close of <project> was refused: <reason>`. Messages: `close needs project`; `close needs a session in <project> before it`; and, for any later `flag` or `row` in that project (seed list or `seed` step), `<op> in <project> comes after its close, which would reopen it`.
  - `SeedOp` mesh: `{ op: 'mesh' }`. Seeder: `assertSafe(guard())`; `checkPort(viewerPort)` else `UnsafeRunError('mesh needs the viewer: <problem>')`; makes `env.AGENT_INBOX_MESH_DIR` (mode 0700, recursive) and writes `mesh.json` there with flag `wx`, mode 0600, text exactly `{"schema":1,"agents":{"unslop":{}}}` and a newline; then reads `GET http://127.0.0.1:<viewerPort>/api/version` every 200 ms until its JSON has `mesh.agents === 1`, for at most `MESH_READY_MS = 10_000`, else throws `the viewer did not read mesh.json within 10 s`. Message: `mesh is seeded once`. The agent has no endpoint, so the viewer marks it invalid and contacts nothing (`src/mesh-agents.ts:326, 372-373`).

- [ ] **Step 1: Write the failing tests.**
  - `test/look-proof-seed.test.ts` (real MCP server, `SLOW`): `seeds a done note, a note and a handoff`: flags `{ kind: 'done', title: 'Beds dug' }`, `{ kind: 'note', title: 'Frost tonight' }`, `{ kind: 'done', title: 'Gate hung', next_step: 'Check the new gate.' }`; `listItems` gives kinds `done`, `note`, `done`; the first two with `next_step: 'No action'`, no options and `handoff` null; the third with `next_step: 'Check the new gate.'` and `handoff` 1 (the store keeps it as `1` or null, `src/store.ts:1468`). `starts an OpenCode session that the store names opencode`: status with `agent: 'opencode'` and a question flag; the item's `agent` is `'opencode'`.
  - Same file, against a stand-in viewer: a `node:http` server on `127.0.0.1` at `await pickPort(portIsFree, new Set())`, closed in `afterEach` through its handle; the seeder made with `viewerPort` set (the helper `seederFor`, `test/look-proof-seed.test.ts:47-51`, gains an optional third argument `viewerPort?: number`, passed to `createSeeder`):
    - `closes a project through the viewer's route with the viewer's own origin`: the request seen is `POST /api/projects/close`, `origin` header `http://127.0.0.1:<port>`, body `{ project: 'cellar' }`.
    - `close throws the viewer's refusal`: the stand-in answers `{ ok: false, reason: 'reserved_project' }` → rejects with `close of cellar was refused: reserved_project`.
    - `turns the mesh on in the run folder and waits for the viewer to read it`: the stand-in answers `/api/version` with `{ current: 'x', mesh: { agents: 1 } }` only once `mesh.json` exists, else `{ current: 'x' }`. After `apply({ op: 'mesh' })`: the file is `join(macPaths(runRoot, COMBO, 'laptop').mesh, 'mesh.json')`, its text is `'{"schema":1,"agents":{"unslop":{}}}\n'`, its mode `& 0o777` is `0o600`.
    - `mesh fails when the viewer never reads it` (20 s): the stand-in always answers `{ current: 'x' }` → rejects with `the viewer did not read mesh.json within 10 s`.
    - `mesh refuses when the guard reports a problem`: a guard returning `['outside']` → `UnsafeRunError`, and no `mesh.json` exists.
  - `test/look-proof-cases.test.ts`: `accepts an opencode session, done and note flags, a close and a mesh`; one test per message above, and `refuses a flag or row in a project after its close` (a `close` of garden after its status, then a row in garden → `seed N: row in garden comes after its close, which would reopen it`; the same for a `seed` step's flag).
- [ ] **Step 2: Run** `npx vitest run test/look-proof-cases.test.ts test/look-proof-seed.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement** the flag kinds, `opencode`, `close` and `mesh` in `seed.mjs`, their checks in `seedProblems`, and the `SeedOp` types. README: the `seed` bullet; "What it keeps where" says the Mac's `mesh/` folder is made only by a `mesh` seed, which writes `mesh.json` there.
- [ ] **Step 4: Run** the two files and `npm run typecheck`. Expect PASS.
- [ ] **Step 5: Commit** `look-proof: seed notes, OpenCode sessions, a closed project and the mesh switch`.

### Task 3: steps limited by size

Carries out step 2 (T2.2's case format) of the release 1 build decisions, ruling P10 (the archived-projects popover exists only at 1000x700, the fold only at 1440x900).

**Files:**
- Modify: `scripts/look-proof/cases.mjs:74-83` (`stepProblems`, beside `views`), `:158` (`state.checked`), `:222-229` (`stepsFor`); `scripts/look-proof/cases.d.mts:19` (`Limited`), `:54` (`stepsFor`)
- Modify: `scripts/look-proof/proof.mjs:729` (the one `runSteps(stepsFor(combo.case, combo.view), ctx)` call; step 1's page-case branch rejoins it, so there is one call site for both kinds), `:497-499` (`STEPS.seed` strips `sizes` as well as `views` before it hands the op to the seeder)
- Modify: `scripts/look-proof/README.md` (the `steps` bullet under "Cases")
- Test: `test/look-proof-cases.test.ts`, `test/look-proof-cli.test.ts`

**Interfaces:**
- Produces:
  - `type SizeName = '1440x900' | '1000x700'`; `Limited = { views?: View[]; sizes?: SizeName[] }`.
  - `stepsFor(c: Case, view: View, size?: SizeName): Step[]`: drops a step whose `views` leaves out `view` or whose `sizes` leaves out `size`, inside `during` too; with no `size`, size-limited steps are kept (today's callers).
  - `proof.mjs` calls `stepsFor(combo.case, combo.view, `${combo.width}x${combo.height}`)`.
  - Message: `step N: sizes must name 1440x900 or 1000x700` (also for an empty list).
  - A `see`, `press` or `hover` with `sizes` is not recorded in `state.checked` (step 1 makes `hover` count as a check, measures plan Task 1), so it never satisfies a later `gone`.
  - `STEPS.seed` drops `do`, `views` and `sizes` from the step before `ctx.seeder.apply(op)`, so a size-limited seed step hands the seeder a clean op.

- [ ] **Step 1: Write the failing tests** in `test/look-proof-cases.test.ts`: `accepts a step limited to a size, inside during too`; `refuses sizes that name no size the tool runs` (`sizes: ['800x600']` and `sizes: []`); `a see limited by sizes does not count for a later gone` (see `.x` with `sizes: ['1000x700']`, then gone `.x` → the existing `gone needs an earlier see or press of .x in view this-mac, other-mac, guest` message, re-read by its quoted start in case step 1 reworded it for `hover`); `a hover limited by sizes does not count for a later gone` (the same with `hover`); in `test/look-proof-cli.test.ts`, `STEPS.seed hands the seeder the op without do, views or sizes` (a ctx whose `seeder.apply` records its argument; `STEPS.seed({ do: 'seed', op: 'status', session: 'k1', project: 'kitchen', doing: 'Labelling the jars', views: ['this-mac'], sizes: ['1440x900'] }, ctx)` records exactly `{ op: 'status', session: 'k1', project: 'kitchen', doing: 'Labelling the jars' }`); in `describe('stepsFor')`, `drops a step limited to another size, inside during too` and `keeps every size's steps when no size is given`.
- [ ] **Step 2: Run** `npx vitest run test/look-proof-cases.test.ts test/look-proof-cli.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement** the key, the filter, the types, the `proof.mjs` call and the `STEPS.seed` strip. README: a step with `sizes` runs only at those sizes, and does not count as a check for `gone`.
- [ ] **Step 4: Run** `npx vitest run test/look-proof-cases.test.ts test/look-proof-cli.test.ts` and `npm run typecheck`. Expect PASS.
- [ ] **Step 5: Commit** `look-proof: steps limited by size`.

### Task 4: the live test's findings, as pure helpers with fast tests

Carries out step 2 (T2.2, the part that needs no Chrome) of the release 1 build decisions, ruling P9.

**Files:**
- Create: `test/look-proof-findings.ts` (imported, never collected, as `test/look-proof-keep.ts` is), `test/look-proof-findings.test.ts`
- Modify: `test/look-proof-live.test.ts:106-147` (`Failures`, `findingsOf`, `otherProblems` move out; the file imports them)
- Test: `test/look-proof-findings.test.ts`, `test/look-proof-live.test.ts` (its fast blocks)

**Interfaces:**
- Consumes: the measure result of step 1: `failures: { contrast?, marks?, colours?: ColourFailure[], cvd?: CvdFailure[], overlap?, clip? }` with `ColourFailure = { path, colour, properties }` and `CvdFailure = { a, b, vision, distance, target }`; a measure step's `problems` hold its own problems first, then one per failure; `StepResult` from `scripts/look-proof/proof.mjs`; `Case`, `Step` and `stepsFor` from `cases.mjs` (Task 3).
- Produces (all exported from `test/look-proof-findings.ts`):
  - `statesOf(steps: Step[]): string[]`: for each top-level `measure` step in order, the `name` of the last `picture` step before it, `''` when none.
  - `heldOf(steps: Step[]): string[]`: the first `still` step's `selectors` as written, `[]` when none.
  - `findingsOf(results: StepResult[], states: string[], held: string[]): string[]`: throws `the run has <n> measure steps, the case <m>` when the counts differ; else the finding strings of the Global Constraints, unique, sorted. A `still` step's `moved` entries map back to `held` by their index in its `selectors`.
  - `otherProblems(results: StepResult[], at?: string): string[]`: as today, with `colours` and `cvd` failures also subtracted from a measure step's problems.
  - `macFolderOf(c: Case): string[]`: sorted `['db', ...('mesh' when a seed op is mesh), ...('work' when a seed op is status)]`.
  - `readmeCounts(readme: string): Record<string, number>`: in the section `## What each case fails on look/1`, each `### <case>` heading with the number on its line `` Lines in `TODAY`: <n>. ``.

- [ ] **Step 1: Write the failing tests** in `test/look-proof-findings.test.ts`, on literal step results:
  - `statesOf names each measure by the picture before it`: steps `picture home`, `measure`, `press`, `picture more`, `measure`, `measure` → `['home', 'more', 'more']`; with no picture first → `['']`.
  - `findingsOf writes every kind of failure in TODAY's terms`: one measure step at state `home` with `contrast [{ path: 'p', ratio: 4.26 }]`, `clip [{ path: 'c' }]`, `overlap [{ a: 'a', b: 'b' }]`, `marks [{ path: 'm', ratio: 2.5 }]`, `colours [{ path: 'r', colour: 'pink', properties: ['background-color'] }]`, `cvd [{ a: '.p1', b: '.pink', vision: 'deutan', distance: 2.1, target: 6 }]`, and a still step whose `moved` names its second selector → exactly `['home: clip c', 'home: colour pink at r', 'home: contrast 4.26 at p', 'home: cvd .p1 and .pink 2.1 deutan', 'home: mark 2.5 at m', 'home: overlap a and b', 'moved #b']` (with `held` `['#a', '#b']`).
  - `findingsOf refuses a run whose measure steps differ from the case`.
  - `otherProblems keeps a measure step's own problems and drops one per failure`: problems `['no colour under body could be read (0 found, 0 unmeasured)', 'contrast ...', 'colour ...', 'cvd ...']` with one failure each of contrast, colours, cvd → `['step 1 measure: no colour under body could be read']`.
  - `macFolderOf`: no seeds → `['db']`; a status → `['db', 'work']`; a status and a mesh → `['db', 'mesh', 'work']`.
  - `readmeCounts reads each case's line`: a two-case text → `{ 'home-today': 108, 'look-calm': 0 }`; a heading without its line is left out.
- [ ] **Step 2: Run** `npx vitest run test/look-proof-findings.test.ts`. Expect FAIL (module missing).
- [ ] **Step 3: Implement** the module, and make `test/look-proof-live.test.ts` import `findingsOf` and `otherProblems` from it, passing today's `STATES` and `HELD`, with no other change.
- [ ] **Step 4: Run** `npx vitest run test/look-proof-findings.test.ts test/look-proof-live.test.ts` (Chrome tests skipped) and `npm run typecheck`. Expect PASS.
- [ ] **Step 5: Commit** `look-proof: the live test's findings as pure helpers with fast tests`.

### Task 5: the live test over a list of cases, and home-today over the whole page

Carries out step 2 (T2.2, T2.3 and T2.4's findings section) of the release 1 build decisions, rulings P2, P9 and section 4.1's "Design 9 light plain answer hover" row for `home-today`.

**Files:**
- Modify: `test/look-proof-live.test.ts:1-19` (header), `:40-104` (case constants), `:227-300` (`proveView` becomes `proveCase`), `:340-344` (the three `it`s become one `it.each`)
- Modify: `scripts/look-proof/cases/home-today.json` (step 3's scope; four steps at the end)
- Modify: `test/look-proof-cases.test.ts:320-343` (the two tests on the end of `home-today`)
- Modify: `scripts/look-proof/README.md` ("What today's Home fails", today `:123-146`, becomes "What each case fails on look/1"; "The two commands", today `:49-72`)
- Test: `test/look-proof-live.test.ts`, `test/look-proof-cases.test.ts`

**Interfaces:**
- Consumes: Task 4's helpers; Task 3's `stepsFor(c, view, size)`; step 1's `hover` step and `atRest`.
- Produces:
  - `CASES: readonly string[]`, case names in run order, `['home-today']` here; Tasks 6 to 9 append theirs.
  - `TODAY: Record<string, string[]>` keyed by combination id across every case, every combination present (an empty list when a combination finds nothing). How it is built (shared lists by theme and size, as `HOME` is) is the builder's choice.
  - `EXTRA: Partial<Record<string, (combo: Report['combos'][number], view: View) => void>>`: `home-today`'s own checks (below).
  - `proveCase(name: string, view: View): Promise<void>`: `runProof(['run', '--out', out, '--case', <file>, '--view', view], tmp, 4 * COMBO_MS - 10_000)` and, for every case: report written; `report.pids` at least 4 for an app case and at least 1 for a page case, all gone; the four combination ids; `otherProblems` and errors empty; findings per combination equal `TODAY`, where each combination's `states` and `held` are `statesOf` and `heldOf` of `stepsFor(case, view, size)` for that combination's size, never of `case.steps` (`look-dialogs` has owner-only, guest-only and size-limited measures, so the raw list would fail `findingsOf`'s count check); exit status and `report.ok` follow whether any of the four lists is non-empty; `report.unmeasured` empty; for an app case the run folder's entries are the four ids plus `chrome`, `chrome-home`, `pids.json`, `tmp`, and each Mac folder equals `macFolderOf(case)`, with `remote.json` mode 0600 exactly when the view is not `this-mac`; for a page case the run folder's entries equal exactly `['chrome', 'chrome-home', 'pids.json', 'tmp']` (no combination folder at all); the number of PNG files equals, summed over the four combinations, the `picture` steps of `stepsFor(case, view, size)` including those inside a `still` step's `during` (`home-today`'s `open` picture is one: 5 x 4 = 20 today, 6 x 4 = 24 after this task's `hover` picture), each starting with the PNG signature; then `EXTRA[name]?.(combo, view)` per combination.
  - The `it`s: `it.each` over every case and each view its file runs, named `proves <case> in <view>` (for example `proves home-today in guest`), budget `4 * COMBO_MS`. `-t "<case>"` selects one case.
  - Fast blocks outside `describe.skipIf(off)`: `describe('TODAY')` with `names every combination of every case, and nothing else` (the sorted keys of `TODAY` equal the ids of `expandCase(loadCase(file))` over `CASES`) and `the README states how many lines each case has in TODAY` (`readmeCounts(README)` equals, per case, n: the total over every combination of the case, in every view, of each list's unique entries). Today `home-today`'s n is 108: its lists hold 8, 7, 11 and 10 unique entries (`dark-1440x900`, `dark-1000x700`, `light-1440x900`, `light-1000x700`, `HOME` at `test/look-proof-live.test.ts:71-82`), 36 per view, times three views.
  - `home-today.json`: step 3's `scope` becomes `"body"` (P2). Appended after the last measure: press `#needsYouList .nrow.nrow-row .nrow-card details.disposition-menu > summary`; count `#needsYouList .nrow.nrow-row .nrow-card details.disposition-menu[open]` equals 0; hover `#needsYouList .nrow.nrow-row .nrow-card .opt-pill:not(.rec)`; picture `hover`; measure scope `#needsYouList .nrow.nrow-row .nrow-card`, checks `["contrast"]`.
  - `EXTRA['home-today']`: today's checks from `proveView` (`:268-294`), with five presses landed and trusted instead of four, the `hover` step `ok`, and the first measure's controls at least `MIN_CONTROLS[view]` (5, 5, 4, unchanged: they are floors) and texts at least 20.

- [ ] **Step 1: Write the failing tests.**
  - `test/look-proof-cases.test.ts`: `measures the whole page first` (the first measure step's `scope` is `'body'`); update `opens each disclosure of the board row's card with a press, takes its picture and measures it` to expect `[..., 'picture more', 'measure', 'press', 'count', 'hover', 'picture hover', 'measure']`; update `proves each disclosure is open before its picture and measure, and Details closed again before More` to expect a fourth check, `{ do: 'count', selector: `${card} details.disposition-menu[open]`, equals: 0 }`; add `hovers a plain answer after closing More, and measures its contrast` (the hover's selector and the last measure's `checks` equal `['contrast']`).
  - `test/look-proof-live.test.ts`: the two fast `TODAY` tests above. Until the README section exists, the second fails.
- [ ] **Step 2: Run** `npx vitest run test/look-proof-cases.test.ts test/look-proof-live.test.ts`. Expect FAIL (scope `main`; no hover; no README section).
- [ ] **Step 3: Implement** the case change, the live test (`CASES`, `TODAY` with today's twelve lists, `EXTRA`, `proveCase`, `it.each`; `CASE`, `HELD`, `STATES`, `VIEW_FINDINGS` and `OWN_SEES` become per-case values or move into `EXTRA`), and the README: "The two commands" shows `--case` given once per case and `npm run test:look-proof -- -t "<case>"`; the findings section is renamed `## What each case fails on look/1`, keeps its rules paragraph (now: no `TODAY` line may be added from `look/1-strip` on, and every list is empty before `look/1` reaches the default branch), and puts today's text under `### home-today` ending with `` Lines in `TODAY`: 108. `` (Step 5 adds the new `body` and `hover` lines to that total).
- [ ] **Step 4: Run** `npx vitest run test/look-proof-cases.test.ts test/look-proof-live.test.ts` and `npm run typecheck`. Expect PASS.
- [ ] **Step 5: Run** `AGENT_INBOX_LOOK_PROOF=1 npx vitest run test/look-proof-live.test.ts -t "home-today"`. Expect FAIL only in the findings comparison (the wider scope and the `hover` state add findings); a failing press, see or count is a case or helper bug to fix, not to record. Record each new finding exactly in `TODAY` (keep `HOME`'s shape: by theme and size, per view only where views differ), add each to the README's `home-today` part with its state and ratio, and set its count line. Run again: PASS in all three views. The pull request text gives the number of lines the `body` scope added and the number the `hover` state added (P2).
- [ ] **Step 6: Commit** `look-proof: the live test runs a list of cases, and home-today measures the whole page and a hover`.

### Task 6: look-plans and look-find

Carries out step 3 (T3.1) of the release 1 build decisions, ruling P10, and section 4.1's rows for plan bars and marks, Plan flow, step detail, Find's ticks and the light plain-answer hover.

**Files:**
- Create: `scripts/look-proof/cases/look-plans.json`, `scripts/look-proof/cases/look-find.json`
- Modify: `test/look-proof-live.test.ts` (`CASES`, `TODAY`), `scripts/look-proof/README.md` (two `###` parts)
- Test: `test/look-proof-cases.test.ts` (a `describe` per case), `test/look-proof-live.test.ts`

**Interfaces:**
- Consumes: Task 1's rows and archive; Task 2's flag kinds and `reply` (existing); Task 5's `CASES`, `TODAY` and README format.
- Produces two case files, both in all three views. Their seeds are exact; their steps reach each surface by the selectors below (each checked in `public/app.js` at the line given), and every surface is proven by a `see` or `count` before its picture. All measures use `["overlap", "clip", "contrast"]` and scope `body` unless said.
  - `look-plans` seeds (session `s1`, garden, "Planning the beds"): on `Spring plan` the seven rows of Task 1's seed test, in that order, with the same statuses, `waits_on`, options and approval row; `Rake the leaves` done on `Autumn plan`, then `archive` of `Autumn plan`.
  - `look-plans` surfaces, in order:
    `look-plans` sets `"storage": { "agent-inbox-hide-completed": "false" }` (`HIDE_DONE_KEY`, `public/app.js:330`): completed rows are hidden by default (`app.js:339`, `boardRowsView` in `public/boards.js:9-13`), so without it no `done` row is drawn.
    1. Plans: press `.tab[data-tab="boards"]`; press `#boards details.board:not(.archived) > summary` (always: a plan is full only after the person's own click on its summary, `planForm` in `public/boards.js:101-104`, `app.js:11571-11578`); see `#boards details.board:not(.archived)[data-form="full"]`; see `#boards tr.board-row:not([hidden]) td.row-glyph.<status>` for each of `done`, `partial`, `missing`, `tracked`, `na`, `blocked` (classes from `app.js:11658`); picture `plans`; measure.
    2. Another's step, guest only: see `#boards tr.board-row.waits-other:not([hidden])` with `views: ["guest"]`; count of it equals 0 in `this-mac` and `other-mac`. An owner's approval step is another person's to a guest (`public/attention.js:80-84`).
    3. Step detail: press `#boards tr.board-row:has(td.row-glyph.partial) .row-expand`; see `#boards tr.row-panel-row`; picture `step`; measure.
    4. A waiting step's answers: press `#boards tr.board-row.needs-answer .answer-btn`; see its `tr.row-panel-row`; picture `answers`; measure; hover the plain answer in that panel (`.opt-pill:not(.rec)` inside the open `tr.row-panel-row`); picture `answer-hover`; measure with `["contrast"]`.
    5. Archived plan: press `#plans-archived-summary` (`app.js:11334`); wait 1 poll (`{ "do": "wait", "polls": 1 }`: the fold shows a waiting line until the archived history arrives, `app.js:11335-11341`); see `#boards details.archived-fold[open] details.board.archived`; picture `archived`; measure.
    6. Plan flow: press `#boards details.board:not(.archived) .plan-flow-open` (`app.js:11700`); see `#missionbox:not([hidden])`; picture `flow`; measure; key `Escape`; count `#missionbox:not([hidden])` equals 0.
  - `look-find` seeds: status `f1` garden "Tidying the shed"; question flag `soil` ("Which soil for the raised beds?", options Loam, Compost mix); `reply` to `soil` with `Loam`; done flag "Beds dug"; row `Order seeds` tracked on `Spring plan`.
  - `look-find` surfaces: press `.tab[data-tab="find"]`; press `#findQuery`; type `soil`; wait 1 poll; see `#findList:not([data-updating])` with text `Which soil`; picture `answer`; measure. Then key `Backspace` 4 times (clear `soil`), type `Spring`, wait 1 poll; see `#findList:not([data-updating])` with text `Spring plan` (Find lists a plan as one row titled by the plan, `public/find.js:106-109`); picture `plan`; measure. Then key `Backspace` 6 times, type `Beds`, wait 1 poll; see `#findList:not([data-updating])` with text `Beds dug`; picture `done`; measure. Ruling 21 says why; `Backspace` is in `NAMED` (`scripts/look-proof/cdp.mjs:19`), while a `meta` key goes out as `rawKeyDown` with no editing command (`cdp.mjs:136-146`).

- [ ] **Step 1: Write the failing tests** in `test/look-proof-cases.test.ts`, per case: `<case>.json validates`; `expands to twelve combinations` (ids in `expandCase`'s order); for `look-plans`: `seeds one row of each status on one plan and archives another` (the set of `status` values over `Spring plan`'s rows equals the six statuses, one `archive`), `shows completed rows and opens the plan full before the plans picture` (`c.storage` equals `{ 'agent-inbox-hide-completed': 'false' }`; before the `plans` picture, the summary press, the `[data-form="full"]` see and one `td.row-glyph.<status>` see per status, six), `waits for the archived plans` (the step after the `#plans-archived-summary` press is `{ do: 'wait', polls: 1 }`), `sees another's step only in guest and counts none in the owner's views`, `its approval step is another's to a guest and the owner's own to the owner` (`planStepStates` from `public/lanes.js` with `peopleOf` from `public/people.js`: a plan in garden with one row `{ status: 'blocked', action_owner: 'approval', person: null }` gives `states` `['others']` for `peopleOf({ scope: { projects: ['garden'], person: 'guest@example.com' } })` and `['needs']` for `peopleOf({})`); for `look-find`: `answers its ask with a reply and seeds a done note and a plan row`; `waits for each query's results and sees them by text` (each `type` step is followed by `{ do: 'wait', polls: 1 }` and then a `see` of `#findList:not([data-updating])` whose `text` is, in order, `Which soil`, `Spring plan`, `Beds dug`; no `key` step carries `meta`).
- [ ] **Step 2: Run** `npx vitest run test/look-proof-cases.test.ts`. Expect FAIL (no such file).
- [ ] **Step 3: Write** both case files; add both names to `CASES` with every key in `TODAY` as `[]`.
- [ ] **Step 4: Run** `npx vitest run test/look-proof-cases.test.ts test/look-proof-live.test.ts`. Expect PASS except the README count test.
- [ ] **Step 5: Run** `AGENT_INBOX_LOOK_PROOF=1 npx vitest run test/look-proof-live.test.ts -t "look-plans|look-find"`. Fix every non-finding problem by changing how the case reaches a surface, never by dropping the `see` that proves it (Ruling 17 covers a surface that does not exist in a view). Then record each combination's findings exactly in `TODAY`, write each case's README part (what fails, by state, with ratios; its count line), and run again: PASS.
- [ ] **Step 6: Run** `npx vitest run test/look-proof-cases.test.ts test/look-proof-live.test.ts`. Expect PASS.
- [ ] **Step 7: Commit** `look-proof: cases for Plans, Plan flow, a step's detail and Find`.

### Task 7: look-agents and look-cards

Carries out step 3 (T3.1) of the release 1 build decisions, ruling P10, and section 4.1's rows for the activity figure, the ribbon, Just landed and the agent and set-up pages.

**Files:**
- Create: `scripts/look-proof/cases/look-agents.json`, `scripts/look-proof/cases/look-cards.json`
- Modify: `test/look-proof-live.test.ts`, `scripts/look-proof/README.md`
- Test: `test/look-proof-cases.test.ts`, `test/look-proof-live.test.ts`

**Interfaces:**
- Consumes: Task 2's `opencode`, flag kinds and `mesh`; Task 5's format.
- Produces:
  - `look-agents` seeds, in this order (P10 "seven projects seeded in order"): statuses `g1` garden claude-code "Weeding the beds", `k1` kitchen copilot "Sorting the spice rack", `o1` orchard opencode "Pruning the trees", `c1` cellar claude-code "Stacking the jars", `a1` attic copilot "Boxing the books", `p1` porch opencode "Sweeping the steps", `w1` workshop claude-code "Sharpening the tools"; `age` `g1` 25, `k1` 20, `o1` 15 minutes; done flags "Beds dug" (g1), "Spice rack sorted" (k1), "Trees pruned" (o1); question `jars` in cellar ("Which shelf for the jars?", Top, Bottom) with `reply` `Top`; question `boxes` in attic ("Keep the old boxes?", Keep, Recycle) with `reply` `Keep`.
  - `look-agents` surfaces, all views: wait 1 poll (Just landed and the ribbon read history); count `#dashboard [data-session-card]` equals 7 (`this-mac`, `other-mac`) and 1 (`guest`, garden only); see `.dashboard-activity-total:not([hidden])`; see `.dash-ribbon:not([hidden])`; see `.dashboard-outcome-list` with text `Beds dug`; picture `home`; measure. Then press the first `#dashboard [data-session-card]`; see `#dashFocus:not([hidden])`; picture `session`; measure. Ruling 22 says why.
  - `look-cards` seeds: `mesh`; status `g1` garden "Weeding the beds".
  - `look-cards` surfaces, `this-mac` and `other-mac` (the remote entry serves the owner's mesh routes, `src/viewer-remote.ts:362`): press `.tab[data-tab="cards"]`; see `#agentCardsHome .ma-card`; picture `cards`; measure. Press `#agentCardsHome .ma-card`; see `#agentPage:not([hidden])`; picture `agent`; measure. Press `.map-back`; press `.ms-add-agent`; see `#agentSetup:not([hidden])`; picture `setup`; measure. In `guest` (a guest's viewer has no mesh, `src/viewer-server.ts:76`): see `html[data-guest]`; count `.tab[data-tab="cards"]:not([hidden])` equals 0; picture `home`; measure.
  - The gate (P10): if every `look-cards` combination in `this-mac` ends with `the viewer did not read mesh.json within 10 s`, or the cards tab stays hidden there, `look-cards` is not seedable: remove its file, its `CASES` entry and its `TODAY` keys, keep the `mesh` op, and Task 10 lists Agent cards, the agent page and the set-up pages on the hand list. If only the set-up page cannot be reached, drop those three steps and Task 10 lists the set-up pages alone.

- [ ] **Step 1: Write the failing tests** in `test/look-proof-cases.test.ts`: per case `validates` and `expands to twelve combinations`; `look-agents seeds seven projects in order across three tools` (the projects of its status ops equal the seven names in order, and the set of agents is `claude-code`, `copilot`, `opencode`); `look-agents counts seven session cards for the owner and one for a guest`; `look-agents proves each surface is shown, not only built` (before the `home` picture: sees of `.dashboard-activity-total:not([hidden])`, `.dash-ribbon:not([hidden])` and `.dashboard-outcome-list` with text `Beds dug`; after the session card press: a see of `#dashFocus:not([hidden])`; no step's selector is a bare `.dash-focus` or `.dashboard-outcomes`); `look-cards turns the mesh on first and sees the cards only in the owner's views`.
- [ ] **Step 2: Run** `npx vitest run test/look-proof-cases.test.ts`. Expect FAIL.
- [ ] **Step 3: Write** both files; add both to `CASES`, keys in `TODAY` as `[]`.
- [ ] **Step 4: Run** `npx vitest run test/look-proof-cases.test.ts test/look-proof-live.test.ts`. Expect PASS except the README count test.
- [ ] **Step 5: Run** `AGENT_INBOX_LOOK_PROOF=1 npx vitest run test/look-proof-live.test.ts -t "look-agents|look-cards"`. Apply the gate; fix non-finding problems as in Task 6; record `TODAY` and the README parts exactly; run again: PASS.
- [ ] **Step 6: Commit** `look-proof: cases for the agents home, a session and Agent cards`.

### Task 8: look-sheets and look-dialogs

Carries out step 3 (T3.1) of the release 1 build decisions, ruling P10, and section 4.1's rows for Settings, the guide sheet, the Keys sheet, search, the Review queue, Handoffs and the archived-projects popover and fold.

**Files:**
- Create: `scripts/look-proof/cases/look-sheets.json`, `scripts/look-proof/cases/look-dialogs.json`
- Modify: `test/look-proof-live.test.ts`, `scripts/look-proof/README.md`
- Test: `test/look-proof-cases.test.ts`, `test/look-proof-live.test.ts`

**Interfaces:**
- Consumes: Task 2's flag kinds and `close`; Task 3's `sizes`; Task 5's format.
- Produces:
  - `look-sheets` seeds: status `g1` garden "Weeding the beds"; question `soil` ("Which soil for the raised beds?", Loam, Compost mix).
  - `look-sheets` surfaces: Settings: press `#gear`; see `#setup:not([hidden])`; picture `settings`; measure. Guide sheet: press `#setup [data-guide]`; see `#guideSheet:not([hidden])`; picture `guide`; measure; press `#guideSheet .guide-close`; count `#guideSheet:not([hidden])` equals 0; press `#gear` (Settings closed again; prove it with a count of `#setup:not([hidden])` equal to 0). Keys sheet: press `#keyboardHelp`; see `#keyboardbox:not([hidden])`; picture `keys`; measure; key `Escape`; count `#keyboardbox:not([hidden])` equals 0. Search: press `#search`; type `soil`; wait 1 poll (search reads history as Find does); see `#searchResults:not([hidden])` with text `Which soil`; picture `search`; measure. Settings' toggles and segmented control are in the `settings` picture and measure; the theme is never changed by a press.
  - `look-dialogs` seeds: status `g1` garden "Weeding the beds"; questions `soil` and `fence` (as `home-today`'s); done flag "Gate hung" with `next_step` "Check the new gate." (a handoff); status `c1` cellar "Stacking the jars"; question `shelf` in cellar ("Which shelf for the jars?", Top, Bottom); then `close` of `cellar`, last.
  - `look-dialogs` surfaces, `this-mac` and `other-mac` (a guest sees no cellar and may have no queue tools; prove what it lacks with counts, Ruling 17): Review queue: press `.queue-tools-toggle` (`app.js:9087-9093`); press `.triage-btn`; see `#lightbox:not([hidden])`; picture `review`; measure; key `Escape`; count `#lightbox:not([hidden])` equals 0. Handoffs: press `.relay-btn` (open the tools first if they closed); see `#relaybox:not([hidden])`; picture `handoffs`; measure; key `Escape`; count `#relaybox:not([hidden])` equals 0. Archived projects: at `1440x900`, press `#rail .closed-fold > summary` and see `#rail .closed-fold[open]` (`app.js:7567-7568`); at `1000x700` (narrow, where the rail sits behind the project disclosure, `style.css:3240-3261`), press `#projectDisclosureToggle`, press `#closedProjectsTrigger` and see `#closedProjectsPopover` (`app.js:7845-7861`); then, at both, picture `archived` and measure. In `guest`: count `#rail .closed-fold, #closedProjectsTrigger` equals 0; picture `home`; measure.
  - The launch dialog is not in any case: it opens only when the desktop bridge grants launches (`public/launch-ui.js:296-297`), which the tool's Chrome does not have; Task 10 puts it on the hand list.

- [ ] **Step 1: Write the failing tests** in `test/look-proof-cases.test.ts`: per case `validates` and `expands to twelve combinations`; `look-dialogs closes cellar after every seed in it`; `look-dialogs reaches the fold at 1440x900 and the popover at 1000x700` (`stepsFor(c, 'this-mac', '1440x900')` holds the fold press and not the popover press, and `'1000x700'` the reverse); `look-sheets opens and closes its sheets in order` (the guide sheet opens from inside Settings, `#setup [data-guide]`, `public/settings-groups.js:66`, so it nests): the case's `see` and `count` steps, as `[do, selector, equals?]`, equal exactly `[['see', '#setup:not([hidden])'], ['see', '#guideSheet:not([hidden])'], ['count', '#guideSheet:not([hidden])', 0], ['count', '#setup:not([hidden])', 0], ['see', '#keyboardbox:not([hidden])'], ['count', '#keyboardbox:not([hidden])', 0], ['see', '#searchResults:not([hidden])']]`, and the last step is the `search` measure.
- [ ] **Step 2: Run** `npx vitest run test/look-proof-cases.test.ts`. Expect FAIL.
- [ ] **Step 3: Write** both files; add both to `CASES`, keys in `TODAY` as `[]`.
- [ ] **Step 4: Run** `npx vitest run test/look-proof-cases.test.ts test/look-proof-live.test.ts`. Expect PASS except the README count test.
- [ ] **Step 5: Run** `AGENT_INBOX_LOOK_PROOF=1 npx vitest run test/look-proof-live.test.ts -t "look-sheets|look-dialogs"`. Fix non-finding problems as in Task 6; if `close` cannot be seeded (the archived surfaces never appear), keep the case without them and Task 10 lists the archived-projects surfaces on the hand list (P7). Record `TODAY` and the README parts; run again: PASS.
- [ ] **Step 6: Commit** `look-proof: cases for Settings, the sheets, search and the dialogs`.

### Task 9: look-calm, look-empty and look-offline

Carries out step 3 (T3.1) of the release 1 build decisions, rulings P8 (through step 1's page kind) and P10.

**Files:**
- Create: `scripts/look-proof/cases/look-calm.json`, `scripts/look-proof/cases/look-empty.json`, `scripts/look-proof/cases/look-offline.json`
- Modify: `test/look-proof-live.test.ts`, `scripts/look-proof/README.md`
- Test: `test/look-proof-cases.test.ts`, `test/look-proof-live.test.ts`

**Interfaces:**
- Consumes: step 1's `page` case kind (`page: 'electron/remote-offline.html'`, `views: ["other-mac"]`, `seed: []`, no storage, no `wait`, `still` or `seed` step; the stand-in bridge draws "Can’t reach studio"); Task 5's format and `macFolderOf`.
- Produces:
  - `look-calm` seeds: statuses `g1` garden "Weeding the beds" and `k1` kitchen "Sorting the spice rack"; no ask. Steps: picture `home`; see `.calm-panel` (`app.js:9228`); count `#needsYouList .nrow` equals 0; measure.
  - `look-empty` seeds: none (`"seed": []`). Steps: picture `home`; count `#needsYouList .nrow` equals 0; count `#dashboard [data-session-card]` equals 0; measure. Its Mac folder is `['db']`.
  - `look-offline`: `"page": "electron/remote-offline.html"`, `"views": ["other-mac"]`, `"seed": []`. Steps: picture `offline`; see `#title` with text `Can’t reach studio`, exact; see `#retry`; measure, all three checks. Four combinations.

- [ ] **Step 1: Write the failing tests** in `test/look-proof-cases.test.ts`: per case `validates`; `look-calm` and `look-empty` `expand to twelve combinations`; `look-offline expands to four combinations in other-mac` (`look-offline-other-mac-dark-1440x900`, `-dark-1000x700`, `-light-1440x900`, `-light-1000x700`); `look-calm seeds no ask`; `look-empty seeds nothing`.
- [ ] **Step 2: Run** `npx vitest run test/look-proof-cases.test.ts`. Expect FAIL.
- [ ] **Step 3: Write** the three files; add them to `CASES`, keys in `TODAY` as `[]`.
- [ ] **Step 4: Run** `npx vitest run test/look-proof-cases.test.ts test/look-proof-live.test.ts`. Expect PASS except the README count test.
- [ ] **Step 5: Run** `AGENT_INBOX_LOOK_PROOF=1 npx vitest run test/look-proof-live.test.ts -t "look-calm|look-empty|look-offline"`. Fix non-finding problems as in Task 6; record `TODAY` and the README parts; run again: PASS.
- [ ] **Step 6: Commit** `look-proof: cases for a calm Home, an empty store and the offline page`.

### Task 10: the surface list, the hand list, and every case proven

Carries out step 3 (T3.2 and the proof line) and step 2 (T2.4's hand list) of the release 1 build decisions, rulings P11, P16, P17 and P20, and section 4.4.

**Files:**
- Modify: `scripts/look-proof/surfaces.json`
- Modify: `design/one-at-a-time/tests-by-surface.md` (written by the command, never by hand)
- Modify: `scripts/look-proof/README.md` (a new `## What only a person can check` after the findings section)
- Test: `test/look-proof-surfaces.test.ts`, `test/look-proof-live.test.ts`

**Interfaces:**
- Consumes: every case above.
- Produces:
  - `surfaces.json`: each selector a new case presses, sees or counts that names a surface's own element and is not yet listed goes to that surface, exactly these (each found in `public/` today): Plans gains `.plan-flow-open`, `.archived-fold`, `.row-panel-row`; Agents and sessions gains `.dashboard-outcome-list`, `.dashboard-activity-total`, `#dashFocus`, `data-session-card`; Agent cards gains `.ma-card`, `#agentPage`, `#agentSetup` (only if `look-cards` was kept); Dialogs gains `.triage-btn`, `.relay-btn`, `.closed-fold`, `#closedProjectsTrigger`, `#closedProjectsPopover`; Home's asks gains `.calm-panel`, `.queue-tools-toggle`; Keys gains `#keyboardHelp`; Settings and the guide sheet gains `data-guide`.
  - The README hand list, numbered, each with what to look at and why the tool cannot: (1) the strip in This Mac, the other Mac's view and All, both themes and sizes (eight pictures, the recipe in "The three views"), with the offline red ring and the reconnect line; (2) the All view's merged records; (3) Agent cards, the agent page and the set-up pages, only if Task 7's gate dropped them; (4) the archived-projects surfaces, only if Task 8 could not seed `close`; (5) the Electron window's ground before the page paints and after a theme switch, and the hub view's ground after a switch; (6) native dialogs and menus, unchanged and drawn by the OS: one line in the report; (7) the frosted Keys sheet over real content (the tool measures it over the page colour, P16); (8) focus rings, 2 px ink, after a Tab, and the Settings switch's focus ring; (9) "moves nothing": paired pictures of the default branch and `look/1`; (10) colour never alone: a `see` per case on each tick, dot, count and letter, and a look at the pictures; (11) the app icon unchanged and the in-page logo as a pink tile; (12) key caps with keys shown, in both themes, and the recommended cap's brightness; (13) the launch dialog (Task 8).

- [ ] **Step 1: Write** the `surfaces.json` additions.
- [ ] **Step 2: Run** `npx vitest run test/look-proof-surfaces.test.ts`. Expect PASS (`names only selectors found in public/`). A FAIL names a selector to correct.
- [ ] **Step 3: Run** `node scripts/look-proof/proof.mjs surfaces --write`. Expect `wrote …/design/one-at-a-time/tests-by-surface.md`; read its diff: only the surfaces above gain files.
- [ ] **Step 4: Write** the hand list section.
- [ ] **Step 5: Run** every fast look-proof file: `npx vitest run test/look-proof-env.test.ts test/look-proof-cases.test.ts test/look-proof-measure.test.ts test/look-proof-probes.test.ts test/look-proof-seed.test.ts test/look-proof-cdp.test.ts test/look-proof-cli.test.ts test/look-proof-views.test.ts test/look-proof-surfaces.test.ts test/look-proof-stop.test.ts test/look-proof-crash.test.ts test/look-proof-findings.test.ts test/look-proof-live.test.ts` and `npm run typecheck`. Expect PASS.
- [ ] **Step 6: Run** `npm run test:look-proof` once, every case in every combination, output to a file under `$TMPDIR`. Expect PASS. A combination that differs from `TODAY` now (a finding that comes and goes) is not loosened: run that case alone twice more, and if it still varies, return the combination, the finding and the three results to the coordinator.
- [ ] **Step 7: Commit** `look-proof: the surface list, the hand list, and every case proven on today's look`. The pull request text lists, per case, its count of `TODAY` lines; the P2 counts from Task 5; whether `look-cards` was kept; and every surface moved to the hand list, with why.

---

## What this pull request needs from the others

- From the coordinator: step 1 (`look/1-proof-checks`) merged into `look/1` first; this branch, `look/1-proof-cases`, is based on it.
- From step 1, by its own names: the step `{ do: 'hover', selector }`; the measure result's `failures.colours` (`ColourFailure = { path, colour, properties }`) and `failures.cvd` (`CvdFailure = { a, b, vision, distance, target }`), with the problems order "own problems first, then one per failure"; `atRest`; the `page` case kind with `views: ["other-mac"]`, `seed: []`, and its stand-in bridge in the `retrying` state; and its seven live `it`s (the six its plan names and one more that reads a glow, a gradient stop and a control's accent), which this rewrite keeps unchanged. Step 1 also refuses, when a case is checked: `cvd` in a measure after a hover with no press between, a selector list that ends in `::before` or `::after`, and a suffix written with one colon.
- For the next plans: `CASES`, `TODAY` and `EXTRA` in `test/look-proof-live.test.ts`; the README's `## What each case fails on look/1` with one `### <case>` part per case, each ending `` Lines in `TODAY`: <n>. ``, which a step that removes a line must lower; the per-case live run `AGENT_INBOX_LOOK_PROOF=1 npx vitest run test/look-proof-live.test.ts -t "<case>"` (P20); the step key `sizes`; and the seed names of Tasks 1 and 2.

## Rulings made in this plan

1. Ruling: `look-plans` takes its `others` step from a blocked row with `action_owner: 'approval'`, seen in the guest view - the release 1 build decisions say an owner's row in a project the guest's agents use is someone else's, but the tool's guest has no `agents` (`scripts/look-proof/views.mjs:58-65`), so an owner's decision row counts as the guest's own (`public/attention.js:80-84`), and turning agents on would move `home-today`'s board row out of the guest's Needs you - if wrong, a later case turns the guest's agents on, one `remote.json` field. (our call)
2. Ruling: the seeder keeps each board's last `board_version` from `board_row`'s answer and sends it on the next write and on `archive` - the store refuses a second row without it (`src/inbox-tools.ts:525-527`), and `board_archive` needs it - no cost. (our call)
3. Ruling: a row that is not blocked takes no options and no `action_owner`, and its `note` is the seeded sentence - the store demands those fields only of a blocked row (`requireBlockedShape`, `src/inbox-tools.ts:255-269`) - if wrong, one field per row. (our call)
4. Ruling: a done or note flag sends the case's `next_step` when it gives one, else exactly `'No action'` - the flag tool requires `next_step` (`src/inbox-tools.ts:98`), the store makes a done flag a handoff unless its next step reads as "No action" (`src/store.ts:1416-1422`), and the default "Choose one option." would make every done note a handoff - no cost. (our call)
5. Ruling: a `flag` or `row` in a project after its `close` is refused by `validateCase` - new content reopens a closed project at once (`src/store.ts:7638-7648`), and the archived surfaces would vanish without any error - no cost. (our call)
6. Ruling: the `mesh` seed writes `{"schema":1,"agents":{"unslop":{}}}` into the combination's own mesh folder and waits until `/api/version` reports `mesh.agents` 1 - an agent with no endpoint turns the cards on and is never contacted (`src/mesh-agents.ts:326, 372-373`), and the viewer caches its read for 5 s - if wrong, Agent cards go to the hand list by Task 7's gate. (our call)
7. Ruling: steps may be limited by `sizes`, and a size-limited `see`, `press` or `hover` does not count for `gone` - the archived-projects fold exists only at 1440x900 and its popover only at 1000x700 (`public/app.js:8008-8027`, `public/layout.js:3`), and both are named surfaces - if wrong, a later case can reach them another way and drop the key. (our call)
8. Ruling: the live test's pure parts move to `test/look-proof-findings.ts` with fast tests, while `TODAY`, `CASES` and `EXTRA` stay in `test/look-proof-live.test.ts` - later steps edit `TODAY` there by that file's name, and the helpers need tests that run without Chrome - no cost. (our call)
9. Ruling: `findingsOf` and `otherProblems` read `colours` and `cvd` failures now, though no case turns those checks on until `look/1-discs` - step 1 names the strings, and doing it here keeps the arithmetic in one reviewed place - no cost. (our call)
10. Ruling: one `it` per case and view, named `proves <case> in <view>`, so `-t "<case>"` runs one case (P20) - today's three `it`s are the same shape for `home-today` - no cost. (the decisions say, names our call)
11. Ruling: new cases rely on `emptyMeasure` and their own `see` and `count` steps; `MIN_CONTROLS`, `OWN_SEES` and the text floors stay `home-today`'s, in `EXTRA` - a floor per case and view would be a number read off the first run, proving nothing `emptyMeasure` does not - if wrong, a later step adds a floor. (our call)
12. Ruling: each case's README part ends `` Lines in `TODAY`: <n>. `` and a fast test compares it with `TODAY` - P9 says the README is kept equal to `TODAY`, and only a number can be compared mechanically - cost: one line per case. (our call)
13. Ruling: `home-today` gains its hover at the end, after closing More, with a contrast-only measure of the card - section 4.1 asks for the light plain-answer hover in `home-today`; last, it leaves every earlier finding and the `still` step untouched - cost: one picture and one state. (the decisions say, place our call)
14. Ruling: the launch dialog goes on the hand list - it opens only when the desktop bridge grants launches (`public/launch-ui.js:296-297`), which no tool view has - if wrong, a later step adds a stand-in grant. (our call)
15. Ruling: `look-cards` and `look-dialogs` run in all three views, with the owner-only surfaces limited to `this-mac` and `other-mac` and a `count` equal to 0 in `guest` beside them - the README's rule for what a view must not show, and design 7's four views - no cost. (our call)
16. Ruling: every `see` of a plan row includes `:not([hidden])`, and every open dialog is proven by `:not([hidden])` - a brief plan keeps hidden rows in the document (`public/app.js:11643-11648`), and `see` passes on any element that matches - no cost. (our call)
17. Ruling: when a surface does not exist in a view on today's app, the builder limits the steps that reach it to the views that have it and adds a `count` equal to 0 in the others, and says so in the pull request text; a press that fails in a view where the surface exists is a case bug, fixed by how the case reaches it, never recorded in `TODAY` - `TODAY` holds measure and stillness findings only (`findingsOf`) - no cost. (our call)
18. Ruling: `surfaces.json` gains exactly the selectors listed in Task 10, each a surface's own element that a new case reaches - P17 asks each pull request that adds selectors to rewrite it, and the list makes the reviewer's job a diff - if wrong, a later release adds one. (our call)
19. Ruling: findings that vary between runs of one build go back to the coordinator, never recorded or loosened - a list that changes by itself cannot shrink reliably (P13) - cost: one round trip. (our call)
20. Ruling: `look-plans` shows completed rows through its `storage` (`agent-inbox-hide-completed` set to `"false"`) and opens its plan full with one unconditional press of the summary - completed rows are hidden by default and a plan is full only after the person's own click, so without both the `done` and `na` sees fail on today's app for reasons that have nothing to do with the look - if wrong, one storage key. (our call)
21. Ruling: every `see` after a step that reads history (Find, search, the archived fold, Just landed) is preceded by `{ do: 'wait', polls: 1 }` and carries the text it expects, and Find is read through `#findList:not([data-updating])` - `see` reads the page once, and Find reads history 120 ms after input (`app.js:10909-10928`) and keeps its old rows, marked `data-updating`, until the read ends (`markFindStale`, `app.js:10264`), so a bare see passes on stale rows - cost: about one poll per query. (our call)
22. Ruling: a surface that is built once and hidden (the session panel, `app.js:3252-3257`; the activity total and the ribbon, `app.js:3989-3991`, hidden without history at `:4172`) is proven by `:not([hidden])`, and the outcomes list, built empty on every render (`app.js:4507-4517`), by its text - a bare `see` of an element always in the page proves nothing - no cost. (our call)
23. Ruling: the `na` row is proven by its own `see` of `td.row-glyph.na` - the plan bar skips `na` rows (`planStepStates`, `public/lanes.js:163`), so only the row shows that status - no cost. (our call)

Findings not taken: none. Every finding of the plan's check was confirmed against the code and fixed in the task that owns it.

## Self-review notes

- Coverage: P7 is Tasks 1 and 2; P9 Tasks 4 and 5; P2 Task 5; P10's cases Tasks 5 to 9, the launch dialog the one surface not reached (Ruling 14); T3.2, P17 and section 4.4 Task 10. P14 holds: no case turns on `colours`, `cvd` or `marks`. P20: each task runs only its cases; Task 10 runs all once.
- Differences from the decisions, each a ruling: the `others` step through an approval row (1); the new seed field `row.action_owner` and the new op `mesh` (2, 6); the step key `sizes` (7); the launch dialog on the hand list (14); helpers in a new test module (8). No difference from the design was found.
- Names across tasks: `RowStatus`, `SeedOp` (row, archive, flag, close, mesh), `MESH_READY_MS`, `SizeName`, `Limited`, `stepsFor(c, view, size?)`, `statesOf`, `heldOf`, `findingsOf`, `otherProblems`, `macFolderOf`, `readmeCounts`, `CASES`, `TODAY`, `EXTRA`, `proveCase`. Each is defined once in an Interfaces block and used with that shape later.
- Every "Run:" names a file that exists today or that an earlier step creates (`test/look-proof-findings.test.ts` in Task 4; the case files in Tasks 6 to 9). Every failing test named is new, except the two `home-today.json` tests Task 5 changes (`test/look-proof-cases.test.ts:320` and `:328`); every existing test in `test/look-proof-cases.test.ts` must still pass (37 today, more once step 1 merges).
- Not run for this plan: the proof tool and the live test. Every `TODAY` line is recorded by the builder from runs. Whether each selector is reachable in every view is settled by the first run under Ruling 17.
