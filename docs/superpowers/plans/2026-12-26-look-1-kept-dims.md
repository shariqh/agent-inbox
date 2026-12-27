# Look release 1: the dims kept on purpose. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

Workers do not run the `unslop-code` skill; the coordinator runs it once over the branch before the pull request. Every commit subject starts with `look:` and carries no issue number. The pull request text names issue 818.

**Goal:** One pull request, `look/1-kept-dims` into `look/1`, the proof tool's last step in release 1: every remaining `TODAY` line moves into one named list of dims kept on purpose, so every `TODAY` list is empty and the final gate is a test.

**Architecture:** Only the proof tool's records change: the live test, its README, two reasons in `scripts/look-proof/cases/look-agents.json` and the generated `design/one-at-a-time/tests-by-surface.md`. The live test expects of each combination its `TODAY` list (empty) joined with its kept dims, so it fails on a finding in neither and on a kept line that is gone. Nothing in `public/` changes.

**Tech Stack:** Vitest 4 (`npx vitest run <file>`), `npm run typecheck` (`tsc --noEmit`), the proof tool in `scripts/look-proof/` (Node 24, headless Chrome).

**Spec:** `docs/superpowers/specs/2026-12-23-one-at-a-time-design.md`, section 5 (Neutral base: "no wash, fade or glow") and section 9 (the known exceptions). The step carries out one ruling of the release 1 build decisions, copied in full below.

## Global Constraints

The ruling, in full. The release 1 build decisions ask for every `TODAY` list to be empty at the last merge. They also keep some dims on purpose: answered rows, disabled controls, the Later, pinned, snoozed and stale folds, staged rows, a stale plan group head and the stale source chip. Text under them measures under 4.5 to 1, and no step of the release removes those lines. So one last step of the proof tool moves them out of `TODAY` into a named list of kept dims in the live test, each kind with its reason, and the test still fails on any line that is in neither list. The step checks the current WCAG text on inactive controls before it says a disabled control is exempt. The owner sees the list with the pictures and can ask for any of them to lose its dim. Cost if wrong: one more step that turns a dim into an ink step.

Also binding:

- The stylesheet's opacities: `.nrow.answered` .7; `.nrow.staged` .58; the Later section, `.pinned-fold` and `.snoozed-fold` rows .78; `.stale-fold` .6; `.plan-group-head.stale` .6; `.src-chip.tone-stale` .45; `button:disabled` .5, `.msg-actions button:disabled` .55, `.lb-nav button:disabled` .3.
- No line may be added to `TODAY`. A kept line may have changed its ratio in place since the marks piece (same element, same cause); read the lists as they are when the task runs.
- No rule in `public/` changes, no measured value changes, no kind beyond the six below without a coordinator's ruling, and no test loosened so a new finding passes.
- The six kinds: `answered row`, `disabled control`, `folded section`, `staged row`, `stale plan group head`, `stale source chip`.
- On the marks branch, ``grep -n '^Lines in `TODAY`' scripts/look-proof/README.md`` prints 10 lines: `look-agents` 76 (`ASK_META`, `MSG_SEND`), `look-dialogs` 16 (12 `DECK_PREV`, 4 `FILTERS`), every other case 0; 92 in all, 72 under an answered row and 20 under a disabled control. The builder reads the lists as they are when the task runs.
- WCAG 2.2 (W3C Recommendation, 12 December 2024), 1.4.3 Contrast (Minimum), its Incidental exception: text that is "part of an inactive user interface component ... have no contrast requirement" (https://www.w3.org/TR/WCAG22/#contrast-minimum). It covers `disabled control`: Send with an empty box, Back on the first ask and Updates before a first visit, each set `disabled` by `public/app.js`. It does not cover an answered row, a folded section, a staged row, a stale plan group head or the stale source chip: each is read and still used, so each dim stays the owner's choice.
- Proof: this piece changes the proof tool's records, so it gets one full run, `npm run test:look-proof`, made by the coordinator after the review's fixes. It is the piece's only live run. The builder makes no live run and no picture pass.
- Builder rules: scratch output in `"$TMPDIR/kd-*.txt"`; tests keep state in temp folders; no `rm`; no inline `bash -c` or `sh -c`; never `pkill`, `killall` or `kill` by pattern; leave ports 4420 and 4421 alone; add `--maxWorkers=2` when running more than one test file.

## Review Focus

1. **A new finding hides in the kept list.** Task 1 `keeps only contrast lines, each at a path its kind names, and every path still found`.
2. **The kept list goes stale.** The live comparison is exact; fast: the same test.
3. **A line in two places.** Task 1 `names only combinations of the cases, and no line twice`.
4. **Something still promises a later step.** Task 2 `no case exception promises a later step`.
5. **The README drifts from the list.** Task 2 `lists each kind of kept dim with its reason and its count of lines`.

---

### Task 1: the named list of kept dims, and every `TODAY` list empty

Carries out the ruling's move: `TODAY` empty and pinned, `KEPT_DIMS` keyed by kind, the live comparison over both.

**Files:**
- Modify: `test/look-proof-live.test.ts`: the header comment's paragraph beginning "Today's app fails some of each case's checks"; the constants `AGENTS_ASKS_DARK`, `AGENTS_ASKS_LIGHT`, `AGENTS`, `REVIEW`, `DIALOGS`, `GUEST_DIALOGS` (lines 96 to 169 on the marks branch); `TODAY`; `proveCase`; `describe('TODAY')`; a new `describe('KEPT_DIMS')`.
- Modify: `scripts/look-proof/README.md`: ``Lines in `TODAY`: 76.`` (part `### look-agents`) and ``Lines in `TODAY`: 16.`` (part `### look-dialogs`), both to 0, so `the README states how many lines each case has in TODAY` stays green.

**Interfaces:**
- Consumes: `listsOf`, `inStates`, `ASK_META`, `MSG_SEND`, `DECK_PREV`, `FILTERS`, `AGENT_STATES`, `LOADED`, `CASES`, `expandCase`, `todayOf`.
- Produces, in `test/look-proof-live.test.ts`:
  - `type KeptDimKind = 'answered row' | 'disabled control' | 'folded section' | 'staged row' | 'stale plan group head' | 'stale source chip'`; `const KEPT_DIM_KINDS: readonly KeptDimKind[]`, the six in that order.
  - `type KeptDim = { reason: string; at: readonly string[]; lines: Record<string, string[]> }`: `at` is the element paths its lines may name; `lines` is keyed by combination id.
  - `const KEPT_DIMS: Record<KeptDimKind, KeptDim>`: a kind with no line has `at: []`, `lines: {}`.
  - `keptOf(id: string): string[]`, the id's lines over every kind; `expectedOf(ids: string[]): Record<string, string[]>`, each id's `todayOf` list joined with `keptOf(id)`, throwing as `todayOf` does.
  - The reasons, word for word (Task 2 copies them):
    - `answered row`: "An answered ask stays in its list at .7 opacity, so what still waits on the reader stands out. Its dismiss button still works, so this is the design's choice, not an inactive control."
    - `disabled control`: "A control that cannot be used yet (Send with an empty box, Back on the first ask, Updates before a first visit) is drawn faint. WCAG 2.2 sets no contrast for text in an inactive control."
    - `folded section`: "The Later, pinned and snoozed folds (.78) and the stale fold (.6) recede on purpose, so open work leads."
    - `staged row`: "An answer just sent with one tap is faded while its Undo stands, so it reads as not yet landed."
    - `stale plan group head`: "A plan group whose source is out of date is faded, so current plans lead."
    - `stale source chip`: "A link to a source that is out of date is faded, so current links lead."

- [ ] **Step 1: Check what this step stands on.** `ls test/look-docs.test.ts` finds the file (docs is in). `grep -n -- '--forced' scripts/look-proof/proof.mjs` prints a line (forced colours is in). `grep -nE 'leaves? in look/1-' scripts/look-proof/cases/look-plans.json` prints nothing (the plan picture removed its exceptions). Write down the `Lines in` grep's counts. If a check fails, stop and report to the coordinator.
- [ ] **Step 2: Write the failing tests.** Define `count(kind)` as a function that sums each list's length over the kind's `lines`, and call it only inside an `it`, so the file loads while `KEPT_DIMS` is missing. In `describe('TODAY')`:
  - `it('every TODAY list is empty: the final gate of release 1')`: ``expect(Object.fromEntries(Object.entries(TODAY).filter(([, list]) => list.length > 0))).toEqual({})``. Its failure prints every line still in `TODAY`.

  In `describe('KEPT_DIMS')`:
  - `it('holds every dim kept on purpose, by kind, 92 lines today')`: `Object.keys(KEPT_DIMS)` equals `[...KEPT_DIM_KINDS]`; the counts equal `{ 'answered row': 72, 'disabled control': 20, 'folded section': 0, 'staged row': 0, 'stale plan group head': 0, 'stale source chip': 0 }`; summed by case over `expandCase(LOADED[name]!)`, `look-agents` 76, `look-dialogs` 16, every other 0. These are the marks branch's; use the counts Step 3 shows, and the title's `92` follows their sum.
  - `it('keeps only contrast lines, each at a path its kind names, and every path still found')`: every line matches `/^[\w-]+: contrast [\d.]+ at (.+)$/` with its path in its kind's `at`; every `at` path has a line; ``KEPT_DIMS['answered row'].at`` equals ``[`${ASK_META} > span.chip.chip-muted`, `${ASK_META} > time.nrow-asked`, `${ASK_META} > button.nrow-dismiss`]``; ``KEPT_DIMS['disabled control'].at`` equals `[MSG_SEND, DECK_PREV, FILTERS]`.
  - `it('names only combinations of the cases, and no line twice')`: every key of every kind's `lines` is a key of `TODAY`; per id, `TODAY[id]` and each kind's list are pairwise disjoint; no list repeats a line (`new Set(list).size === list.length`).
  - `it('gives each kind one plain reason that promises no later step')`: each reason equals the text above and does not match `/later step|last step|until the proof tool/i`.
  - `it('expects of each combination its TODAY list and its kept dims, and nothing else')`: `expectedOf(['home-today-this-mac-dark-1440x900'])` equals `{ 'home-today-this-mac-dark-1440x900': [] }`; the list for `look-agents-this-mac-light-1440x900` has 10 lines and contains the `MSG_SEND` line as it stands (`` `session: contrast 3.54 at ${MSG_SEND}` `` on the marks branch); the list for `look-dialogs-guest-light-1000x700` has 2, one at `DECK_PREV` and one at `FILTERS`; `expectedOf(['look-attic-this-mac-dark-1440x900'])` throws `TODAY has no list for look-attic-this-mac-dark-1440x900`.
- [ ] **Step 3: Run** `npx vitest run test/look-proof-live.test.ts > "$TMPDIR/kd-t1.txt" 2>&1` (only the fast blocks run). Expected: FAIL. The gate test's diff shows every line still in `TODAY` (92 in 20 ids on the marks branch; if the diff is cut, `console.log` the object once). A line that is not a contrast line at one of the six `at` paths Step 2 pins is not moved: stop and report it to the coordinator by case, combination and line. The other new tests fail on `KEPT_DIMS is not defined`.
- [ ] **Step 4: Implement.** Build `KEPT_DIMS` with `listsOf` from the same named constants: `answered row` takes the `ASK_META` lines of `AGENTS_ASKS_DARK` and `AGENTS_ASKS_LIGHT` (owner's views); `disabled control` takes the `MSG_SEND` line (owner's views, light), `REVIEW` (every view) and the `FILTERS` lines (owner's light 1440x900, guest's light at both sizes). `TODAY`'s `look-agents` and `look-dialogs` lists become empty. Each constant's comment moves with it and names no later step. `proveCase` uses `expectedOf` wherever it used `today` (the comparison, `failing`, the folder list); `todayOf` and its test stay. The header paragraph says `TODAY` is empty since this step and `KEPT_DIMS` lists, by kind, what stays faint on purpose; its exception sentence becomes: a case may list an exception only for "a pair of colours the owner approved, or a kept dim (`KEPT_DIMS`)". Set the two README counts to 0.
- [ ] **Step 5: Run** the Step 3 command, then `npm run typecheck > "$TMPDIR/kd-t1-tsc.txt" 2>&1`. Expected: PASS; exit 0.
- [ ] **Step 6: Commit** `look: the dims kept on purpose leave TODAY for a named list`.

---

### Task 2: case exceptions and the README

Carries out the reasons, the README and the WCAG check.

**Files:**
- Modify: `scripts/look-proof/cases/look-agents.json`: the `.nrow.answered .project-disc` reasons in `exceptions.contrast` and `exceptions.colours`.
- Modify: `scripts/look-proof/README.md`: part `## What each case fails on look/1` (its exception sentence and "every list is empty before `look/1` reaches the default branch"); parts `### look-agents` and `### look-dialogs`; a new part `## Dims kept on purpose` just before `## What only a person can check`; one new last item in that part and its count word.
- Modify: `test/look-proof-live.test.ts`: `describe('README')`, `describe('KEPT_DIMS')`.

**Interfaces:**
- Consumes from Task 1: `KEPT_DIMS`, `KEPT_DIM_KINDS`, the six reasons.
- Produces: a kept-dim exception reason starts `A kept dim (<kind>): `; the README part holds one line per kind, `- **<kind>**, <n> lines: <reason>` or `- **<kind>**, no line: <reason>`, `<n>` as Task 1's `count` gives it.

- [ ] **Step 1: Write the failing tests.**
  - In `describe('KEPT_DIMS')`, `it('no case exception promises a later step')`: no `reason` of any `exceptions` list (`contrast`, `clip`, `overlap`, `colours`, `cvd`) of any case in `LOADED` matches `/later step|last step|leaves? in look\/1-|until the proof tool/i`. On the marks branch, `grep -nE 'last step|later step|leaves? in look/1-' scripts/look-proof/cases/*.json` prints 6: 2 in `look-agents`, 4 in `look-plans`, which the plan picture deletes.
  - `it('ties each kept-dim exception to a kind')`: each reason starting `A kept dim` matches `/^A kept dim \(([^)]+)\): /` with a kind in `KEPT_DIM_KINDS`, and the list of `[case, check, selector, kind]` equals `[['look-agents', 'contrast', '.nrow.answered .project-disc', 'answered row'], ['look-agents', 'colours', '.nrow.answered .project-disc', 'answered row']]`. If another case already holds a kept-dim reason, stop and report it.
  - In `describe('README')`, `it('lists each kind of kept dim with its reason and its count of lines')`: the part from `## Dims kept on purpose` to the next `\n## `, white space folded, holds each kind's line, `.nrow.answered .project-disc`, `https://www.w3.org/TR/WCAG22/#contrast-minimum` and `part of an inactive user interface component`; neither `README` nor the live test's header comment (its source before the first `import`) matches `/proof tool's last step|named later step/`.
  - The first test in `describe('README')` counts the items of `## What only a person can check` (N: sixteen on the marks branch, one more after forced colours). It becomes `numbers <N+1 in words> things only a person can check, and says <N+1 in words>`, with numbers and word for N+1, and checks that item N+1 contains `kept dim` and `both themes`.
- [ ] **Step 2: Run** `npx vitest run test/look-proof-live.test.ts > "$TMPDIR/kd-t2.txt" 2>&1`. Expected: FAIL on those four tests.
- [ ] **Step 3: Implement.**
  - Fetch https://www.w3.org/TR/WCAG22/#contrast-minimum once and check that the Incidental exception still holds the quoted words; if not, stop and report.
  - The two disc reasons: `A kept dim (answered row): an answered row is drawn at .7 opacity, which takes its disc under 3 to 1 and its letter under 4.5 to 1. The owner sees it with the pictures and can ask for it to lose its dim.` (contrast); the colours one ends `which blends its disc's fill with the row under it.` and the same last sentence.
  - `## What each case fails on look/1`: an exception is "a pair of colours the owner approved, or a kept dim (see Dims kept on purpose)"; every `TODAY` list is empty since this step, and a test holds it.
  - `### look-agents`, `### look-dialogs`: the bullets on the answered asks, Send, `Back` and the filters say they are kept dims, listed in `KEPT_DIMS`; the `Contrast and colours, a kept dim` bullet and the two "under the kept dim, for a later step" sentences lose their later step. In look-agents' "Gone with the depth step", the clause "still fail with other ratios, for later steps" names the answered asks' chips, times and dismiss button as kept dims instead. The other "Gone with ..." paragraphs stay.
  - `## Dims kept on purpose`: what a kept dim is, and that the live test fails on a kept line that is gone; the six kind lines; then that an answered row's disc is not measured, by its two case exceptions (`.nrow.answered .project-disc`, contrast and colours); the WCAG paragraph of Global Constraints; the owner sees one picture of each kind at the final gate and can ask for any dim to go.
  - Item N+1, **Each kind of kept dim**: one picture of each kind in both themes, copied by hand from a run's pictures where a case shows it (an answered ask in `look-agents` `home`, `Back` in `look-dialogs` `review`), taken by hand for the rest.
- [ ] **Step 4: Run** the Step 2 command, then `npx vitest run --maxWorkers=2 test/look-proof-cases.test.ts test/look-proof-findings.test.ts > "$TMPDIR/kd-t2b.txt" 2>&1`. Expected: PASS.
- [ ] **Step 5: Commit** `look: the proof README lists the kept dims, and no exception names a later step`.

---

### Task 3: the listing of tests by surface, the fast pass, the hand-off

Carries out the listing and hands the one full run to the coordinator.

**Files:**
- Modify, as the command writes it: `design/one-at-a-time/tests-by-surface.md`.

**Interfaces:**
- Consumes: Tasks 1 and 2; `test/look-docs.test.ts`.
- Produces: the head the full run proves.

- [ ] **Step 1: Write the listing.** `node scripts/look-proof/proof.mjs surfaces --write > "$TMPDIR/kd-t3-surf.txt" 2>&1`, then `git diff --stat design/one-at-a-time/tests-by-surface.md`. Expected: the last pieces' tests listed under their surfaces; if the file does not change, the pull request text says so.
- [ ] **Step 2: Run the fast pass.** `npx vitest run --maxWorkers=2 test/look-proof-live.test.ts test/look-proof-surfaces.test.ts test/look-proof-cases.test.ts test/look-proof-findings.test.ts test/look-proof-cli.test.ts test/look-docs.test.ts test/look-marks.test.ts > "$TMPDIR/kd-t3.txt" 2>&1`, then `npm run typecheck > "$TMPDIR/kd-t3-tsc.txt" 2>&1`, then `git diff --stat origin/look/1 -- public/`. Expected: PASS; exit 0; no output.
- [ ] **Step 3: Commit** `look: the tests by surface name the last pieces' tests`, only if the file changed.
- [ ] **Step 4: Hand off.** Stop and report the head. The coordinator makes the plain full run, `npm run test:look-proof`, once. Expected: every `proves <case> in <view>` passes. A kept line gone or a new line is reported, never recorded.

The pull request text holds the six kinds with reasons and counts; the WCAG sentence, link and what it covers; `TODAY` empty and pinned; the reworded exceptions; who made the full run and on which commit. No pictures: the by-eye item asks for them at the final gate.

---

## What this pull request needs from the others

- Merged into `look/1` first: marks (the source constants and the two disc exceptions), the plan picture (its `look-plans` exceptions gone; any kept ratio changed in place), forced colours (`--forced`, one more by-eye item) and docs (`test/look-docs.test.ts`).
- From the coordinator: the one full run after the review's fixes, and a ruling on any line Task 1 Step 3 reports.

## Rulings made in this plan (the coordinator or the owner can change any)

1. Ruling: `TODAY` and `todayOf` stay, every list empty, pinned by the gate test - the final gate names `TODAY`, and deleting it rewrites every case comment for nothing - cost if wrong: an empty map a later release deletes. (our call)
2. Ruling: `KEPT_DIMS` holds all six kinds, line-less ones with `at: []` - each kind keeps one reason, in code and README - cost if wrong: four empty entries. (our call)
3. Ruling: only contrast lines may be kept, each at a path its kind names, every path still found - a dim fades text; any other line is a defect - cost if wrong: a kept dim that also fails a mark needs a ruling. (our call)
4. Ruling: the four folds are one kind, `folded section` - the ruling lists them together, for one purpose - cost if wrong: one kind split in two. (the decisions say)
5. Ruling: the answered row's disc keeps its `contrast` and `colours` exceptions, reworded `A kept dim (answered row): ...`, tied to a kind by a test and named in the README's kept-dims part - turning them into lines needs live runs for values no plan can pin - cost if wrong: that disc stays unmeasured, which the README says. (our call)
6. Ruling: the "Gone with ..." paragraphs stay as history, except the depth clause that names lines still present - cost if wrong: a reader takes history as a promise. (our call)
7. Ruling: no builder live run or picture pass, and no pictures in the pull request; the coordinator's plain full run is the only live run - nothing the pages draw changes, this piece edits `TODAY` by moving lines, not from a run, and the full run keeps no pictures - cost if wrong: one picture pass of `look-agents` and `look-dialogs`, a second live run. (our call)
8. Ruling: the Settings-open dim (.32), the sidebar close hover (.65) and `.mac-stale` (.5) are not kinds - no case finds a line under them and the ruling leaves them out - cost if wrong: the builder stops and the coordinator rules. (the decisions say)
9. Ruling: the WCAG text covers `disabled control` only - all three controls are set `disabled` - cost if wrong: none; the other five stay the owner's choice. (our call)

Findings not taken: none. The first finding took its first fix (no pictures here); the fourth checks the header comment, not the whole test source, whose own regex would match itself.

## Self-review notes

- Coverage: `TODAY` empty and the kept list (Task 1); exceptions, README, by-eye item, WCAG (Task 2); listing and hand-off (Task 3).
- Every failing test is new except the by-eye count test, found by place.
- `KEPT_DIMS`, `KEPT_DIM_KINDS`, `KeptDim`, `keptOf`, `expectedOf`, `count` read the same in all tasks.
- Counts (92, 76, 16, 72, 20, 10, 2) and the 3.54 ratio are the marks branch's; each step that pins one reads it first.
