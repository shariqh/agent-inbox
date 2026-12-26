# Look release 1: the plan picture (plan states in step order, bars and step marks) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

Workers do not run the `unslop-code` skill; the coordinator runs it once over the branch before the pull request. Every commit subject starts with `look:` and carries no issue number. The pull request text names issue 818.

**Goal:** One pull request, `look/1-plan-picture` into `look/1`, that names every plan step's state in step order on all four bars (not needed and missing included), then draws the six states as the design's marks: segments on the Plans, Plans in progress, Find and session card bars, 16 px step marks on the plan page and on every Plan flow node, and the red word "Missing", with `--app-border-strong` deleted.

**Architecture:** Steps 25 (`look/1-plan-data`, Tasks 1 to 5) and 26 (`look/1-plan-marks`, Tasks 6 to 11) of the release 1 build decisions, in one pull request. Step 25 changes data only (`public/lanes.js`, `public/find.js`, `public/sessions.js`, `public/agents-home.js`) plus the CSS selectors that follow it; step 26 changes the step mark (`public/app.js`) and the CSS. Styles are pinned as text through `test/look-css.ts` in a new `test/look-plan-picture.test.ts`. Line numbers are those of `look/1-controls` as built (its nine code tasks); the marks pull request (steps 23 and 24) lands first and moves some, so find each edit by its selector or function name.

**Tech Stack:** plain CSS custom properties, ES modules in `public/` with `.d.ts` files, JSON, Vitest 4 with jsdom (`npx vitest run <file>`), `tsc --noEmit` (`npm run typecheck`), the proof tool in `scripts/look-proof/` (Node 24, headless Chrome).

**Spec:** `docs/superpowers/specs/2026-12-23-one-at-a-time-design.md`, section 5 (Look: "Plan progress", the colour table) and sections 7 and 9; exact values come from sections 1.4 and 4.8 of the look specification the design points to (`design/one-at-a-time/spec.md` once the docs step copies it). Global Constraints copies every value a builder needs.

Rulings carried out: M14, M15, M16, M17, M18, M19, M20, M21, M26 (reuse), M30, M32, M33 (already done; checked), K43 (the last use), P5 (no new pair), P13, P14, and the coordinator's C6, C8, C9, C11, C14, C15, C18, C19, C20, C21 and C22.

## Global Constraints

From the design: section 5's "Plan progress" puts a plan's steps in step order everywhere, one look per state; its colour table gives pink to "needs you", green to done, red to "a missing plan step (ring, dot row, its word)" and failures; section 3 asks text 4.5 to 1 and marks 3 to 1 in both themes; section 9 has a missing step "say 'Missing' in red" in release 1, the other words in release 7.

From the look specification, 1.4 (segments) and 4.8 (step marks), as the release 1 build decisions copy them:

| State | `data-state` | Segment (M19) | Step mark, 16 px (M20) |
|---|---|---|---|
| done | `done` | solid `--app-success` | solid `--app-success`, a 10 px tick in `--app-surface` (`OK_TICK_SVG`) |
| partly done | `progress` | `--app-partly` stripes, 1.5 px `--app-success` ring | `--app-half`, 1.5 px `--app-success` ring |
| needs you | `needs` | `--app-accent-mark` with one `--app-needs-dot` per segment or run | `--app-accent-mark`, 4 px `--app-accent-soft` halo |
| to do | `todo` | 1.5 px `--app-edge` ring | 1.5 px `--app-edge` ring |
| another's ask | `others` | as to do (M14) | as to do |
| not needed | `na` | `--app-na-line` | 1.5 px `--app-edge` ring |
| missing | `missing` | 1.5 px `--app-danger` ring with `--app-missing-dots` | 1.5 px `--app-danger` ring holding `--app-missing-dots` |

- Segments: corner `--radius-seg` (3 px) in step mode; a grown run repeats stripes and dots but draws one needs dot (the token is `center / 100% 100% no-repeat`, so one per element).
- Bars keep today's size and place (M18): Plans 8 px (`.plan-bar`, `PLAN_BAR_STEPS = 24`; 64 px wide with no gaps in the narrow container), Find 8 px by 96 px (`.find-extra .plan-bar`, `--find-bar`, `BAR_STEPS = 12`), Plans in progress 6 px (`.pl-bar`, `PLANS_LANE_STEPS = 10`), session card 6 px by 74 px (`.sc-bar`, new `SESSION_BAR_STEPS = 12`). A bar in step mode never draws more than its `maxPerStep` segments.
- The words: "In progress", "Not applicable" and "Missing" stay (M15). `planBarLabel` adds "N missing" after "in progress", and leaves not-needed steps out of the total.
- Drawn tokens, already in the light `:root` block and right in dark too, because `data-theme` sits on the same root element:
  - `--app-needs-dot: radial-gradient(circle, var(--app-surface) 1.7px, transparent 1.8px) center / 100% 100% no-repeat`
  - `--app-partly: repeating-linear-gradient(135deg, var(--app-success) 0 3px, color-mix(in srgb, var(--app-success) 22%, var(--app-surface)) 3px 6px)`
  - `--app-half: linear-gradient(90deg, var(--app-success) 50%, transparent 50%)`
  - `--app-missing-dots: radial-gradient(circle, var(--app-danger) 1.1px, transparent 1.2px) 0 50% / 4px 4px repeat-x`
  - `--app-na-line: linear-gradient(var(--app-edge), var(--app-edge)) center / 100% 1.5px no-repeat`
  - `--radius-seg: 3px`; `* { box-sizing: border-box; }`, so a ring sits inside the box.

Token values (light / dark), all already in `public/style.css`; no colour literal enters a rule, and no token value changes:

| Token | Light | Dark |
|---|---|---|
| `--app-bg` (page) / `--app-surface` (card) / `--app-inset` | #efefef / #ffffff / #f2f2f2 | #0a0a0a / #1a1a1a / #2a2a2a |
| `--app-border` (hairline) / `--app-edge` | #e4e4e4 / #858585 | #2a2a2a / #77777a |
| `--app-row-selected` / `--app-row-hover` | #ffffff / #f8f8f8 | #2a2a2a / #1a1a1a |
| `--app-text` / `--app-muted` / `--app-text-soft` | #1b1b1b / #525252 / #676767 | #f1f1f1 / #b4b4b4 / #989898 |
| `--app-accent-mark` / `--app-accent-soft` | #d0507f / #fcdfe9 | #eb84bb / #4f253c |
| `--app-success` / `--app-success-soft` | #4d9351 / #dbf3db | #7bc27e / #1b381c |
| `--app-danger` | #a91610 | #f55f5e |
| `--fs-meta` / `--fs-title` / `--sp-1` / `--sp-2` | 13px / 17px / 4px / 8px | same |

House rules: no new `@media` block (`test/shell.test.ts`); no new size, spacing or corner name (a margin, padding or gap is 0, 1px or a spacing token: 4, 6, 8, 10, 12, 14, 16, 18, 22, 24, 32; a corner is a token, 50% or 0); no pending-light exception (C6); no new `TODAY` line (P13). A commit that changes which rules read pink, green or red regenerates the allow tables: `LOOK_ALLOW_WRITE=1 npx vitest run test/look-green.test.ts -t "allow tables"`. Grep `design/look-tokens.json` for every value a task changes.

## Review Focus

1. A plan whose every step is not needed keeps an empty track and says "No steps to count", not a row of grey lines (Task 1, `planSegments` and `test/dom/ux-plans.test.ts`).
2. A long plan with many not-needed steps and few counted ones stays in step mode, and still draws at most `maxPerStep` segments: a ringed segment cannot be narrower than its two borders, so extra not-needed segments would push the bar past its box (Task 1, `planSegments` with 20 not-needed steps).
3. An archived plan read from an older server, whose progress has no `missing` key, draws no `NaN` segment and no negative to do in Find (Task 2).
4. A session card whose plan has 13 steps draws runs, not 13 slivers in 74 px (Task 3).
5. Plan flow on an archived plan marks a blocked step as to do, never as needs you, and the owner's page marks a step someone else sees to as theirs (`others`) (Task 7).

## File Structure

Data: `public/lanes.js`, `lanes.d.ts` (Task 1), `public/find.js` (2), `public/sessions.js`, `sessions.d.ts`, `agents-home.js` (3); `public/plans-lane.js` already reads `.states` (52) and sets `data-state` (203), so only its test moves. Marks: `public/app.js` (6, 7). Looks: `public/style.css` (3, 4, 8, 9) and the new `test/look-plan-picture.test.ts` (4). Tokens: `design/look-tokens.json` (8). Proof: the ten cases' allow tables (3, 8, 9), `look-plans.json` and its README part (10), the live test, README counts and `design/one-at-a-time/tests-by-surface.md` as the run shows (11).

**Every use on `look/1-controls`** (grep of `public`, `test`, `scripts`, `design`; lines, not files). Each task re-runs its grep first, since the marks pull request moves some counts.

| Name | Uses | What the decisions miss |
|---|---|---|
| `planStepStates` | 22 (app.js 2, find.js 2, lanes 2, plans-lane 3, look-proof-cases 3, plans-bars 10) | `plans-lane.d.ts` follows `StepState`; plans-bars 26-32 and 185 (Task 1) |
| `planSegments` | 14 | none |
| `planBarLabel` | 17 | Find's own counts object (find.js 97) |
| `planBar(` | 10 | none; it keeps its shape (M16) |
| `stepMark` | 2 (definition 11041, call 11669) | Plan flow, the second caller (M32) |
| `data-seg` | 34 (style.css 6, agents-home 1, ux-plans 1, look-green 2, look-ink 2, case allow tables 20, colour-moves 2) | look-green 92 and `GREEN_MARKS`, look-ink 107-108, the case files, the colour-moves list (kept as a record) |
| `data-state` | 13 in style.css, 2 in app.js; others are the hub strip's own | none for the bars; the step mark gains it (ruling 8) |
| `--app-border-strong` | 10 (alias 178, `.rail-dot.all` 688, segment 3980, look-tokens.json 1, ux-plans 2, look-controls 1, look-depth 1, look-tokens 2) | ux-plans 1473, 1477; look-depth 110 (`BORDER_STRONG_LEFT`); look-controls 93 (a not-match that stays true) |
| `.plan-seg` | 23 | the narrow container's `.plan-seg { border-radius: 0 }` (4044), outranked by the new `:is()` rule (Task 8) |
| `.pl-bar` | 40 | the green base at 2031 and the rules at 3987-3990 that a `rule()` pin would read (Task 8) |
| `.sc-bar` | 36 | 2693-2694 (overridden today; Task 3) and 3986, the last `.sc-bar` rule (Task 8) |
| `.step-mark` | 8 (style.css 2, app.js 1, ux-plans 5) | 4002's `display: inline-block` would beat the new mark (Task 9) |
| `.row-glyph` | 36 (style.css 14, app.js 4, tests 11, look-plans see steps 7) | 4016 keeps `.row-glyph.step-done`, so Task 9 tests deletions one by one; the `td.row-glyph.<status>` classes the case sees stay |
| `.mission-node.mission-*` | 25 | issue-attention 231 queries the class, which stays; only the edges go. look-depth, look-controls and look-corners read the base `.mission-node`, untouched |
| `*_BAR_STEPS` | 4 | the session card has none yet (Task 3) |
| state classes `.missing`, `.step-<state>` | style.css 631, 4003-4007, 4016 | 631 and 4003-4007 go (Task 9), 4016 stays |

---

### Task 1: States in step order: not needed and missing (T25.1)

Step 25; M14, M15.

**Files:**
- Modify: `public/lanes.js:150-206` (`planStepStates`, `planSegments`, `planBarLabel`)
- Modify: `public/lanes.d.ts:68-82` (`StepState`, `StepCounts`)
- Test: `test/plans-bars.test.ts`: the case at 26-32 is rewritten (below); the `counts` `toEqual` at 185 gains `na: 0, missing: 0`; the 4-key and 5-key `planBarLabel` objects at 82-85 and 197-198 gain `na: 0, missing: 0` (tsc reads `test/`, and the two keys are required); new cases.
- Test: `test/dom/ux-plans.test.ts:102-137` (the one-line plan), `test/dom/plans-lane.test.ts:99-101`

**Interfaces:**
- Consumes: `isBlockedRowAttention`, `countsForReader` (already imported in lanes.js).
- Produces:
  - `type StepState = 'done' | 'progress' | 'needs' | 'todo' | 'others' | 'na' | 'missing'`
  - `interface StepCounts { done: number; progress: number; needs: number; todo: number; na: number; missing: number; others?: number }`
  - `planStepStates(plan, nowMs, viewer?) => { states: StepState[]; counts: StepCounts; waitingOn?: Array<string | null> }`. Every row is in `states`, in step order. `counts` always holds the six keys, plus `others` only when one exists. `waitingOn` is there only when it is not empty.
  - `planSegments(states, maxPerStep) => { runs: boolean; segments: Array<{ state: StepState; grow: number }> }`. Only states other than `na` count against `maxPerStep` (M14). Four cases, in this order:
    1. No state other than `na`: `{ runs: false, segments: [] }`.
    2. More counted states than `maxPerStep`: runs over every state, `na` included, each stretch of equal states one run (today's runs code).
    3. Counted states fit and every state fits (`states.length <= maxPerStep`): one segment per state, `na` in place.
    4. Counted states fit but not every state: step mode, one segment per counted state, and the `na` states are not drawn. A ringed segment cannot be narrower than its two borders, so a step-mode bar never draws more than `maxPerStep` segments (ruling 15).
  - `planBarLabel(counts, names?) => string`. Total: done + progress + needs + todo + missing + others. Parts in order: "N of T steps done", "N needs you" or "N need you", "N waiting on X", "N in progress", "N missing"; "No steps to count" when the total is 0. It reads `counts.missing ?? 0`, as it reads `others`, so Find's label stays right before Task 2 gives Find's counts the key.

The cases a test pins (`planStepStates`, owner reader unless named):

| Row | Plan | State | Counted in total |
|---|---|---|---|
| `done` | active | `done` | yes |
| `partial` | active | `progress` | yes |
| `missing` | active or archived | `missing` | yes |
| `na` | active or archived | `na` | no (`counts.na`) |
| `tracked` | active | `todo` | yes |
| `blocked`, asking, the reader's | active | `needs` | yes |
| `blocked`, asking, another's (guest reader, `action_owner: 'approval'`, no person) | active | `others`, `waitingOn: [null]` | yes |
| `blocked`, answered, set aside, pinned or handled | active | `todo` | yes (today's case at 34-43, unchanged) |
| `blocked`, asking | archived | `todo` | yes |

- [ ] **Step 1: Write the failing tests** in `test/plans-bars.test.ts`, with the file's own `plan`, `row` and `ask` helpers (`ask` is a factory: `ask()`).

The case at 26-32 is rewritten, because its name and both its expectations say the opposite of M14:

```ts
it('keeps step order with not needed in place (uncounted), missing as its own state, in the one vocabulary', () => {
  const { states, counts } = planStepStates(plan('p', [
    row('done'), row('na'), row('partial'), ask(), row('tracked'), row('missing'),
  ]), NOW)
  expect(states).toEqual(['done', 'na', 'progress', 'needs', 'todo', 'missing'])
  expect(counts).toEqual({ done: 1, progress: 1, needs: 1, todo: 1, na: 1, missing: 1 })
})
```

At 185, `expect(counts).toEqual({ done: 1, progress: 0, needs: 1, todo: 1, na: 0, missing: 0, others: 2 })`. New cases:

```ts
it('keeps missing and not needed on an archived plan, and its blocked step is to do', () => {
  expect(planStepStates(plan('p', [row('missing'), row('na'), ask()], { status: 'archived' }), NOW).states).toEqual(['missing', 'na', 'todo'])
})
it('compares only counted steps with maxPerStep, and never draws more segments than it (M14)', () => {
  expect(planSegments(['na', 'done', 'na', 'todo'], 4)).toEqual({ runs: false, segments: [
    { state: 'na', grow: 1 }, { state: 'done', grow: 1 }, { state: 'na', grow: 1 }, { state: 'todo', grow: 1 }] })
  expect(planSegments(['na', 'done', 'na', 'todo'], 2)).toEqual({ runs: false, segments: [{ state: 'done', grow: 1 }, { state: 'todo', grow: 1 }] })
  expect(planSegments(['done', 'done', 'na', 'na', 'todo'], 2)).toEqual({ runs: true, segments: [
    { state: 'done', grow: 2 }, { state: 'na', grow: 2 }, { state: 'todo', grow: 1 }] })
  const many = planSegments([...Array(20).fill('na'), 'done', 'todo'] as StepState[], 12)
  expect(many).toEqual({ runs: false, segments: [{ state: 'done', grow: 1 }, { state: 'todo', grow: 1 }] })
})
it('draws nothing for a plan with no counted step', () => {
  expect(planSegments(['na', 'na'], 5)).toEqual({ runs: false, segments: [] })
  expect(planSegments([], 5)).toEqual({ runs: false, segments: [] })
})
it('says how many steps are missing, after in progress, and leaves not needed out (M15)', () => {
  expect(planBarLabel({ done: 3, progress: 1, needs: 1, todo: 1, na: 1, missing: 1 })).toBe('3 of 7 steps done, 1 needs you, 1 in progress, 1 missing')
  expect(planBarLabel({ done: 0, progress: 0, needs: 0, todo: 0, na: 0, missing: 2 })).toBe('0 of 2 steps done, 2 missing')
  expect(planBarLabel({ done: 1, progress: 0, needs: 0, todo: 0, na: 0, missing: 1, others: 1 }, ['Friend'])).toBe('1 of 3 steps done, 1 waiting on Friend, 1 missing')
  expect(planBarLabel({ done: 0, progress: 0, needs: 0, todo: 0, na: 2, missing: 0 })).toBe('No steps to count')
})
```

In `test/dom/ux-plans.test.ts:117-119`, the plan with three done steps, an ask, one partial, one tracked, one missing and one not-needed step now expects:

```ts
expect(bar.getAttribute('aria-label')).toBe('3 of 7 steps done, 1 needs you, 1 in progress, 1 missing')
expect([...bar.children].map((seg) => (seg as HTMLElement).dataset['state']))
  .toEqual(['done', 'done', 'done', 'needs', 'progress', 'todo', 'missing', 'na'])
```

`test/dom/ux-plans.test.ts:139-147` (a plan of one not-needed step) stays exactly as it is: no children, "No steps to count". In `test/dom/plans-lane.test.ts:100` the plan `['done', 'done', 'missing', ASK]` now expects `['done', 'done', 'missing', 'needs']`.

- [ ] **Step 2: Run them and see them fail.** `npx vitest run test/plans-bars.test.ts test/dom/ux-plans.test.ts test/dom/plans-lane.test.ts --maxWorkers=2 > "$TMPDIR/pp-t1-red.txt" 2>&1`. Expected: FAIL. The rewritten and new cases fail on `states` (na is skipped, missing reads `todo`) and on the count keys, the label fails on "1 missing", and the `planSegments` cases fail on `runs` (today 4 states in 2 places are runs).
- [ ] **Step 3: Implement** the three functions and the two types as the Interfaces block gives them. `planStepStates` maps `na` to `na` and `missing` to `missing` before the asking test, so neither is ever `needs`. Start `counts` as `{ done: 0, progress: 0, needs: 0, todo: 0, na: 0, missing: 0 }`. Update the comment above `planStepStates` to name the seven states.
- [ ] **Step 4: Run them and see them pass,** with the files that read these functions: `npx vitest run test/plans-bars.test.ts test/plans-lane.test.ts test/dom/ux-plans.test.ts test/dom/plans-lane.test.ts test/look-proof-cases.test.ts test/find.test.ts --maxWorkers=2 > "$TMPDIR/pp-t1.txt" 2>&1`, then `npm run typecheck > "$TMPDIR/pp-t1-tsc.txt" 2>&1`. Expected: PASS, and tsc exits 0. `test/find.test.ts` stays green, because its plans hold no `na` or `missing` row.
- [ ] **Step 5: Commit** `look: plan states keep not needed and missing steps in step order`.

---

### Task 2: Find's bar: missing, and the archived counts (T25.2)

Step 25; M17.

**Files:**
- Modify: `public/find.js:81-101` (`planExtra`)
- Test: `test/find.test.ts:112-118`, `test/dom/ux-find.test.ts:295`

**Interfaces:**
- Consumes: Task 1's `planStepStates`, `planSegments`, `planBarLabel` and `StepCounts`.
- Produces: `planExtra(plan, { nowMs, fromCounts, viewer, nameOf }) => { kind: 'bar', runs, segments, label }`, unchanged in shape.
  - With steps loaded, `counts` is `read.counts`; Find stops recounting.
  - With `fromCounts`, the runs are, in order: done, progress (`progress.partial`), missing (`progress.missing ?? 0`), then todo, which is `max(0, countable - done - partial - missing)`. No `na` is drawn (M17). `counts` holds the six keys, with `na: progress.na ?? 0` (the server's `computeProgress` sends `na` and `missing`; an older one may not), which the label leaves out.

- [ ] **Step 1: Write the failing tests** in `test/find.test.ts`, inside `describe('findRow')` beside 'draws an archived plan whose steps are not loaded' (112), using the file's `plan`, `archived` and `findRow`; the `extra` helper at 93 is local to its own `it`, so these cases call `findRow(...).extra`:

```ts
it('draws an archived plan from its counts in the order done, in progress, missing, to do (M17)', () => {
  const bar = findRow({ ...archived, progress: { done: 20, partial: 3, missing: 2, countable: 30 } }, { nowMs: NOW, archived: true, fromCounts: true }).extra as any
  expect(bar.runs).toBe(true)
  expect(bar.segments).toEqual([{ state: 'done', grow: 20 }, { state: 'progress', grow: 3 }, { state: 'missing', grow: 2 }, { state: 'todo', grow: 5 }])
  expect(bar.label).toBe('20 of 30 steps done, 3 in progress, 2 missing')
})
it('reads counts from an older server with no missing key', () => {
  const bar = findRow({ ...archived, progress: { done: 1, partial: 0, countable: 2 } }, { nowMs: NOW, archived: true, fromCounts: true }).extra as any
  expect(bar.segments).toEqual([{ state: 'done', grow: 1 }, { state: 'todo', grow: 1 }])
  expect(bar.label).toBe('1 of 2 steps done')
})
it('draws an active plan’s missing and not-needed steps in step order', () => {
  const bar = findRow(plan('p3', { rows: [{ status: 'done' }, { status: 'na' }, { status: 'missing' }] }), { nowMs: NOW }).extra as any
  expect(bar.segments.map((s: Rec) => s.state)).toEqual(['done', 'na', 'missing'])
  expect(bar.label).toBe('1 of 2 steps done, 1 missing')
})
```

`test/dom/ux-find.test.ts:295` keeps '1 of 2 steps done, 1 in progress'. The 20, 3, 30 case at 115-117 keeps `[done 20, progress 3, todo 7]`.

- [ ] **Step 2: Run them and see them fail.** `npx vitest run test/find.test.ts > "$TMPDIR/pp-t2-red.txt" 2>&1`. Expected: FAIL. The first case has no `missing` run, and the third has no "1 missing" part.
- [ ] **Step 3: Implement** as the Interfaces block says.
- [ ] **Step 4: Run them and see them pass.** `npx vitest run test/find.test.ts test/dom/ux-find.test.ts --maxWorkers=2 > "$TMPDIR/pp-t2.txt" 2>&1`. Expected: PASS.
- [ ] **Step 5: Commit** `look: Find draws missing steps, and an archived plan's counts in their order`.

---

### Task 3: The session card's bar in step order, named by `data-state` (T25.3)

Step 25; M16, M30.

**Files:**
- Modify: `public/sessions.js:15` (import) and `:357` (`card.plan`); `public/sessions.d.ts:2` (add `StepState` to the `./lanes.js` type import) and `:34`
- Modify: `public/agents-home.js:22` (the `./lanes.js` import, `pinLaneOrder, tracePath`; find it by its text, since the marks pull request edits this file) and `:478-496` (the `.sc-bar`)
- Modify: `public/style.css`: delete `.sc-bar [data-seg="done"]` and `.sc-bar [data-seg="waiting"]` (2693-2694, overridden today by the later state rules); in the four state rules that name `data-seg` (3980, 3981, 3982, 3985), each selector becomes `:is(.plan-seg, .pl-bar > i, .sc-bar > span)[data-state="<state>"]`, dropping its `.sc-bar [data-seg="…"]` part
- Test: `test/sessions.test.ts:140-155`, `test/dom/dashboard-cards.test.ts:104-125`, `test/look-ink.test.ts:106-109`, `test/look-green.test.ts:92-95` and `GREEN_MARKS`, `test/dom/ux-plans.test.ts:1477`
- Regenerated: the allow tables in all ten `scripts/look-proof/cases/*.json`

**Interfaces:**
- Consumes: Task 1's `planStepStates`, `planSegments`, `StepState`.
- Produces:
  - `card.plan` is `(PlanBar & { states: StepState[] }) | null`, with `states` set to `planStepStates(plan, nowMs, viewer).states`. `planBar(...)` and its `segments` stay, for the aria text and `plans-lane.js:50`.
  - `SESSION_BAR_STEPS = 12` in agents-home.js. The bar's children are `<span data-state="…">`, one per segment of `planSegments(card.plan.states, SESSION_BAR_STEPS)`; `style.flexGrow` is `String(grow)` on every segment, as today (no rule gives `.sc-bar > span` a flex basis until Task 8, and a span with no grow would be 0 px wide in between). `.sc-bar` toggles `runs`. The aria-label text is unchanged.
  - CSS selectors from here on: `:is(.plan-seg, .pl-bar > i, .sc-bar > span)[data-state="<state>"]`. No `data-seg` is left anywhere in `public/`.

- [ ] **Step 1: Write the failing tests.**

`test/sessions.test.ts`, a new case beside 'carries what the lanes showed':

```ts
it('gives a working card its plan’s steps in step order (M16)', () => {
  const board = { id: 'b2', project: 'alpha', stream: 'main', agent: 'copilot', title: 'Order', updated_at: at(1000),
    progress: { done: 1, partial: 1, missing: 1, countable: 4 },
    rows: [{ status: 'done' }, { status: 'partial' }, { status: 'missing' }, { status: 'na' }, { status: 'tracked' }] }
  const [work] = sessionCards({ activity: [row({ session: 'w', project: 'alpha', doing: 'Writing', last_call_at: at(1000) })], boards: [board as never], nowMs: NOW })
  expect(work!.plan!.states).toEqual(['done', 'progress', 'missing', 'na', 'todo'])
  expect(work!.plan).toMatchObject({ done: 1, countable: 4 })
})
```

`test/dom/dashboard-cards.test.ts`, in 'shows the joined plan on a working card':

```ts
const bar = card('mine')!.querySelector<HTMLElement>('.sc-bar')!
expect([...bar.children].map((el) => (el as HTMLElement).dataset['state'])).toEqual(['done', 'progress', 'missing', 'needs'])
expect(bar.querySelector('[data-seg]')).toBeNull()
expect(bar.classList.contains('runs')).toBe(false)
expect([...bar.children].map((el) => (el as HTMLElement).style.flexGrow)).toEqual(['1', '1', '1', '1'])
expect(bar.getAttribute('aria-label')).toBe('Cards plan: 1 done, 1 in progress, 1 waiting on you, 1 to do')
```

The same file gets a new case (Review Focus 4): a working card whose plan has 13 tracked rows has `.sc-bar.runs`, and its one child has `data-state="todo"` and `style.flexGrow === '13'`.

`test/look-ink.test.ts:107-108`, the exact selectors:

```ts
expect(rule(flat, ':is(.plan-seg, .pl-bar > i, .sc-bar > span)[data-state="needs"]')).toContain('background: var(--app-accent-mark);')
expect(rule(flat, ':is(.plan-seg, .pl-bar > i, .sc-bar > span)[data-state="others"]')).toContain('background: var(--app-border);')
```

`test/look-green.test.ts`: 'fills done session segments with the green mark' (92) becomes `expect(css).not.toMatch(/data-seg/)`. `GREEN_MARKS` loses `'.sc-bar [data-seg="done"]'`, because the rule at 2693 is deleted. `test/dom/ux-plans.test.ts:1477` becomes:

```ts
expect(slice).toMatch(/:is\(\.plan-seg, \.pl-bar > i, \.sc-bar > span\)\[data-state="done"\] \{ background: var\(--app-border-strong\)/)
```

- [ ] **Step 2: Run them and see them fail.** `npx vitest run test/sessions.test.ts test/dom/dashboard-cards.test.ts test/look-ink.test.ts test/look-green.test.ts test/dom/ux-plans.test.ts --maxWorkers=2 > "$TMPDIR/pp-t3-red.txt" 2>&1`. Expected: FAIL. `states` is undefined, the bar's children carry `data-seg`, and the selectors are not found.
- [ ] **Step 3: Implement** the data and the bar as the Interfaces block gives them. Then make the CSS edits in the Files list, changing no declaration. Regenerate the allow tables: `LOOK_ALLOW_WRITE=1 npx vitest run test/look-green.test.ts -t "allow tables" > "$TMPDIR/pp-t3-allow.txt" 2>&1`.
- [ ] **Step 4: Run them and see them pass,** with the case and type checks: `npx vitest run test/sessions.test.ts test/dom/dashboard-cards.test.ts test/look-ink.test.ts test/look-green.test.ts test/dom/ux-plans.test.ts test/look-proof-cases.test.ts test/dom/plans-lane.test.ts --maxWorkers=2 > "$TMPDIR/pp-t3.txt" 2>&1`, then `npm run typecheck > "$TMPDIR/pp-t3-tsc.txt" 2>&1`. Expected: PASS, and tsc exits 0. `git diff --stat scripts/look-proof/cases` shows ten case files.
- [ ] **Step 5: Commit** `look: the session card draws its plan in step order` (code, CSS, tests and the ten case files).

---

### Task 4: Not needed and missing join the to-do look (T25.4)

Step 25; M14 (drawn as to do until step 26).

**Files:**
- Modify: `public/style.css` 3983 (the `todo` rule's selector only; 3982 is needs)
- Create: `test/look-plan-picture.test.ts`

**Interfaces:**
- Consumes: Task 3's selectors.
- Produces: the to-do rule `:is(.plan-seg, .pl-bar > i, .sc-bar > span):is([data-state="todo"], [data-state="na"], [data-state="missing"]) { background: var(--app-border); }`. The `others` rule stays as Task 3 left it. Task 8 replaces this rule and deletes this task's test in the same commit (ruling 12).

- [ ] **Step 1: Write the failing test** in the new `test/look-plan-picture.test.ts`, which imports `readRepo`, `stripComments`, `topLevel` and `rule` from `./look-css.js`:

```ts
const css = stripComments(readRepo('public/style.css'))
const flat = topLevel(css)
const BAR = ':is(.plan-seg, .pl-bar > i, .sc-bar > span)'
describe('step 25: every state has a look (T25.4)', () => {
  it('draws not needed and missing as to do', () => {
    expect(rule(flat, `${BAR}:is([data-state="todo"], [data-state="na"], [data-state="missing"])`)).toBe('background: var(--app-border);')
  })
})
```

- [ ] **Step 2: Run it and see it fail.** `npx vitest run test/look-plan-picture.test.ts > "$TMPDIR/pp-t4-red.txt" 2>&1`. Expected: FAIL, because no rule has that selector.
- [ ] **Step 3: Implement** the selector change. No allow table changes, because `--app-border` belongs to no family.
- [ ] **Step 4: Run it and see it pass,** with the CSS pins: `npx vitest run test/look-plan-picture.test.ts test/dom/ux-plans.test.ts test/look-ink.test.ts test/look-shape.test.ts test/shell.test.ts --maxWorkers=2 > "$TMPDIR/pp-t4.txt" 2>&1`. Expected: PASS. The `todo` regex at `ux-plans.test.ts:1475` still matches.
- [ ] **Step 5: Commit** `look: not needed and missing steps take the to-do look`.

---

### Task 5: Step 25's proof (folded into Task 11)

Carries out step 25's proof; P13, P20, C11, C18, C21.

**Files:** none. Under C21 this task runs no command; Task 11's builder checks these against the same runs and reports them under "Step 25".

**Interfaces:**
- Consumes: Task 11's runs of `look-plans`, `look-find` and `look-agents`. Produces: the step 25 part of the report.

Step 25 owns no `TODAY` kind; Tasks 1 to 4 change order and segments, not looks, so no line should leave or arrive because of them.

- [ ] **Step 1: look-plans** (`plans`, `archived` pictures): for the owner the Spring plan's bar is done, progress, needs, missing, todo, na, needs, and says "1 of 6 steps done, 2 need you, 1 in progress, 1 missing". For the guest, each blocked step the guest does not see to is `others` (the approval step at least) and the label says "waiting on" instead.
- [ ] **Step 2: look-find** (`plan` picture): the one tracked step's bar is one to-do segment.
- [ ] **Step 3: look-agents** (`home` picture): the session cards show no plan bar (the case seeds no rows).
- [ ] **Step 4: Report** the three checks under "Step 25". Nothing to commit.

---

### Task 6: The drawn step mark and the word "Missing" (T26.1, the plan page)

Step 26; M20, M21, M26, M30.

**Files:**
- Modify: `public/app.js` 11036-11052 (`stepMark`), the step row (11649-11680; the `row-glyph` and `row-label` cells are at 11678-11679)
- Test: `test/dom/ux-plans.test.ts:379-427` ('step marks (D4)'), `:1646-1647`

**Interfaces:**
- Consumes: `OK_TICK_SVG` (app.js 118, M26), `esc`.
- Produces:
  - `stepMark(r, needs, archived, waitingOn = null) => { state: StepState; label: string }`. The glyph key goes. Missing now returns state `missing`; every other state and every label is as today.
  - `stepMarkHtml(mark) => string`, which gives `<span class="step-mark" data-state="${state}" role="img" aria-label="${label}" title="${label}">${state === 'done' ? OK_TICK_SVG : ''}</span>`, with the label escaped.
  - The row's glyph cell is `<td class="row-glyph ${r.status} step-${mark.state}">${stepMarkHtml(mark)}</td>`.
  - A missing row's label cell holds `${esc(r.label)}<span class="step-missing-word">Missing</span>` before the `row-label-who` part.

- [ ] **Step 1: Write the failing tests** in `test/dom/ux-plans.test.ts`. In 'marks each state…', `mark()` now returns `[el.dataset.state, el.querySelector('svg.ok-tick') !== null, aria-label, title === aria-label]`:

```ts
expect(mark('Done')).toEqual(['done', true, 'Done', true])
expect(mark('Going')).toEqual(['progress', false, 'In progress', true])
expect(mark('Waits')).toEqual(['needs', false, 'Needs you', true])
expect(mark('Answered')).toEqual(['todo', false, 'Answered, waiting for the agent · not yet delivered', true])
expect(mark('Snoozed')).toEqual(['todo', false, `Set aside until ${new Date(until).toLocaleString()}`, true])
expect(mark('Pinned')).toEqual(['todo', false, 'Pinned for later', true])
expect(mark('Missing')).toEqual(['missing', false, 'Missing', true])
expect(mark('Tracked')).toEqual(['todo', false, 'To do', true])
for (const label of ['Done', 'Going', 'Waits', 'Missing', 'Tracked']) expect(stepRow(rowOf(label).id)!.querySelector('.step-mark')!.textContent, label).toBe('')
expect(stepRow(rowOf('Missing').id)!.querySelector('.row-label .step-missing-word')?.textContent).toBe('Missing')
expect(stepRow(rowOf('Missing').id)!.querySelector('td.row-glyph')!.classList.contains('step-missing')).toBe(true)
expect(document.querySelectorAll('#boards .step-missing-word')).toHaveLength(1)
```

In 'an archived plan's blocked step takes the to-do mark': `[mark.dataset.state, mark.getAttribute('aria-label')]` equals `['todo', 'To do']`. At 1646-1647 the exact cell becomes:

```ts
.toBe('<td class="row-glyph blocked step-needs"><span class="step-mark" data-state="needs" role="img" aria-label="Needs you" title="Needs you"></span></td>')
```

- [ ] **Step 2: Run them and see them fail.** `npx vitest run test/dom/ux-plans.test.ts > "$TMPDIR/pp-t6-red.txt" 2>&1`. Expected: FAIL. The marks hold glyph text, have no `data-state`, missing reads `todo`, and there is no word.
- [ ] **Step 3: Implement** `stepMark`, `stepMarkHtml` and the two cells as the Interfaces block gives them.
- [ ] **Step 4: Run them and see them pass,** with the DOM tests that read step rows and labels: `npx vitest run test/dom/ux-plans.test.ts test/dom/dashboard-focus.test.ts test/dom/archived-plans.test.ts test/dom/guest-controls.test.ts test/dom/plan-grouping.test.ts test/dom/search-index.test.ts test/dom/boot.test.ts test/look-green.test.ts --maxWorkers=2 > "$TMPDIR/pp-t6.txt" 2>&1`. Expected: PASS. `look-green` still finds exactly one `class="ok-tick"` in app.js. A DOM test that pins a missing row's `.row-label` text exactly gains "Missing" (`grep -rln "status: 'missing'" test/dom`; none on `look/1-controls`).
- [ ] **Step 5: Commit** `look: a step's mark is drawn, and a missing step says Missing`.

---

### Task 7: Each Plan flow node carries its step mark (T26.1, Plan flow)

Step 26; M32.

**Files:**
- Modify: `public/app.js` 6921-6935 (`missionPathEl`)
- Test: `test/dom/ux-plans.test.ts` near 713 (the Plan flow case); `test/dom/issue-attention.test.ts:231` and `test/dom/mission-map.test.ts` run unchanged

**Interfaces:**
- Consumes: Task 6's `stepMark` and `stepMarkHtml`; `isBlockedRowAttention`, `countsHere`, `personName` (already in app.js).
- Produces: `missionPathEl(path, board)`, whose `.mission-node-meta` starts with `stepMarkHtml(stepMark(row, needs, archived, others ? personName(row.person) : null))`. Here `archived = board.status === 'archived'`, `needs = !archived && isBlockedRowAttention(row, Date.now())` and `others = needs && !countsHere(row, board.project)`. The node keeps its `mission-${row.status}` class, and its text is unchanged: the mark holds none, and a node gets no red word, its meta already saying "Missing" (ruling 18). So `ux-plans` 703-722 and `issue-attention:231` hold.

- [ ] **Step 1: Write the failing tests** in `test/dom/ux-plans.test.ts`, in the Plan flow case or a new one, on a plan with a done row, an ask and a missing row:

```ts
const nodeMark = (label: string) => [...document.querySelectorAll<HTMLElement>('#missionbox .mission-node')]
  .find((n) => n.querySelector('strong')?.textContent === label)!.querySelector<HTMLElement>('.mission-node-meta > .step-mark')!
expect([nodeMark('Ship it').dataset['state'], nodeMark('Ship it').querySelector('svg.ok-tick') !== null]).toEqual(['done', true])
expect([nodeMark('Pick one').dataset['state'], nodeMark('Pick one').getAttribute('aria-label')]).toEqual(['needs', 'Needs you'])
expect(nodeMark('Find it').dataset['state']).toBe('missing')
```

Two more cases cover Review Focus 5. On an archived plan, opened from the archived fold, the ask's node mark is `['todo', 'To do']`. The other goes inside `describe('a shared plan names whose each step is (task 4.1)')` (1510 onward), because `sharedPlan` is defined in that describe: `sharedPlan(db, asks('Check the prices'))` gives the owner's page with a step the friend sees to, and that step's node mark is `['others', 'Waiting on Friend']`.

- [ ] **Step 2: Run them and see them fail.** `npx vitest run test/dom/ux-plans.test.ts > "$TMPDIR/pp-t7-red.txt" 2>&1`. Expected: FAIL, because a node has no `.step-mark`.
- [ ] **Step 3: Implement** as the Interfaces block says.
- [ ] **Step 4: Run them and see them pass.** `npx vitest run test/dom/ux-plans.test.ts test/dom/issue-attention.test.ts test/dom/mission-map.test.ts test/dom/recovery-mission-visibility.test.ts test/dom/async-draft-ownership.test.ts --maxWorkers=2 > "$TMPDIR/pp-t7.txt" 2>&1`. Expected: PASS.
- [ ] **Step 5: Commit** `look: Plan flow nodes carry their step's mark`.

---

### Task 8: The bars' six looks, and `--app-border-strong` goes (T26.2, bars)

Step 26; M18, M19, M30, K43 (the last use).

**Files:**
- Modify: `public/style.css`:
  - 178: the alias `--app-border-strong` goes
  - 2030: `.pl-bar` loses `background`; 2031: `.pl-bar > i` loses `width` and `background` (it keeps `display: block; height: 100%;`)
  - 2692: `.sc-bar` loses its `color-mix` `background` and gains `gap: 1px`
  - 3971: `.plan-bar:empty, .plan-bar.runs` loses `background` (keeps `overflow: hidden` and its corner); 3972 `.plan-bar.runs { gap: 0; }`, 3973 `.plan-seg` and 3974 `.plan-bar.runs .plan-seg` are deleted (folded into the table's rows)
  - 3979-3985: the comment and the state rules become the table's state rows
  - 3986: `.sc-bar { background: var(--app-border); }` is deleted whole (it is the last `.sc-bar` rule, so the size test below would read it)
  - 3987: `.pl-bar { display: flex; gap: var(--sp-1); background: none; }` loses only `background: none`; the flex layout and the gap stay
  - 3988 `.pl-bar:empty, .pl-bar.runs`, 3989 `.pl-bar.runs` and 3990 `.pl-bar > i` are deleted (folded into the table's rows)
  - in `@container (max-width: 560px)`: 4043 `.plan-bar` loses `background`; 4044 `.plan-seg { border-radius: 0; }` becomes `.plan-bar > .plan-seg[data-state] { border-width: 1px; border-radius: 0; }`, whose (0,3,0) beats `S` (0,1,1, from `.pl-bar > i`) and `S[data-state=…]` (0,2,1). 24 steps with 1 px rings fit 64 px (ruling 16).
- Modify: `design/look-tokens.json:114` (delete `borderStrong`)
- Test: `test/look-plan-picture.test.ts` (Task 4's `describe('step 25: …')` is deleted in this commit, because its rule is gone), `test/look-tokens.test.ts:144-156`, `test/look-depth.test.ts:110-113`, `test/dom/ux-plans.test.ts:1472-1477`, `test/look-green.test.ts` (`GREEN_MARKS`), `test/look-ink.test.ts:107-108`, `test/theme.test.ts` (a new guard entry)
- Regenerated: the allow tables in all ten case files

**Interfaces:**
- Consumes: Task 3's and Task 4's selectors.
- Produces, with `S = :is(.plan-seg, .pl-bar > i, .sc-bar > span)`:

| Rule | Declarations |
|---|---|
| `S` (new, before the states) | `min-width: 0; height: 100%; flex: 1 1 0; border-radius: var(--radius-seg);` |
| `:is(.plan-bar, .pl-bar, .sc-bar).runs S` | `border-radius: 0;` |
| `:is(.plan-bar, .pl-bar, .sc-bar):empty` | `background: var(--app-border);` (the track, only on an empty bar) |
| `:is(.plan-bar, .pl-bar, .sc-bar).runs` | `gap: 0;` |
| `S[data-state="done"]` | `background: var(--app-success);` |
| `S[data-state="progress"]` | `border: 1.5px solid var(--app-success); background: var(--app-partly);` |
| `S[data-state="needs"]` | `min-width: 3px; background: var(--app-needs-dot) var(--app-accent-mark);` |
| `S:is([data-state="todo"], [data-state="others"])` | `border: 1.5px solid var(--app-edge);` |
| `S[data-state="na"]` | `background: var(--app-na-line);` |
| `S[data-state="missing"]` | `border: 1.5px solid var(--app-danger); background: var(--app-missing-dots);` |

`others` is drawn exactly as to do (M14, M33), with no rule of its own; its old `min-width: 3px` goes, since two 1.5 px borders already hold it at 3 px. Gaps: `.plan-bar` and `.pl-bar` keep `--sp-1` in step mode, `.sc-bar` takes `1px`. `--app-border-strong` is left with no reader, alias, token entry or `LEAVING` mark.

Heights and rings: Plans and Find 8 px, Plans in progress and the session card 6 px. A 1.5 px ring leaves 5 px inside at 8 px and 3 px at 6 px; at device scale 1 Chrome draws it as 1 px (6 and 4 inside). Both show (by-eye item 2).

Widths: a ringed segment is never narrower than its two borders (3 px; 2 px at scale 1), hence the `maxPerStep` cap (Task 1, ruling 15). Step mode at most: Find 12 segments and 11 gaps of 4 px, 80 px in 96; the session card 47 px in 74 (5.25 px each at full width); Plans in progress 66 px; Plans 164 px above the narrow width, 48 px in 64 below it. Runs have no gaps; many alternating ringed runs can still overflow and are clipped by the bar's `overflow: hidden` (by-eye item 4).

Contrast of each mark's own colour (the colour the proof reads as its fill: the background, else the top border) against each ground. The floor is 3.

| Mark colour | Theme | page | card | inset | selected row | row hover |
|---|---|---|---|---|---|---|
| `--app-success` (done fill; partly, step-mark ring) | light | 3.26 | 3.74 | 3.35 | 3.74 | 3.53 |
| | dark | 9.30 | 8.17 | 6.74 | 6.74 | 8.17 |
| `--app-accent-mark` (needs) | light | 3.56 | 4.09 | 3.65 | 4.09 | 3.85 |
| | dark | 8.06 | 7.09 | 5.84 | 5.84 | 7.09 |
| `--app-edge` (to do, others; the not-needed line) | light | 3.21 | 3.69 | 3.30 | 3.69 | 3.47 |
| | dark | 4.43 | 3.90 | 3.22 | 3.22 | 3.90 |
| `--app-danger` (missing) | light | 6.50 | 7.48 | 6.68 | 7.48 | 7.04 |
| | dark | 6.30 | 5.54 | 4.57 | 4.57 | 5.54 |

Under 3:1, and what carries each: the hairline track (light edge on it 2.90, green 2.95), so it lies only under an empty bar; the partly-done pale stripe (1.28 light, 1.55 dark on the card), carried by the green ring and stripes (green on it: light 2.92, dark 5.26). The needs dot (surface on pink: 4.09 light, 7.09 dark) passes. The not-needed line is not measured (Task 10, ruling 5).

- [ ] **Step 1: Write the failing tests.** In `test/look-plan-picture.test.ts`, a new block:

```ts
describe('step 26: the bars (M19)', () => {
  it.each([
    ['done', 'background: var(--app-success);'],
    ['progress', 'border: 1.5px solid var(--app-success); background: var(--app-partly);'],
    ['needs', 'min-width: 3px; background: var(--app-needs-dot) var(--app-accent-mark);'],
    ['na', 'background: var(--app-na-line);'],
    ['missing', 'border: 1.5px solid var(--app-danger); background: var(--app-missing-dots);'],
  ])('draws %s', (state, body) => expect(rule(flat, `${BAR}[data-state="${state}"]`)).toBe(body))
  it('rings to do and others in the edge colour', () => {
    expect(rule(flat, `${BAR}:is([data-state="todo"], [data-state="others"])`)).toBe('border: 1.5px solid var(--app-edge);')
  })
  it('rounds a segment at 3 px and a run at 0', () => {
    expect(rule(flat, BAR)).toBe('min-width: 0; height: 100%; flex: 1 1 0; border-radius: var(--radius-seg);')
    expect(rule(flat, `:is(.plan-bar, .pl-bar, .sc-bar).runs ${BAR}`)).toBe('border-radius: 0;')
  })
  it('lays the hairline track only under an empty bar (light edge on it is 2.90)', () => {
    expect(rule(flat, ':is(.plan-bar, .pl-bar, .sc-bar):empty')).toBe('background: var(--app-border);')
    for (const sel of ['.plan-bar', '.plan-bar.runs', '.plan-bar:empty, .plan-bar.runs', '.pl-bar', '.pl-bar > i', '.sc-bar']) expect(rule(flat, sel), sel).not.toMatch(/background/)
    expect(allRules(css).filter((r) => r.selector === '.pl-bar:empty, .pl-bar.runs' || r.selector === '.pl-bar.runs')).toEqual([])
    expect(css.slice(css.indexOf('@container (max-width: 560px)'))).not.toMatch(/\.plan-bar \{[^}]*background/)
  })
  it('keeps each bar its size and the lane bar its flex row (M18)', () => {
    expect(rule(flat, '.plan-bar')).toMatch(/height: 8px;/)
    expect(rule(flat, '.sc-bar')).toMatch(/width: 74px; height: 6px;/)
    expect(rule(flat, '.sc-bar')).toMatch(/gap: 1px;/)
    expect(rule(flat, '.pl-bar')).toBe('display: flex; gap: var(--sp-1);')
  })
  it('draws the narrow plan bar edge to edge with 1 px rings and square ends', () => {
    expect(allRules(css).filter((r) => r.selector === '.plan-bar > .plan-seg[data-state]').map((r) => r.body)).toEqual(['border-width: 1px; border-radius: 0;'])
    expect(allRules(css).filter((r) => r.selector === '.plan-seg')).toEqual([])
  })
  it('reads no --app-border-strong (K43)', () => expect(css).not.toMatch(/--app-border-strong/))
})
```

Other pins:
- `test/look-tokens.test.ts`: `LEAVING`, `LEAVING_VALUES` and `ALIASES` become `{}`. If a test there needs a non-empty list, it asserts `expect(readRepo('design/look-tokens.json')).not.toContain('"leaving":')` instead.
- `test/look-depth.test.ts:110-113`: the count test is replaced by `expect(css).not.toMatch(/var\(--app-border-strong\)/)`.
- `test/dom/ux-plans.test.ts:1472-1477`: the done regex reads `background: var\(--app-success\)`. Progress reads `border: 1\.5px solid var\(--app-success\); background: var\(--app-partly\)`. Needs reads `min-width: 3px;[^}]*background: var\(--app-needs-dot\) var\(--app-accent-mark\)`. The todo line moves to Task 4's selector minus na and missing, reading `border: 1\.5px solid var\(--app-edge\)`. The done line at 1477 is deleted, because the done regex covers it.
- `test/look-ink.test.ts:107-108`: needs `toContain('var(--app-accent-mark)')`; others becomes `expect(rule(flat, \`${S}:is([data-state="todo"], [data-state="others"])\`)).toBe('border: 1.5px solid var(--app-edge);')` and `expect(rule(flat, \`${S}[data-state="others"]\`)).toBe('')`.
- `test/look-plan-picture.test.ts`: Task 4's `describe('step 25: every state has a look (T25.4)')` is deleted (its rule is replaced here), and `allRules` joins the file's import from `./look-css.js`.
- `GREEN_MARKS` loses `'.pl-bar > i'` and gains `':is(.plan-seg, .pl-bar > i, .sc-bar > span)[data-state="done"]'` and `':is(.plan-seg, .pl-bar > i, .sc-bar > span)[data-state="progress"]'`.
- `test/theme.test.ts`, a new entry beside 'keeps marks at 3 to 1':

```ts
it('keeps the plan marks at 3 to 1 on the inset and the selected row, and Missing at 4.5', () => {
  const blocks = lookBlocks(css)
  for (const appearance of ['light', 'dark'] as const) {
    const token = (name: string) => resolveVar(blocks, appearance, `--${name}`)
    for (const ground of ['app-inset', 'app-row-selected', 'app-row-hover']) {
      for (const mark of ['app-success', 'app-accent-mark', 'app-edge', 'app-danger']) {
        expect(contrast(token(mark), token(ground)), `${appearance} ${mark} on ${ground}`).toBeGreaterThanOrEqual(3)
      }
    }
    for (const ground of ['app-bg', 'app-surface', 'app-inset', 'app-row-selected']) {
      expect(contrast(token('app-danger'), token(ground)), `${appearance} Missing on ${ground}`).toBeGreaterThanOrEqual(4.5)
    }
  }
})
```

- [ ] **Step 2: Run them and see them fail.** `npx vitest run test/look-plan-picture.test.ts test/look-tokens.test.ts test/look-depth.test.ts test/dom/ux-plans.test.ts test/look-green.test.ts test/look-ink.test.ts test/theme.test.ts --maxWorkers=2 > "$TMPDIR/pp-t8-red.txt" 2>&1`. Expected: FAIL on the bar rules, the track, the narrow rule, `--app-border-strong` and the token lists. The theme entry is a guard test: it passes on arrival and fails only if a later token change breaks the arithmetic.
- [ ] **Step 3: Implement** the CSS as the table gives it, and delete `borderStrong` from `design/look-tokens.json` and the alias. Then regenerate the allow tables: `LOOK_ALLOW_WRITE=1 npx vitest run test/look-green.test.ts -t "allow tables" > "$TMPDIR/pp-t8-allow.txt" 2>&1`. `grep -n "border-strong\|borderStrong" design/look-tokens.json public/style.css` prints only the landing page's `--cp-border-strong` (look-tokens.json 129).
- [ ] **Step 4: Run them and see them pass,** with the shape, corner, shell and case guards: `npx vitest run test/look-plan-picture.test.ts test/look-tokens.test.ts test/look-depth.test.ts test/dom/ux-plans.test.ts test/look-green.test.ts test/look-ink.test.ts test/theme.test.ts test/look-shape.test.ts test/look-corners.test.ts test/shell.test.ts test/look-controls.test.ts test/look-proof-cases.test.ts --maxWorkers=2 > "$TMPDIR/pp-t8.txt" 2>&1`. Expected: PASS.
- [ ] **Step 5: Commit** `look: plan bars draw the six states, and border-strong goes` (CSS, token file, tests and the ten case files).

---

### Task 9: The step marks' looks, node edges, and the missing row in ink (T26.2, marks)

Step 26; M20, M21, M32.

**Files:**
- Modify: `public/style.css`:
  - 450-451: delete `.mission-node.mission-blocked` and `.mission-node.mission-done`
  - 631: delete `.board-table tr .missing ~ td, .board-table tr:has(.missing) .row-label`
  - 4002-4007 and 4017: delete the six glyph rules (4002 `.board-table.matrix .row-glyph .step-mark`, whose `display: inline-block` would beat the new mark's `inline-grid`; the four colour rules at 4003, 4004, 4005 and 4007; 4017 `#boards .board-table .row-glyph :is(.step-mark)`). 4016 `#boards .board-table tr:has(> .row-glyph.step-done) .row-label { color: var(--app-text-soft); }` stays: a done step's words still step back (by-eye item 9).
  - in the slice 3 block, after 4016: add the step mark rules
- Test: `test/look-plan-picture.test.ts`, `test/look-ink.test.ts:125-128` (`SOFT`), `test/look-green.test.ts` (`GREEN_MARKS`)
- Regenerated: the allow tables in all ten case files

**Interfaces:**
- Consumes: Task 6's `.step-mark[data-state]` and `.step-missing-word`; Task 7's node marks.
- Produces:

| Rule | Declarations |
|---|---|
| `.step-mark` | `display: inline-grid; width: 16px; height: 16px; place-items: center; border: 1.5px solid var(--app-edge); border-radius: 50%; vertical-align: middle;` |
| `.step-mark[data-state="done"]` | `border-color: var(--app-success); background: var(--app-success);` |
| `.step-mark[data-state="done"] .ok-tick` | `width: 10px; height: 10px; color: var(--app-surface);` |
| `.step-mark[data-state="progress"]` | `border-color: var(--app-success); background: var(--app-half);` |
| `.step-mark[data-state="needs"]` | `border-color: var(--app-accent-mark); background: var(--app-accent-mark); box-shadow: 0 0 0 4px var(--app-accent-soft);` |
| `.step-mark[data-state="missing"]` | `border-color: var(--app-danger); background: var(--app-missing-dots);` |
| `.mission-node-meta .step-mark` | `margin-right: var(--sp-1);` |
| `.step-missing-word` | `margin-left: var(--sp-2); color: var(--app-danger); font-size: var(--fs-meta); font-weight: 500;` |

To do, others and not needed keep the base ring. The tick colour on green is light 3.74 and dark 8.17.

The Missing word is 13 px, weight 500, in `--app-danger`. Its contrast:

| Theme | page | card | inset | selected row |
|---|---|---|---|---|
| light | 6.50 | 7.48 | 6.68 | 7.48 |
| dark | 6.30 | 5.54 | 4.57 | 4.57 |

All pass 4.5. The row still fits at 1000x700: the label cell takes the table's spare width (`width: 100%; max-width: 0`), and "Mend the fence", 8 px and "Missing" are about 150 of its roughly 600 px. A label long enough for the ellipsis cuts the word too; the ring and the mark's label still say it (by-eye item 12). The 16 px mark sits in the cell's 20.4 px line (17 px at 1.2) with 4 px padding, so it is not cut; its halo is a shadow, which the clip and overlap checks do not count.

- [ ] **Step 1: Write the failing tests** in `test/look-plan-picture.test.ts`:

```ts
describe('step 26: the step marks (M20, M21, M32)', () => {
  it('draws a 16 px ring by default', () => {
    expect(rule(flat, '.step-mark')).toBe('display: inline-grid; width: 16px; height: 16px; place-items: center; border: 1.5px solid var(--app-edge); border-radius: 50%; vertical-align: middle;')
  })
  it.each([
    ['done', 'border-color: var(--app-success); background: var(--app-success);'],
    ['progress', 'border-color: var(--app-success); background: var(--app-half);'],
    ['needs', 'border-color: var(--app-accent-mark); background: var(--app-accent-mark); box-shadow: 0 0 0 4px var(--app-accent-soft);'],
    ['missing', 'border-color: var(--app-danger); background: var(--app-missing-dots);'],
  ])('draws %s', (state, body) => expect(rule(flat, `.step-mark[data-state="${state}"]`)).toBe(body))
  it('ticks done in the card colour at 10 px', () => {
    expect(rule(flat, '.step-mark[data-state="done"] .ok-tick')).toBe('width: 10px; height: 10px; color: var(--app-surface);')
  })
  it('says Missing in red at meta size', () => {
    expect(rule(flat, '.step-missing-word')).toBe('margin-left: var(--sp-2); color: var(--app-danger); font-size: var(--fs-meta); font-weight: 500;')
  })
  it('tints no missing row and no Plan flow node (M21, M32)', () => {
    expect(css).not.toMatch(/\.missing ~ td|tr:has\(\.missing\)/)
    expect(css).not.toMatch(/\.mission-node\.mission-(blocked|done)/)
  })
  it('drops the glyph colours and keeps the done step words soft', () => {
    const gone = [
      '.board-table.matrix .row-glyph .step-mark',
      '.board-table.matrix .row-glyph.step-done, .board-table.matrix .row-glyph.step-todo',
      '.board-table.matrix .row-glyph.step-progress',
      '.board-table.matrix .row-glyph.step-needs, #boards .board:not(.archived) .row-glyph.blocked',
      '.board-table.matrix .row-glyph.step-others, #boards .board:not(.archived) .row-glyph.blocked.step-others',
      '#boards .board-table .row-glyph :is(.step-mark)',
    ]
    for (const sel of gone) expect(allRules(css).filter((r) => r.selector === sel), sel).toEqual([])
    expect(rule(flat, '#boards .board-table tr:has(> .row-glyph.step-done) .row-label')).toBe('color: var(--app-text-soft);')
  })
})
```

Also: `SOFT` in `test/look-ink.test.ts` gains `'.step-mark[data-state="needs"]'`. `GREEN_MARKS` loses `'.mission-node.mission-done'` and gains `'.step-mark[data-state="done"]'` and `'.step-mark[data-state="progress"]'`.

The two `look-plans` colours exceptions the marks pull request added for the rules this task deletes (the missing step's words, selector `.board-table tr .missing ~ td, .board-table tr:has(.missing) .row-label`; the node edges, `.mission-node.mission-blocked, .mission-node.mission-done`) are left in this commit and deleted in Task 10, the case task (ruling 17). No unit test reads an exception's selector against the stylesheet (`validateCase` checks only its shape), so nothing goes red in between.

- [ ] **Step 2: Run them and see them fail.** `npx vitest run test/look-plan-picture.test.ts test/look-ink.test.ts test/look-green.test.ts --maxWorkers=2 > "$TMPDIR/pp-t9-red.txt" 2>&1`. Expected: FAIL on every new rule and on the tints still present.
- [ ] **Step 3: Implement** the CSS edits, then regenerate the allow tables: `LOOK_ALLOW_WRITE=1 npx vitest run test/look-green.test.ts -t "allow tables" > "$TMPDIR/pp-t9-allow.txt" 2>&1`.
- [ ] **Step 4: Run them and see them pass,** with the guards: `npx vitest run test/look-plan-picture.test.ts test/look-ink.test.ts test/look-green.test.ts test/dom/ux-plans.test.ts test/theme.test.ts test/look-shape.test.ts test/look-type.test.ts test/look-corners.test.ts test/shell.test.ts test/look-proof-cases.test.ts test/dom/issue-attention.test.ts --maxWorkers=2 > "$TMPDIR/pp-t9.txt" 2>&1`. Expected: PASS. `theme.test.ts:330` (`tr:has(.blocked) .row-label` font-weight at 632) is untouched.
- [ ] **Step 5: Commit** `look: step marks are drawn, and missing rows and Plan flow nodes lose their tints`.

---

### Task 10: The look-plans case measures the marks (T26.3)

Step 26; M19, M20, P5, P13, P14, C21 (a task that changes a case keeps its own commit).

**Files:**
- Modify: `scripts/look-proof/cases/look-plans.json` (`marks`, see steps, the `colours` exceptions; `allow` is already right from Tasks 3, 8 and 9)
- Modify: `scripts/look-proof/README.md`, the `### look-plans` part's list of exceptions (the marks pull request made each part list its case's exceptions)
- Test: `test/look-proof-cases.test.ts:887-1000` (the look-plans block), `test/look-green.test.ts:203-207`; first `grep -rn -e "missing ~ td" -e "mission-node.mission-blocked" test/` on the branch, and change in this commit any pin the marks pull request wrote on the two exceptions this task deletes

**Interfaces:**
- Consumes: Tasks 6 to 9's marks; the case format (`marks`: a list of selectors; `exceptions.colours`: `{ selector, reason }`, one selector each).
- Produces, in `look-plans.json`:
  - `"marks": [".plan-seg:not([data-state=\"na\"])", ".pl-bar > i:not([data-state=\"na\"])", ".sc-bar > span:not([data-state=\"na\"])", ".step-mark"]`. A not-needed segment is drawn only by a gradient, so the proof finds no fill to measure. Listed, it would be unmeasured, and the live test needs unmeasured empty.
  - After the six `td.row-glyph.<status>` see steps and before `picture plans`, eight see steps, `P = '#boards details.board:not(.archived) .plan-bar'`:
    - `${P} .plan-seg[data-state="done"]`, `…"progress"]`, `…"todo"]`, `…"na"]`, `…"missing"]` in every view;
    - `${P} .plan-seg[data-state="needs"]` with `views: ['this-mac', 'other-mac']`;
    - `${P} .plan-seg[data-state="others"]` with `views: ['guest']`;
    - `#boards tr.board-row:not([hidden]) .step-missing-word`.
  - `exceptions.colours`: the marks pull request's two entries whose reasons name this step (the missing step's words and the node edges; their rules went in Task 9) are deleted, and one entry is added: `{ "selector": ".plan-seg[data-state=\"progress\"]", "reason": "The partly-done stripes' pale stop is the spec's 22% mix of green into the card (spec 1.4), not a family token; the green ring and green stripes carry the state." }`. Any other entry the marks pull request left there (a kept dim, C9) stays as it is.
  - After this task two cases set `marks`: look-agents (the marks pull request's five selectors, unchanged) and look-plans (these four). The other eight leave it unset.

The colours check (P14) finds done in `--app-success`, needs in `--app-accent-mark` (the halo `--app-accent-soft`), and the missing ring, dots and word in `--app-danger`, each a family token on an allowed selector; the needs dot, edges, tick and the half mark's clear half are neutral. The one colour no family holds is `--app-partly`'s pale stop (light rgb(216, 231, 217), dark rgb(47, 63, 48)), drawn only for a partly-done step, which only look-plans seeds: it takes the exception above.

The allow tables come from `readersOf` in Tasks 3, 8 and 9, never by hand: out go the two `.sc-bar [data-seg]` rules, `.pl-bar > i`, both `.mission-node.mission-*` and the missing-row selector; in come, green, `S` done and progress and the two `.step-mark` ones; pink, `S` needs and `.step-mark[data-state="needs"]`; red, `S` missing, `.step-mark[data-state="missing"]` and `.step-missing-word`.

No `cvd` pair is added (P5): the plan marks differ by shape (ring, stripes, dot, dot row, line).

- [ ] **Step 1: Write the failing tests** in `test/look-proof-cases.test.ts`'s look-plans block:

```ts
it('measures the plan marks, never a not-needed segment (T26.3)', () => {
  expect(loadCase(file).marks).toEqual(['.plan-seg:not([data-state="na"])', '.pl-bar > i:not([data-state="na"])', '.sc-bar > span:not([data-state="na"])', '.step-mark'])
})
it('sees each state on the bar and the word Missing before the plans picture', () => {
  const P = '#boards details.board:not(.archived) .plan-bar'
  const steps = loadCase(file).steps as Loose[]
  const at = steps.findIndex((s) => s.do === 'picture' && s.name === 'plans')
  expect(steps.slice(at - 8, at)).toEqual([
    ...['done', 'progress', 'todo', 'na', 'missing'].map((state) => ({ do: 'see', selector: `${P} .plan-seg[data-state="${state}"]` })),
    { do: 'see', selector: `${P} .plan-seg[data-state="needs"]`, views: ['this-mac', 'other-mac'] },
    { do: 'see', selector: `${P} .plan-seg[data-state="others"]`, views: ['guest'] },
    { do: 'see', selector: '#boards tr.board-row:not([hidden]) .step-missing-word' },
  ])
})
it('excepts the partly-done stripes, and keeps no exception for the tints step 26 removed', () => {
  const colours = (loadCase(file).exceptions?.colours ?? []) as Loose[]
  expect(colours).toContainEqual({ selector: '.plan-seg[data-state="progress"]', reason: expect.stringContaining('22%') })
  expect(colours.filter((e) => /missing ~ td|tr:has\(\.missing\)|mission-node\.mission-|plan-marks/.test(`${e.selector} ${e.reason}`))).toEqual([])
})
```

- In 'shows completed rows and opens the plan full before the plans picture' (923-934), `before` gains the eight see steps after the `STATUSES` sees.
- In `test/look-green.test.ts:203-207` (after the marks pull request it pins look-agents' five selectors and expects every other case's `marks` undefined): keep the look-agents line as it is, add `expect(marks('look-plans')).toEqual([...the four selectors...])`, filter `look-plans` out of the loop as well, and rename the test 'measures the green marks in look-agents and the plan marks in look-plans only'.

- [ ] **Step 2: Run them and see them fail.** `npx vitest run test/look-proof-cases.test.ts test/look-green.test.ts --maxWorkers=2 > "$TMPDIR/pp-t10-red.txt" 2>&1`. Expected: FAIL, because the case has no `marks`, no new see steps, no stripes exception, and still the two step 26 exceptions.
- [ ] **Step 3: Implement** the case edits as the Interfaces block gives them, and rewrite the README's look-plans exceptions list to match (two out, one in, each with its reason). Its "Lines in `TODAY`" count waits for Task 11.
- [ ] **Step 4: Run them and see them pass.** `npx vitest run test/look-proof-cases.test.ts test/look-green.test.ts test/look-proof-live.test.ts --maxWorkers=2 > "$TMPDIR/pp-t10.txt" 2>&1`. Expected: PASS. The live file's fast part runs; its proof part is skipped without `AGENT_INBOX_LOOK_PROOF`.
- [ ] **Step 5: Commit** `look: the plans case measures the plan marks` (its own commit, C21).

---

### Task 11: Step 26's proof, and every case (C18, C21)

Carries out steps 25 and 26's proof in one pass; P13, P17, P18, P20, C9, C11, C14, C15, C18, C19, C21.

**Files:** `test/look-proof-live.test.ts`, `scripts/look-proof/README.md` and `design/one-at-a-time/tests-by-surface.md`, only as the run shows.

**Interfaces:**
- Consumes: `TODAY` in `test/look-proof-live.test.ts`, keyed `<case>-<view>-<theme>-<WxH>` and built per case by `listsOf('<case>', ...)` from named constants and `inStates(...)`; the live tests `proves <case> in <view>`; the README parts ending ``Lines in `TODAY`: <n>.``; Task 5's checks.
- Produces: those lists and parts, with lines out and none added, and the report for both steps.

One pass, the fewest the rules allow: all code and Task 10's case change are committed first (C21), then each of the ten cases runs once, step 25's three and, by C18, the other seven, since step 26 changes Home's two bars, Find's bar and the Plans page (about 18 minutes).

`TODAY` kinds, from the release 1 build decisions' audit of all 41 kinds. Read the lists on `look/1` as they are when this task runs (after the ink, green, type, corners, controls and marks pull requests), not on `look/1-controls`, whose live test still holds the lists from before ink:
- Steps 25 and 26 own no kind. No line has to leave in this pull request, and none is planned to.
- The other 35 kinds belong to earlier steps and should already be gone: the four tool kinds (C10, C14); depth's and ink's (steps 7 to 13, `ROW_EXPAND` among them: step 13, `look/1-dim`, gives `.row-expand` ink3, which also ends the missing row's red under it); green's six (step 14); step 15's two clips; and step 22's `REPLY_CLIP` and `ROWS_MOVE` (in the controls pull request). A line of one still there is reported by kind and owner and not touched; one this run shows gone is recorded with its reason.
- No colours line exists for the rules Task 9 deletes: the marks pull request recorded them as two look-plans exceptions, which Task 10 deletes.
- Lines that stay after this pull request, with the reason for each:
  - The C9 kept dims, until the last proof-tool step: `ASK_CHIP`, `ASK_TIME` and `ASK_DISMISS` (the `ASK_META` lines in look-agents and look-dialogs), `DECK_PREV` and `FILTERS` (look-dialogs), `MSG_SEND` (look-agents). The marks pull request's kept-dim disc exceptions (answered rows' discs) stay too.
  - No kind of the audit is left without an owner. Any other line the run shows (for example from the search results that open under the Needs-you list, issue 837, or from the in-flow paint rule of C15's follow-up) is a kind no step owns: name it in the report for the coordinator to rule on before the final gate, and do not touch it.

Expected to move in place (C11): none; the Missing word is new text and must pass.

Likely causes of a new line (P13), fixed in the task that owns the rule: a mark under 3:1 (a track left under segments, Task 8); an unmeasured mark (a `marks` selector reaching a not-needed segment, Task 10); a colours finding other than the excepted stripes (an allow table not regenerated); a clip of a segment, the 16 px mark or the node's meta line (Tasks 1, 6, 7, 8, 9; never fixed by shrinking a mark). C22: check that text beside the rings, stripes and dots is still measured.

Rules: one proof command at a time; the tool picks its own free port from 4400 to 4499, so never stop, free or connect to a port, and leave 4420 and 4421 alone. Live runs take `--reporter=default`; a `-t` run of 0 tests fails. A combination that fails only because one press did not land runs again once and is named in the pull request text (C19, issue 836); nothing changes to get past it.

- [ ] **Step 1: Check the cases.** `grep -nE '^### (home-today|look-plans|look-find|look-agents|look-cards|look-sheets|look-dialogs|look-calm|look-empty|look-offline)$' scripts/look-proof/README.md` prints ten lines, and each name is in `CASES` and one `listsOf` line of `test/look-proof-live.test.ts`. If one is missing, stop and report it.
- [ ] **Step 2: Picture the cases,** one at a time, in the background: `node scripts/look-proof/proof.mjs run --out "$TMPDIR/look-proof-out" --case scripts/look-proof/cases/<case>.json > "$TMPDIR/pp-p26-<case>.txt" 2>&1`. When each exits, read its last lines only. Check Task 5's three checks and the by-eye list at the end of this plan.
- [ ] **Step 3: Live run, per case.** `AGENT_INBOX_LOOK_PROOF=1 npx vitest run test/look-proof-live.test.ts -t "<case>" --reporter=default > "$TMPDIR/pp-p26-live-<case>.txt" 2>&1`, and for `look-offline` also `-t "offline page"`. Expected: PASS, three `proves <case> in <view>` per case, and no unmeasured mark in look-plans.
- [ ] **Step 4: Record only lines the run shows gone,** where their constant or `inStates(...)` call builds them. Delete a constant no list uses any more. Rewrite each changed README part with what left, why, and the new count.
- [ ] **Step 5: Run** `npx vitest run test/look-proof-live.test.ts > "$TMPDIR/pp-p26-fast.txt" 2>&1`, then `npx vitest run test/look-green.test.ts -t "allow tables" > "$TMPDIR/pp-p26-allow.txt" 2>&1`. Expected: PASS.
- [ ] **Step 6: Surfaces.** `node scripts/look-proof/proof.mjs surfaces --write`, then `npx vitest run test/look-proof-surfaces.test.ts > "$TMPDIR/pp-p26-surf.txt" 2>&1`. Expected: PASS.
- [ ] **Step 7: Commit** `look: steps 25 and 26's proof run, and every case`, only if a file changed.

Before review, the pull request text holds what a person sees per theme, the output of every test file Tasks 1 to 10 name, each case's live result, every line removed and why, any combination run again, Task 5's checks and the by-eye list. It names issue 818.

---

## What this pull request needs from the others

From the pull requests merged into `look/1` before it (their plans are in `docs/superpowers/plans/`), and where each hand-over lands:

- Tokens: `borderStrong` is marked `leaving: look/1-plan-marks`, so `LEAVING` ends empty here (Task 8). Its ruling 8 found no border-strong entry in `theme.test.ts`, so this plan's guard entry pins the marks instead.
- Corners: `--radius-seg` (3 px) for the segments (Task 8).
- Depth and controls: the last `--app-border-strong` uses; the waiting step's answer block, which Task 9 leaves alone.
- Green: `OK_TICK_SVG` for the done mark (Task 6, M26). Its hand-over also names the partly-done mark, but M20 gives partly done `--app-half` and a green ring, no tick. `.mission-node.mission-done`'s edge and allow entry leave (Task 9; green ruling 10). Every change of reader regenerates the allow tables (Tasks 3, 8, 9).
- Ink: the needs glyph becomes the pink mark (Task 9); the missing step's red ring and word (Tasks 6, 9); `.mission-node.mission-blocked`'s red edge goes (Task 9; ink ruling 19); M33's `others` look, renamed in Task 3 and folded into the to-do ring in Task 8.
- The proof-tool correction for issue 834 lands before Task 11.
- The marks pull request (steps 23 and 24), which this plan could not read in its merged form:
  - colours on in every case and `cvd` in look-agents (P14);
  - two `look-plans` colours exceptions handed to step 26, the missing step's words (`.board-table tr .missing ~ td, .board-table tr:has(.missing) .row-label`) and the node edges (`.mission-node.mission-blocked, .mission-node.mission-done`): rules go in Task 9, exceptions and their README lines in Task 10;
  - `.rail-dot.all` repointed, leaving one `--app-border-strong` reader (`BORDER_STRONG_LEFT = 1`); if two are left, Task 8 stops and reports;
  - `look-green.test.ts:203-207` pinning look-agents' five `marks`; Task 10 keeps that line and adds look-plans;
  - its edits beside this pull request's sites: app.js (the summary's project dot, 11586), agents-home.js (find the `./lanes.js` import, 22 here, by its text), plans-lane.js (`pl-dot`, 176) and ux-plans 113. Nothing here depends on the 14 px disc.

## What this pull request hands on

- To issue 830 (forced colours, C8): forced colours drops every fill, halo and gradient of the segments and step marks, keeping the rings and the tick, so done, needs and partly done read alike; the `aria-label` words and the Missing word still carry each state. This pull request adds no forced-colours rule.
- To the docs step: `DESIGN.md` and the look's README name the six segment looks, the 16 px step marks and the word "Missing"; `design/look-tokens.json`'s "about" text still explains `leaving`, though no token carries it now; the colour-moves list still names `.sc-bar [data-seg="done"]` and `.mission-node.mission-done`, and stays as a record.
- To release 7: the plan page's 12 px bar, soft end pills and named chips (M18), and the words "partly done" and "not needed" (M15).

## What to tell the owner

- In Find, an archived plan whose steps are not loaded draws its bar from counts: its states are grouped (done, in progress, missing, to do), not in step order, and not-needed steps are not drawn (M17).
- The words stay "In progress" and "Not applicable"; "partly done" and "not needed" wait for release 7 (M15). Only "Missing" is new, in red, after a missing step's name.
- Plan flow nodes lose their red and green edges and carry the plan page's step mark (M32).
- A plan with more not-needed steps than its bar has places draws its counted steps only (ruling 15).
- The partly-done stripes' pale stop is not a family colour; the plans case excepts it, with a reason, rather than change the approved token (ruling 6).

## Rulings made in this plan (the coordinator or the owner can change any)

1. Ruling: eleven tasks; T26.1 splits into the plan page (6) and Plan flow (7), T26.2 into bars (8) and marks (9); step 25's proof folds into Task 11 - C21; each half can be rejected alone - cost if wrong: one more review. (our call)
2. Ruling: a plan whose every step is not needed draws no segment and keeps "No steps to count" on an empty track - grey lines would suggest steps to count - cost if wrong: a track instead of lines. (our call)
3. Ruling: the hairline track shows only under an empty bar - edge on it is 2.90 and green 2.95 in light, under 3:1 - cost if wrong: a bar's spare width reads as ground. (our call)
4. Ruling: every ring is a `border` (1.5 px; 1 px in the narrow plan bar), never a box-shadow - the proof reads a mark's background, else its top border - cost if wrong: a ringed segment has a 2 to 3 px floor, which rulings 15 and 16 handle. (our call)
5. Ruling: look-plans' `marks` leave out not-needed segments - the line is a gradient only, so the proof cannot measure it, and the live test forbids unmeasured marks; `theme.test.ts` pins the edge colour - cost if wrong: the line is not measured live. (our call; narrows T26.3)
6. Ruling: the partly-done pale stop (22% green into the card) takes one `colours` exception in look-plans rather than becoming `--app-success-soft` - it is spec 1.4's approved value - cost if wrong: an exception the owner may remove by changing the stop. (our call)
7. Ruling: the session card's bar holds 12 steps (`SESSION_BAR_STEPS = 12`, as Find) with 1 px gaps - 4 px gaps would leave 2.5 px segments in 74 px - cost if wrong: its segments sit closer than on Plans. (our call)
8. Ruling: the step mark carries `data-state` besides the cell's `step-<state>` class - Plan flow's mark has no cell, and one set of rules draws both - no cost. (our call; adds to M30)
9. Ruling: the missing-row rule at 631 is deleted rather than set to ink - ink would darken the note and action cells too - no cost seen. (our call; M21 says "become ink")
10. Ruling: the Missing word sits in the label cell, before the "whose step" part - tests reading that cell hold - cost if wrong: an ellipsis on a very long label can hide the word, while the ring and the mark's label still say it. (our call)
11. Ruling: the Plan flow mark sits first in `.mission-node-meta`, 4 px before the owner word - the meta's text is unchanged - cost if wrong: the mark sits on the small capitals' line, not beside the title. (our call)
12. Ruling: Task 4 widens the to-do selector and Task 8 splits it again, deleting Task 4's test in the same commit - T25.4 gives step 25 a look for every state - cost if wrong: one selector edited twice, for two steps. (the decisions say)
13. Ruling: the needs halo joins the soft-pink readers (`SOFT`) - spec 4.8's halo is a needs-you mark - no cost. (the design says)
14. Ruling: `theme.test.ts` gains one guard entry, the marks at 3:1 on the inset, selected row and row hover and the red word at 4.5 - the decisions' border-strong entries do not exist - no cost. (our call)
15. Ruling: in step mode a bar draws not-needed steps in place only while every step fits `maxPerStep`, else the counted steps alone - M14 forbids switching to runs, and a ringed segment cannot shrink below its borders, so uncapped not-needed segments overflow Find's 96 px and the narrow 64 px bar, which issue 834's clip rule counts; runs mode stays as today, clipped by `overflow: hidden` - cost if wrong: such a plan loses its not-needed lines, and more than about 30 alternating ringed runs clip. (our call; confirmed by the coordinator, C24)
16. Ruling: in the narrow container the plan bar's segments take 1 px rings and square ends, edge to edge - 24 segments with 1.5 px rings need 72 px of the 64 on a Retina screen, and the old `.plan-seg` rule lost to the new `:is()` rule's specificity - cost if wrong: touching rings draw a 2 px line between ringed steps. (our call; confirmed by the coordinator, C24)
17. Ruling: the two step 26 colours exceptions leave in Task 10, the case task, not with their rules in Task 9 - C20 keeps case files out of code tasks except the allow tables, C21 gives a case change its own commit, and no unit test reads an exception against the stylesheet - cost if wrong: for one commit the case excepts two selectors no rule draws. (our call)
18. Ruling: a Plan flow node gets the mark but no red "Missing" word - M21 names the step row, and the node's meta already says "Missing" - cost if wrong: the node's word is muted capitals. (our call)
19. Ruling: the session card sets `style.flexGrow` on every segment - nothing gives `.sc-bar > span` a flex basis until Task 8 - no cost. (our call)

**Findings not taken** (from the check of this plan against the code):
- "The agents-home import from `lanes.js` is at line 18": on `look/1-controls` as built (its nine code tasks) it is line 22 (`import { pinLaneOrder, tracePath } from './lanes.js'`). The plan keeps 22 and says to find it by its text.
- "Delete the two marks-PR exceptions in Task 9": true, and fixed in Task 10 instead (ruling 17).

## Self-review notes

- Coverage: M14, M15 (Task 1); M17 (2); M16, M30 (3, 6); M18, M19, K43's last use (8); M20, M21 (6, 9); M26 (6); M32 (7, 9); M33 checked (3, 8); P5, P13, P14 (10, 11); one proof pass (5, 11), the case change in its own commit (10).
- No function is edited twice (`stepMark` in Task 6 only). Each rule's declarations change in one task; the to-do selector is widened in Task 4 and split in Task 8 (ruling 12).
- No test is left red between commits: each task names every pin its change breaks (plans-bars 26-32, 82-85, 185, 197-198; ux-plans 117-119, 1472-1477; plans-lane 100; look-ink 107-108 and `SOFT`; look-green 92, `GREEN_MARKS`, 203-207; look-depth 110-113; look-tokens 144-156; Task 4's test, deleted in Task 8; the look-plans exceptions, Task 10) and runs that file. `planBarLabel` reads `missing ?? 0` so Find stays right between Tasks 1 and 2.
- `rule()` returns the last top-level rule of a selector, so each older rule that would shadow a pin (3986 `.sc-bar`, 3987 `.pl-bar`, 3990 `.pl-bar > i`) is deleted or trimmed by the task that pins it; the kept 4016 rule holds `.row-glyph.step-`, so Task 9 tests deletions one by one.
- No new `@media` or `@container` block (Task 8 edits two rules inside the narrow one), name, colour literal, token value, `TODAY` line or pending-light exception. Contrast figures recomputed from both token blocks.

## For the pictures at the final gate (by eye)

The proof README's by-eye list stays at sixteen items; these go in the pull request text.

1. The Spring plan's bar on Plans, both themes: seven segments in step order, each state's look as Global Constraints gives it.
2. Rings at 6 px (Plans in progress, the session card) and 8 px (Plans, Find), at device scale 1 and on a Retina screen.
3. No hairline track under any segment; an empty bar still shows its track.
4. A long plan in runs mode: grown runs repeat stripes and dots with one needs dot; a plan of many alternating states, fitting or clipped.
5. The session card's bar: 1 px gaps, step order, a 13-step plan as runs.
6. Step marks: 16 px, the done tick in the card colour, the half mark, the needs halo clear of the rows around it.
7. The light needs halo, faint by design (1.24 on the card).
8. A missing step: red ring with dots, the red word after an ink label, no red on its other cells.
9. A done step's label still steps back to ink3.
10. Plan flow: each node's mark before its owner word; no red or green node edges.
11. An archived plan's blocked step as a to-do ring, on Plans and in Plan flow.
12. A very long missing step label at 1000x700: whether the ellipsis cuts "Missing".
13. The owner's page and the guest's: another person's ask ringed, "Waiting on" in its tooltip.
14. Find: an active plan in step order; an archived plan's bar grouped.
15. The stalled fold (inset ground): every mark clear, the dark red word at 4.57.
16. Forced colours (for issue 830): what is left of each state.
17. The narrow plan bar (a Plans pane of 560 px or less): 24 steps edge to edge with 1 px rings.
18. The 6 px bars' pill ends: whether they clip the first and last segment's ring.
19. A plan with more not-needed steps than its bar holds: counted steps only, no line.
