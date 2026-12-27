# Look proof tool: a dot or bar that leaves its box, and a wrapped floating button. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

Workers do not run the unslop-code skill: the coordinator runs it once over the branch. Every commit subject starts with `look:` and carries no issue number. The pull request names issues 834 and 818.

**Goal:** One small pull request, `look/1-clip` into `look/1`, that changes two rules of `scripts/look-proof/measure.mjs`: the clip check counts an in-flow element that leaves a box with visible overflow even when it holds no text, image or control, and a sticky or fixed element counts as a bar only through its own paint.

**Architecture:** Page functions return plain data and pure functions judge. `spillOf` first takes every in-flow element by its box and names the element that passes each edge (`spillByX`, `spillByY`). One measuring run over all 112 combinations decides whether that simple rule stands or is narrowed by a test for paint, and perhaps a cut at a hiding ancestor. Then `paints()` stops taking paint from a control inside the bar. One full run at the end proves both.

**Tech Stack:** Node 24 ES modules, Vitest 4, jsdom 29.1.1 for the probe tests, `npm run typecheck`, headless Chrome for the live tests, `jq` to read a report.

**Spec:** Issue 834 of this repository, and the README part "What the clip and overlap checks count" (`scripts/look-proof/README.md`) as it reads after this pull request.

## Global Constraints

- The release 1 build decisions, ruling C10, verbatim: "the clip measure counts a box only when text, an image or an in-flow descendant passes its edge or is cut by it". A descendant positioned `absolute` or `fixed` with no text (the sidebar's resize handle) and a pseudo-element (Plan flow's connector line) still count for nothing. An element positioned `relative` or `sticky` keeps its place in the flow and counts like any in-flow element (Task 1 probe).
- Ruling C15: whether an in-flow element counts by its box whatever it holds is settled by measuring all 112 combinations, before any narrower rule is written.
- P13: no pull request adds a line to `TODAY`. One exception here: a real spill or overlap the tool did not measure before may be recorded with the step that owns it named beside it; the pull request text lists each such line, and the final gate still needs every `TODAY` list empty.
- Unchanged: the finding strings (`<state>: clip <path>`, `<state>: overlap <a> and <b>`), `test/look-proof-findings.ts`, the cases, seeds, other measures, `proof.mjs`, `public/*.js`, `electron/`, `src/`. `public/style.css` changes only by a one-rule fix (Task 7).
- Page functions stand alone (no imports, no outer names) and declare no second `const clippedAway`, `const away` or two-space `const rendered` (the probe test `every page function has the same clippedAway`).
- Not in scope: any look step; the Find tab press that sometimes misses (issue 836: rerun that combination once, report it, change nothing); search results under the Needs-you list in the narrow layout (issue 837); forced colours (issue 830); kept dims.
- One proof command at a time on the machine (`proof.mjs run`, or anything with `AGENT_INBOX_LOOK_PROOF=1`); before one, `ps -ax -o pid=,command= | grep -E "proof\.mjs|look-proof-live" | grep -v grep` prints nothing. A full run covers 112 combinations in about 18 minutes. `npm run test:look-proof` is 58 tests today; Tasks 3 and 6 add one each, so the final run is 60. Run it in the background, output to a `$TMPDIR` file, and wait on its recorded pid's exit (no foreground sleep, no poll per turn); read only the lines you need.
- Workers run only the test files their task names and `npm run typecheck`, with `--maxWorkers=2` for more than one file; never the full `npm test`. No `rm` (move to `~/.Trash`), no inline `bash -c` or `sh -c`, never `pkill`, `killall` or a kill by pattern (stop only a recorded pid that `ps -o pid=,command= -p <pid>` confirms). State stays in `$TMPDIR`; scratch files start `p834-`.
- Public repository: fixture names only (garden, kitchen, orchard; laptop, studio; owner@example.com; /Users/owner/...), "the owner", they/them, no em or en dashes. Never commit a report, a pids file or a picture.

## Review Focus

1. **A floating button in a wrapper that paints nothing** must not make the wrapper a bar. Task 3 probe `takes no bar through the paint of a control inside it, nor of what the control holds`, and its live page.
2. **A bar that paints itself, hit on its own control** (the top bar's Keyboard button) still hides what scrolled under it. Task 3 probe `still takes a bar that paints itself when a control inside it is on top`.
3. **The handle and the drawn line** still count for nothing under the new clip rule. Task 1 keeps `gives 0, not -Infinity, for a box whose only overflow is decoration` and the live `#handle` and `#line` expectations.
4. **A dot positioned relative** (the app's `.sc-dot`) is in flow and counts; an absolute one does not. Task 1 probe `counts a relative or sticky element that holds nothing as in flow, and not an absolute one`.
5. **jsdom's defaults read as paint**: an unset border width computes `medium`, `box-shadow` `''` (checked in 29.1.1). Task 4 probe `takes no transparent background and no border of style none as paint`.

---

## File Structure

| File | Change | Task |
|---|---|---|
| `scripts/look-proof/measure.mjs` | `clippedText` (379-397); `collectClips` (doc 1250-1257, `shownText`/`held`/`holds` 1279-1295, `spillOf` with its comment 1296-1355, sample 1391-1402); `collectControls` (doc 1138-1144, `paints` 1179-1189) | 1, 3, 4, 5 |
| `scripts/look-proof/measure.d.mts` | `ClipSample`, `clippedText`'s result (81-109) | 1 |
| `test/look-proof-measure.test.ts` | `describe('clippedText')` (302-365) | 1 |
| `test/look-proof-probes.test.ts` | the clips describe (660-799), the bars describe (801-895) | 1, 3, 4, 5 |
| `test/look-proof-live.test.ts` | the clip test (763-792); a page after 739; `describe('README')` (869-876); `TODAY` (Task 7) | 1, 3-7 |
| `scripts/look-proof/README.md` | the clip and overlap part (43-73), item 14 (552-558); case parts (189-494) only if `TODAY` changes | 6, 7 |
| `public/style.css` | a one-rule fix, if any | 7 |

Line numbers point into `look/1` as cut; after an earlier task, find each function or test by name.

---

### Task 1: the clip check counts every in-flow element by its box, and names what passes

Carries out the simple rule of part 1 of issue 834, the one ruling C15 asks to measure.

**Files:**
- Modify: `scripts/look-proof/measure.mjs` (`clippedText` 379-397; `collectClips` 1250-1405), `scripts/look-proof/measure.d.mts:81-109`
- Test: `test/look-proof-measure.test.ts:302-365`, `test/look-proof-probes.test.ts:660-799`, `test/look-proof-live.test.ts:763-792`

**Interfaces:**
- Consumes: nothing new.
- Produces: `ClipSample` gains `spillByX?: string | null; spillByY?: string | null`; `clippedText`'s result gains them as required (`e.spillByX ?? null`); `collectClips` always gives them. Each is the path (`pathOf`, as a finding writes it) of the element whose box or text passes that axis's edge farthest (for text, the element holding it), `null` when the spill is 0 or not measured. In the walk, an element that is not a carrier counts by its box when it is shown and not `absolute` (fixed is skipped as now), whatever it holds; `relative` and `sticky` count. `shownText`, `held` and `holds` are deleted.

- [ ] **Step 1: Write the failing pure test** in `describe('clippedText')`:

```ts
it('passes on which element passes each edge farthest, and null where none was given', () => {
  const visible = { overflowX: 'visible', overflowY: 'visible', scrollWidth: 120 }
  expect(clippedText([entry({ ...visible, spillX: 4, spillByX: 'div#box > span#dot' })])[0])
    .toMatchObject({ spillX: 4, spillByX: 'div#box > span#dot', spillByY: null })
  expect(clippedText([entry({ scrollWidth: 120 })])[0]).toMatchObject({ spillByX: null, spillByY: null })
})
```

- [ ] **Step 2: Write the failing probe tests** in the clips describe. In its fixture, inside `#box` after `#icon`, add `<span id="dot"></span><span id="nudge" style="position: relative; background-color: rgb(136, 136, 136)"></span>`. Add `by(id)` beside `spill(id)`, giving `{ spillByX, spillByY }` of the same sample.

```ts
it('counts an in-flow element that holds nothing by its box, as a dot', () => {
  boxRects = { ...boxRects, dot: at(104, 12, 96, 4) }
  expect(spill('box')).toEqual({ spillX: 4, spillY: 0 })
})
it('counts a relative or sticky element that holds nothing as in flow, and not an absolute one', () => {
  boxRects = { ...boxRects, nudge: at(106), handle: at(140) }
  expect(spill('box').spillX).toBe(6)
  document.getElementById('nudge')!.style.position = 'sticky'
  expect(spill('box').spillX).toBe(6)
})
it('names the element that passes each edge farthest, and null where nothing passes or the axis is cut', () => {
  boxRects = { ...boxRects, dot: at(104, 12, 96, 4) }
  textRects = { box: at(112) }
  expect(by('box')).toEqual({ spillByX: 'main > div#box', spillByY: null })
  define('hid', { scrollWidth: 50 })
  expect(by('hid').spillByX).toBeNull()
})
```

Rename `does not take an in-flow element whose only text is for screen readers` to `counts an in-flow element by its box, though its only text is for screen readers`, expecting `spillX` 50. Every other test of the describe stays and must pass unchanged.

- [ ] **Step 3: Rework the live test** `counts a clip where content passes the edge of a box that cuts nothing, and not a handle or a drawn line` (the README cites its name).
  - `#top` and `#left` gain `position:relative`; the empty block in each becomes `position:absolute;left:0;top:0` at the same size (`width:1px;height:40px`, `width:150px;height:1px`), so it still makes the scroll size and counts in no arm.
  - Add:

```html
<div id="dot" style="width:100px"><span style="display:inline-block;margin-left:96px;width:8px;height:8px;border-radius:50%;background:#888"></span></div>
<div id="ghost" style="width:100px"><div style="width:150px;height:1px"></div></div>
```

  - The sorted paths found become `['button#badge', 'button#spill', 'div#contents', 'div#cut', 'div#dot', 'div#ghost', 'div#left', 'div#tall', 'div#top', 'div#wide']`; add `expect([at('div#dot').axes, at('div#dot').spillX]).toEqual([['x'], 4])` and `expect([at('div#ghost').axes, at('div#ghost').spillX]).toEqual([['x'], 50])`. Every other expectation stays.

- [ ] **Step 4: See them fail.** `npx vitest run test/look-proof-measure.test.ts test/look-proof-probes.test.ts --maxWorkers=2 > "$TMPDIR/p834-t1-red.txt" 2>&1`, then the live test alone as in Step 7. Expected: FAIL on the new and renamed tests only; the live list lacks `div#dot` and `div#ghost`.

- [ ] **Step 5: Implement.** `take(t, clip, who)` sets `byX` (`byY`) to `who` whenever it makes `x` (`y`) strictly larger; text passes its holding element, a box passes itself. `spillOf` returns `{ x, y, byX, byY }`. The walk's in-flow line becomes "shown and not `absolute`: take its box". Delete `shownText`, `held` and `holds`; keep `CARRIES`, `SHADOWED`, `CUT`. Each sample gets `spillByX: measureX && spill.byX ? pathOf(spill.byX) : null`, and the same for y. Reword three comments: the `collectClips` doc comment (1250-1257): content is "text, an image or a control, or any in-flow element by its box", plus one sentence: "`spillByX` and `spillByY` name the element whose box or text passes that edge farthest, `null` when nothing passes or the axis is not measured"; the `spillOf` comment (1296-1299): "text by its rects, a carrier by its box, any other in-flow element by its box, whatever it holds"; and in `measure.d.mts`, the `spillX`/`spillY` comments plus a one-line comment on each new field. Add the fields to `clippedText`.

- [ ] **Step 6: Run the fast tests.** `npx vitest run test/look-proof-measure.test.ts test/look-proof-probes.test.ts test/look-proof-cli.test.ts test/look-proof-findings.test.ts --maxWorkers=2` and `npm run typecheck`. Expected: PASS.

- [ ] **Step 7: Run the live clip tests** one after the other, each `AGENT_INBOX_LOOK_PROOF=1 npx vitest run test/look-proof-live.test.ts -t "<name>" --reporter=default > "$TMPDIR/p834-t1-live.txt" 2>&1`, with the names `counts a clip where content passes`, `skips text the app hides` and `measures nothing in a closed details`. Expected: PASS all three.

- [ ] **Step 8: Commit** `look: the clip check counts an in-flow element by its box, whatever it holds`.

---

### Task 2: measure what the simple rule adds, over every case

Carries out the measurement of ruling C15 and the issue. It commits nothing but the merge of Step 1; its report decides Tasks 4 and 5 and feeds Task 7.

**Files:**
- Create (scratch, never committed): `$TMPDIR/p834-measure/` (the run folder and `report.json`), `$TMPDIR/p834-measure.txt` (the run's output), `$TMPDIR/p834-clips.tsv`, `$TMPDIR/p834-measure.md` (the report)

**Interfaces:**
- Consumes: Task 1 committed; `spillByX`/`spillByY` on each `combos[].steps[].failures.clip[]` entry of `report.json`.
- Produces: the report: one row per element group, the kinds, and one line starting `Arm:`.

- [ ] **Step 1: Take `look/1` in.** `git fetch origin` (the one network step), `git merge origin/look/1` (a plain merge: this branch is cut from `look/1`; resolve a conflict by hand, never with `-X`), then Task 1 Step 6's fast list and `npm run typecheck`. Expected: PASS.

- [ ] **Step 2: Run every case with the proof tool itself** (ruling 2): `node scripts/look-proof/proof.mjs run --out "$TMPDIR/p834-measure"` with `--case scripts/look-proof/cases/<name>.json` once for each of `home-today`, `look-plans`, `look-find`, `look-agents`, `look-sheets`, `look-dialogs`, `look-calm`, `look-empty`, `look-offline`, `look-cards`, output to `$TMPDIR/p834-measure.txt`, in the background; wait on its pid. Expected: 112 lines `<id>: passed` or `<id>: failed: ...` (a combination with a line in `TODAY` fails here; that is normal), then `report: .../report.json`.

- [ ] **Step 3: Check the presses.** `jq -r '.combos[] | .id as $c | .steps[] | select(any(.problems[]?; test("did not land"))) | $c' "$TMPDIR/p834-measure/report.json"`. Each combination it prints is run once more alone (`--case`, `--view`, `--theme`, `--size`, `--out "$TMPDIR/p834-rerun"`), its clip entries are read from that report instead, and it is reported (issue 836).

- [ ] **Step 4: List every clip entry.**

```sh
jq -r '.combos[] | .id as $c | .steps[] | select(.do == "measure") | .index as $i | (.failures.clip // [])[]
  | [$c, $i, .path, (.axes | join(",")), .spillX, .spillByX, .spillY, .spillByY] | @tsv' \
  "$TMPDIR/p834-measure/report.json" > "$TMPDIR/p834-clips.tsv"
```

  For each row, on each axis it flags with a spill, look at the `spillBy` element (how `public/*.js` or `public/index.html` builds it, its rules in `public/style.css`). It is **as before** when it holds or is text a person sees, an image or a form control (screen-reader text does not count). Otherwise the row is **affected** (ruling 3): an added line, or a `TODAY` line this element now decides.
  - Added or kept: the finding is `<state>: clip <path>`, the state being the name of the last `picture` step before that measure step (by `index`) in the case file. It is **kept** when that string is in the combination's list in `TODAY` (`test/look-proof-live.test.ts`), else **added**.
  - A row that is as before and not in `TODAY`, or a `TODAY` clip line with no row: neither rule can do that. It is kind D.

- [ ] **Step 5: Group and classify** the affected rows by box path and `spillBy` path. Look at the picture of that state (`<combination id>-<name>.png` in the run folder). Give each group one kind:

| Kind | What it is | How you know |
|---|---|---|
| A, a real spill | it paints, and the paint shows past the edge | a background colour or image, a border, a box shadow or an outline; the picture shows it |
| B, paints nothing | holds nothing and paints none of the five | its rules set none; the picture shows nothing past |
| C, cut by an ancestor | it paints, but an ancestor of the box with overflow `hidden` or `clip` on that axis cuts it at or inside the box's edge | that ancestor's rule; the picture shows nothing past; the ancestor is usually a size finding already |
| D, anything else | none of these, or you cannot tell | stop and report the group with its numbers |

  An ancestor with overflow `auto` or `scroll` that cuts it, paint in the colour of the ground under it, and paint under `opacity: 0` are kind D. For a kind A group of added lines also note the selector and its line, whether a one-rule fix exists (ruling 10) and which unmerged step restyles it (the table in Task 7); with neither it is kind D. A kind A group of kept lines needs nothing: its line is already recorded.

- [ ] **Step 6: Write the report** `$TMPDIR/p834-measure.md`: a table (box path, `spillBy` path, axis and spill, added or kept, kind, stylesheet line and picture name, number of lines, combinations), the totals by kind, any rerun press, then exactly one of:
  - `Arm: simple`: no kind B and no kind C group (or no affected row). Skip Tasks 4 and 5.
  - `Arm: paint`: a kind B group and no kind C group. Build Task 4, skip Task 5.
  - `Arm: paint and ancestor`: a kind C group. Build Tasks 4 and 5.
  - `Arm: stop`: any kind D group. Build nothing more; report.

  Kept and added groups count alike for the arm.

---

### Task 3: a bar counts only through its own paint

Carries out part 2 of issue 834. Built in every arm but `Arm: stop`.

**Files:**
- Modify: `scripts/look-proof/measure.mjs` (`collectControls` doc 1138-1144, `paints` 1179-1189)
- Test: `test/look-proof-probes.test.ts` (the bars describe, 801-895 as cut), `test/look-proof-live.test.ts` (new test after `skips a control scrolled under a sticky or a fixed bar, ...`)

**Interfaces:**
- Consumes: `collectControls(win, scope, exceptions): ControlSample[]`, `overlappingPairs(controls, tol?)`.
- Produces: no new name. `covered: Box[]` is empty where the only paint between the hit element and the bar belongs to a control inside the bar or to something inside that control.

- [ ] **Step 1: Write the failing probe tests** in `describe('collectControls: what a sticky or fixed bar covers')`. In its `beforeEach` fixture add `<button id="under">Under</button><button id="beneath">Beneath</button>` at the end of `<main>`, and after `#fab`:

```html
<div id="dock" style="position: fixed"><button id="pin" style="background-color: rgb(0, 0, 0)"><span id="pinmark" style="background-color: rgb(255, 0, 0)">+</span></button></div>
<div id="tray" style="position: fixed; background-color: rgb(255, 255, 255)"><button id="tool" style="background-color: rgb(0, 0, 0)">Tool</button></div>
```

Add to `PLACES`: `dock` and `pin` `place(600, 400, 40, 40)`, `pinmark` `place(610, 410, 20, 20)`, `under` `place(605, 405, 30, 30)`, `tray` and `tool` `place(700, 400, 60, 40)`, `beneath` `place(705, 405, 30, 30)`; they lie clear of every other place.

```ts
it('takes no bar through the paint of a control inside it, nor of what the control holds', () => {
  for (const id of ['pin', 'pinmark']) {
    onTop(id)
    expect(coveredOf('under')).toEqual([])
  }
})
it('still takes a bar that paints itself when a control inside it is on top', () => {
  onTop('tool')
  expect(coveredOf('beneath')).toEqual([{ x: 705, y: 405, width: 30, height: 30 }])
})
```

- [ ] **Step 2: Write the live test** after `skips a control scrolled under a sticky or a fixed bar, ...`, in that file's style (`chromeWith`, 60 s), with a copy of that test's `named` one-liner:

```ts
it('reports a control scrolled under a floating button whose wrapper paints nothing, and not one under a bar that paints itself', async () => {
  const page = await chromeWith(`<!doctype html><body style="margin:0;height:3000px">
<div style="height:400px"></div>
<div style="position:relative;height:60px"><button id="under" style="position:absolute;left:100px;top:0;width:80px;height:30px">Beds</button>
<button id="beneath" style="position:absolute;left:300px;top:0;width:80px;height:30px">Rows</button></div>
<div id="dock" style="position:fixed;left:100px;top:40px;width:80px;height:30px;z-index:10"><button id="add" style="width:80px;height:30px;border:0;background:#000;color:#fff">+</button></div>
<header id="tray" style="position:fixed;left:300px;top:40px;width:80px;height:30px;z-index:10;background:#fff"><button id="tool" style="width:80px;height:30px">Tool</button></header></body>`)
  // scrolled so Beds lies under the + button and Rows under Tool
  await page.evaluate((win) => win.scrollTo(0, 360))
  const controls = await page.evaluate(collectControls, 'body', [])
  expect(named(overlappingPairs(controls.map((c) => ({ ...c, covered: [] }))))).toEqual(['button#beneath and button#tool', 'button#under and button#add'])
  expect(named(overlappingPairs(controls))).toEqual(['button#under and button#add'])
}, 60_000)
```

The numbers are worked by hand (at scroll 360 both rows sit at viewport y 40 to 70). If Chrome gives another, read the boxes, correct the test's number and say so; never change the rule to fit.

- [ ] **Step 3: See them fail.** `npx vitest run test/look-proof-probes.test.ts`, then `AGENT_INBOX_LOOK_PROOF=1 npx vitest run test/look-proof-live.test.ts -t "reports a control scrolled under a floating button" --reporter=default > "$TMPDIR/p834-t3-live.txt" 2>&1`. Expected: the first probe FAILS (`covered` is `[{ x: 605, y: 405, width: 30, height: 30 }]`), the second passes already and guards the fix; the live test FAILS on its last expectation (it gets `[]`).

- [ ] **Step 4: Implement.** In `paints(hit, bar)`, a layer's background colour or image counts only when `const c = e.closest(controls)` gives no control inside the bar: `!c || !bar.contains(c)` (the `controls` selector is already in scope). So a bar that sits inside a link or a `[role=button]` keeps its own paint. The `opacity` 0 check still applies to every layer. Reword its comment and the doc comment of `collectControls`: a bar "paints by its own layers; what a control inside it paints does not count".

- [ ] **Step 5: Run the fast tests.** `npx vitest run test/look-proof-probes.test.ts test/look-proof-measure.test.ts test/look-proof-cli.test.ts --maxWorkers=2` and `npm run typecheck`. Expected: PASS.

- [ ] **Step 6: Run the live test as in Step 3, then `-t "skips a control scrolled under a sticky"`**, one after the other. Expected: PASS both.

- [ ] **Step 7: Commit** `look: a floating button's own paint no longer makes its wrapper a bar`.

---

### Task 4: an element that holds nothing counts only where it paints

Built only for `Arm: paint` or `Arm: paint and ancestor`. Carries out the narrower rule issue 834 asks for when the simple rule is wrong for a kind.

**Files:**
- Modify: `scripts/look-proof/measure.mjs` (`collectClips`)
- Test: `test/look-proof-probes.test.ts` (the clips describe), `test/look-proof-live.test.ts` (the clip test)

**Interfaces:**
- Consumes: Task 1's walk and fields; Task 2's report.
- Produces: `shownText(t)` and `holds(el)` exactly as before Task 1 (`git show <Task 1's commit>~1:scripts/look-proof/measure.mjs`, by name); `paintsBox(cs): boolean`. The walk's in-flow line becomes "shown, not `absolute`, and `holds(node) || paintsBox(cs)`: take its box". Task 5 uses `holds`.

- [ ] **Step 1: Write the failing probe tests.** Replace `counts an in-flow element that holds nothing by its box, as a dot` with:

```ts
it('does not take an in-flow element that holds and paints nothing', () => {
  boxRects = { ...boxRects, dot: at(104, 12, 96, 4) }
  expect(spill('box').spillX).toBe(0)
})
it.each([
  ['a background colour', 'background-color: rgb(136, 136, 136)'],
  ['a border', 'border-top-width: 1px; border-top-style: solid; border-top-color: rgb(136, 136, 136)'],
  ['a box shadow', 'box-shadow: 0px 0px 2px rgb(0, 0, 0)'],
  ['an outline', 'outline-style: solid; outline-width: 1px; outline-color: rgb(0, 0, 0)'],
  ['a background image', 'background-image: linear-gradient(rgb(255, 0, 0), rgb(0, 0, 255))'],
])('counts an in-flow element that holds nothing but paints %s, by its box', (_, style) => {
  document.getElementById('dot')!.setAttribute('style', style)
  boxRects = { ...boxRects, dot: at(104, 12, 96, 4) }
  expect(spill('box').spillX).toBe(4)
})
it('takes no transparent background and no border of style none as paint', () => {
  document.getElementById('dot')!.setAttribute('style', 'background-color: rgba(0, 0, 0, 0); border-top-width: 1px; border-top-style: none')
  boxRects = { ...boxRects, dot: at(104, 12, 96, 4) }
  expect(spill('box').spillX).toBe(0)
})
```

  Rename `counts an in-flow element by its box, though its only text is for screen readers` to `does not take an in-flow element that paints nothing and whose only text is for screen readers`, expecting `spillX` 0. The relative-or-sticky probe stays as is (`#nudge` paints). In the live clip test `div#ghost` leaves the found list and gets `expect(all.find((c) => c.path === 'div#ghost')?.spillX).toBe(0)`; `div#dot` stays at 4.

- [ ] **Step 2: See them fail.** `npx vitest run test/look-proof-probes.test.ts`. Expected: FAIL on the first, the last and the renamed test; the five paint cases pass already.

- [ ] **Step 3: Implement `paintsBox`** in `collectClips`. True when any holds on the computed style: `backgroundColor` does not match `/^transparent$|^rgba\(.*,\s*0\)$|\/\s*0\)$/` (`collectControls`'s `CLEAR`); `backgroundImage` is not `none`; for a side among Top, Right, Bottom, Left, `parseFloat(border<Side>Width) > 0`, `border<Side>Style` is neither `none` nor `hidden`, and `border<Side>Color` is not clear; `boxShadow` is neither `none` nor `''`; `outlineStyle` is not `none` and `parseFloat(outlineWidth) > 0`. The element is judged by its border box. Put `shownText`, `held` and `holds` back unchanged; comments: "any other in-flow element by its box, when it holds one of these or paints".

- [ ] **Step 4: Run** Task 1 Step 6's fast list, `npm run typecheck`, then the live test `counts a clip where content passes` as in Task 1 Step 7. Expected: PASS.

- [ ] **Step 5: Commit** `look: the clip check counts an element that holds nothing only where it paints`.

---

### Task 5: an element taken for its paint alone is cut first at a hiding ancestor

Built only for `Arm: paint and ancestor`, after Task 4.

**Files:**
- Modify: `scripts/look-proof/measure.mjs` (`spillOf`)
- Test: `test/look-proof-probes.test.ts` (the clips describe), `test/look-proof-live.test.ts` (the clip test)

**Interfaces:**
- Consumes: Task 4's `holds` and `paintsBox`.
- Produces: `outer`, computed once per box in `spillOf`: unbounded, then narrowed, for each ancestor of the box up to `doc.documentElement`, to that ancestor's padding box on x when its `overflowX` is `hidden` or `clip`, and on y likewise (the padding box as the walk computes it for a cutting descendant). An element taken because `paintsBox` is true and `holds` is false is taken with its clip narrowed by `outer`; text, carriers and elements that hold content are taken as before.

- [ ] **Step 1: Write the failing probe tests.** Each starts with the frame set-up: `const frame = document.querySelector('main')!`, `frame.id = 'frame'`, `frame.setAttribute('style', 'overflow-x: hidden; overflow-y: hidden')`, `boxRects.frame = at(100, 400)`, `define('frame', { clientWidth: 100, clientHeight: 400 })`.

```ts
it('cuts an element that holds nothing at the edge of an ancestor that hides its overflow', () => {
  // the frame set-up
  document.getElementById('dot')!.setAttribute('style', 'background-color: rgb(136, 136, 136)')
  boxRects = { ...boxRects, dot: at(104, 12, 96, 4) }
  expect(spill('box').spillX).toBe(0)
  define('frame', { clientWidth: 102, clientHeight: 400 })
  expect(spill('box').spillX).toBe(2)
})
it('still counts text an ancestor cuts, as before', () => {
  // the frame set-up
  textRects = { box: at(112) }
  expect(spill('box').spillX).toBe(12)
})
```

  In the live clip test add `<div id="frame" style="width:100px;overflow:hidden"><div id="hang" style="width:100px"><span style="display:inline-block;margin-left:96px;width:8px;height:8px;background:#888"></span></div></div>`. The sorted list found becomes `['button#badge', 'button#spill', 'div#contents', 'div#cut', 'div#dot', 'div#frame', 'div#left', 'div#tall', 'div#top', 'div#wide']` (`div#frame` is cut and judged by size as today), and `expect(all.find((c) => c.path === 'div#frame > div#hang')?.spillX).toBe(0)`.

- [ ] **Step 2: See them fail.** `npx vitest run test/look-proof-probes.test.ts`. Expected: the first FAILS (4); the second passes and guards text.

- [ ] **Step 3: Implement** `outer` as the Interfaces block says, with the comment "what a hiding ancestor cuts is reported at that ancestor by its size".

- [ ] **Step 4: Run** as in Task 4 Step 4. Expected: PASS.

- [ ] **Step 5: Commit** `look: an element that holds nothing is cut first at an ancestor that hides its overflow`.

---

### Task 6: the README says what the two checks count

Carries out the issue's README item.

**Files:**
- Modify: `scripts/look-proof/README.md:43-73`, `:552-558`
- Test: `test/look-proof-live.test.ts:869-876` (`describe('README')`, a fast block)

**Interfaces:**
- Consumes: the arm in Task 2's report; the rules as the Interfaces blocks of Tasks 1, 3, 4 and 5 state them.
- Produces: no code name. The by-eye list stays at sixteen items.

- [ ] **Step 1: Write the failing test** in `describe('README')`:

```ts
it('names the live tests of the clip and overlap rules, and leaves dots and bars to the tool', () => {
  const start = README.indexOf('## What the clip and overlap checks count')
  const part = README.slice(start, README.indexOf('\n## ', start + 1)).replace(/\s+/g, ' ')
  for (const name of [
    'skips a control scrolled under a sticky or a fixed bar, and still reports two controls drawn over each other',
    'counts a clip where content passes the edge of a box that cuts nothing, and not a handle or a drawn line',
    'reports a control scrolled under a floating button whose wrapper paints nothing, and not one under a bar that paints itself',
  ]) expect(part).toContain(name)
  expect(part).toContain('spillByX')
  expect(part).toContain('an absolutely positioned descendant with no text')
  expect(part).not.toContain('an in-flow element with no text, image or control in it')
  const item = README.slice(README.indexOf('\n14. **'), README.indexOf('\n15. **')).replace(/\s+/g, ' ')
  expect(item).not.toMatch(/a dot, a bar or a rule/)
})
```

- [ ] **Step 2: See it fail.** `npx vitest run test/look-proof-live.test.ts -t "names the live tests"`. Expected: FAIL.

- [ ] **Step 3: The clip paragraph.** Rewrite its sentences on what counts:
  - The content list (text by its rects; an image, svg, canvas, video or form control by its box) ends, for `Arm: simple`, with "and any in-flow element, by its box, whatever it holds: a status dot, a progress fill, a divider or a swatch counts as text does"; for the paint arms, with "and an in-flow element that holds one of these or paints, by its box: a background colour or image, a border, a box shadow or an outline (a status dot, a progress fill, a divider, a swatch). One that holds and paints nothing does not count. A shadow or an outline is judged by the element's box, not by how far it reaches."
  - Every arm: an element positioned `relative` or `sticky` is in flow. The "does not count" list reads: an absolutely positioned descendant with no text of its own, such as the sidebar's resize handle; a pseudo-element; a fixed descendant. It loses the in-flow element with no text, image or control. For `Arm: simple` only, "Text the app hides for screen readers does not make an element hold text" becomes "... is not counted". Add: each finding also gives `spillByX` and `spillByY`, the path of the element whose box or text passes that edge farthest (for text, the element holding it), `null` when nothing passes or the axis was judged by size alone.
  - `Arm: paint and ancestor`, also: "An element counted only for its paint is cut first at the edge of any ancestor of the box whose overflow on that axis is hidden or clip; what that ancestor cuts is reported at the ancestor, by its size."

- [ ] **Step 4: The overlap paragraph.** Add: "A bar counts only through its own paint: what a control inside it paints, or anything inside that control, does not count. So a fixed wrapper with no background around a floating button is not a bar, and a control scrolled under that button is still an overlap." Add Task 3's live test to the sentence naming the live tests.

- [ ] **Step 5: By-eye item 14.** Heading: `**A handle or a drawn line that leaves its box**`. Keep the resize handle, Plan flow's connector lines and words drawn by `::before` or `::after`; drop the dots, bars and rules. For the paint arms add "and a shadow or an outline that reaches past a box's edge" to what a person looks at. "Why not the tool": "an absolutely positioned or fixed element with no text and a pseudo-element are decoration to the clip check", and for the paint arms "and it judges an element by its box, not by how far its shadow or outline reaches".

- [ ] **Step 6: Run** `npx vitest run test/look-proof-live.test.ts` (the switch off: only the fast blocks run). Expected: PASS, `numbers sixteen things` included.

- [ ] **Step 7: Commit** `look: the README says what the clip and overlap checks now count`.

---

### Task 7: real spills, TODAY and the final proof

Carries out "one full run passes, and `TODAY` changes only by lines this issue names", with the P13 exception.

**Files:**
- Modify (only for kind A groups of added lines, or added overlap lines): `public/style.css` (one rule per fixed group); `test/look-proof-live.test.ts` (`TODAY` and its constants); `scripts/look-proof/README.md` (case parts under "What each case fails on look/1", 189-494, and their "Lines in `TODAY`")
- Test: `npm run test:look-proof -- --reporter=default`

**Interfaces:**
- Consumes: Task 2's report; Tasks 3 to 6 as built.
- Produces: `TODAY` equal to what the run finds: `look/1`'s lists plus the lines recorded here.

Who restyles what, among the steps not yet in `look/1` when this task runs (`git log origin/look/1 --oneline` shows which have merged):

| Step | What it restyles |
|---|---|
| 14 green | done marks and green words |
| 15 to 17 type | font sizes, weights, the activity figure |
| 18 corners | corner radii |
| 19 to 22 controls | fields, main and quiet buttons, answer tiles, key caps, counts, the segmented control |
| 23 and 24 marks | project dots and discs (`.rail-dot`, `.qt-dot`, `.pl-dot`, `.pdot`, `.proj-dot`, `.find-dot`, `.sc-dot`, `.nrow-proj`, `.project-disc`) and the ribbon (`.dash-ribbon-bar`, `.dash-ribbon-lane`, `.dash-ribbon-mark`) |
| 25 and 26 plan picture | `.plan-bar`, `.plan-seg`, `.pl-bar`, `.sc-bar`, `.step-mark`, `.mission-node`, `.row-glyph`, the `[data-state]` bars |

- [ ] **Step 1: Each kind A group of added lines.** With a one-rule fix and no owning step in the table, fix it in `public/style.css`. Otherwise record its lines: one constant per element, built like `CARD_CLIPPED` (`inStates([...states], \`clip ${PATH}\`)`), in the lists of exactly the combinations Task 2 found, commented `// a spill the clip check did not measure before issue 834; step <N> (<name>) owns it`; add a Clipping bullet to the case part of the README and update its "Lines in `TODAY`".

- [ ] **Step 2: Check each fix alone.** Every test file that reads the stylesheet: `npx vitest run $(grep -l "style.css" test/*.ts) --maxWorkers=2` (25 files on `look/1` as cut; the live file runs only its fast blocks with the switch off). Expected: PASS. Then the case with the most lines of that group, `AGENT_INBOX_LOOK_PROOF=1 npx vitest run test/look-proof-live.test.ts -t "proves <case> in <view>"`, in the background. Expected: the group's lines are gone.

- [ ] **Step 3: Take `look/1` in again** if it moved, then `npx vitest run test/look-proof-live.test.ts test/look-proof-cases.test.ts test/look-proof-findings.test.ts --maxWorkers=2` and `npm run typecheck`. Expected: PASS, `the README states how many lines each case has in TODAY` included.

- [ ] **Step 4: Run every case.** `npm run test:look-proof -- --reporter=default > "$TMPDIR/p834-final.txt" 2>&1` in the background; wait on its pid. Expected: 60 tests pass over 112 combinations. Each failed `proves <case> in <view>` keeps its folder; read its new lines from the diff, or, if the diff is cut short, compare the paths in each measure step's `failures` of its `report.json` (in the form `<state>: clip <path>` or `<state>: overlap <a> and <b>`) with that combination's `TODAY` list.
  - An added clip line (from a piece merged after Task 2): sort it by Task 2 Steps 4 and 5; kind B, C or D means stop and report.
  - An added overlap line comes from Task 3: a bar whose own layers paint nothing holds a control drawn over a control scrolled under it, so the one under shows around it. It is a real overlap: fix it or record it as Step 1 says (built like `CARD_CLIPPED`, with `overlap <a> and <b>`); neither means stop and report.
  - A missed press: rerun that case once with `-t`, report it.
  - Anything recorded or fixed here: run each case it touches once more with `-t "proves <case> in <view>"`. Expected: PASS. The full run plus those reruns are the proof.

- [ ] **Step 5: Commit**, only if Steps 1 to 4 changed a file: one commit per stylesheet fix (`look: <what the fix does>`), then one for `TODAY` and the README counts (`look: TODAY lists the spills and overlaps the checks now find`). The pull request text holds: the two rules; Task 2's totals, table (no local paths) and arm; every line added to `TODAY` by element, combination and owning step, or "none"; every stylesheet fix; the fast test output; the full run's count and pass; any missed press (issue 836); that no case, seed, other measure or `proof.mjs` changed; issues 834 and 818.

---

## What this pull request needs from the others

- The marks pull request (steps 23 and 24) and the plan picture (steps 25 and 26) draw new dots, discs and bars; their proof runs wait for this to merge into `look/1`.
- Green, type, corners and controls merge into `look/1` meanwhile. Nothing here depends on their `TODAY` counts or case steps: Tasks 2 and 7 take `look/1` in and work from what `TODAY` holds on the day.
- The coordinator decides an `Arm: stop` and runs the gate's own full run.

## Rulings made in this plan (the coordinator can change any)

1. Ruling: the simple rule and its measurement open the plan; the bar rule follows, and the final run proves both - the issue and C15 ask to measure first - cost: an overlap line from the bar rule shows only in the final run (Task 7 Step 4). (the design says)
2. Ruling: the measuring run is `proof.mjs run`, not the live test - the live test deletes a passing combination's folder, so a `TODAY` line that a dot now decides could not be read - cost: a few rows compared with `TODAY` by hand. (our call)
3. Ruling: a row is affected only when its `spillBy` element holds no text, image or control - the new spill is a maximum over a superset, so a row a holder decides keeps its old value - cost if wrong: none, the final run compares every line. (our call)
4. Ruling: `relative` and `sticky` elements are in flow and count; only `absolute` and `fixed` ones with no text are decoration - C10's examples are absolute, fixed or a pseudo-element - cost if wrong: a relative dot past an edge is reported. (our call)
5. Ruling: the simple rule deletes `holds`; Task 4 restores it only for kind B or C - C10's text and C15's "less code" - cost if wrong: one restore. (the decisions say)
6. Ruling: `spillByX` and `spillByY` stay in the tool - a box path does not say which dot passes, and the disc and bar pieces need it too - cost: two report fields. (our call)
7. Ruling: the kinds and the `Arm:` line decide Tasks 4 and 5; kind D stops the build - two accepted findings in one mechanism forbid an unplanned third patch - cost: a wait. (our call)
8. Ruling: an element is judged by its border box; a shadow or outline past it is a by-eye item - cost if wrong: such a shadow goes unreported. (our call)
9. Ruling: Task 5 cuts only at `hidden` or `clip` ancestors and only elements taken for their paint, and is built only with Task 4 - a scroller's content is reachable, text keeps today's lines - cost if wrong: a dot cut at a scroller's edge is reported. (our call)
10. Ruling: a one-rule fix edits one existing selector's block in `public/style.css`, at most three declarations, no script, on a selector no unmerged step restyles, so `surfaces.json` does not change - the P13 exception is for lines a later step owns - cost: a spill with neither stops the build for one ask. (our call)
11. Ruling: `paints()` ignores paint from a control inside the bar and from inside that control, and still stops on `opacity` 0 at every layer; a bar inside a link keeps its own paint - the issue's fix - cost if wrong: a bar painted only by its controls is no bar. (the design says)
12. Ruling: an overlap line the bar rule adds is real and follows kind A's fix-or-owner rule - the bar's own layers paint nothing, so the control under it shows - cost: one line or one rule. (our call)
13. Ruling: the live test's empty scroll-making blocks become absolute - else the simple rule counts them - cost: none. (our call)

### Findings not taken

None: every finding of the check was true and is fixed above.

## Self-review notes

- Coverage: part 1 by Tasks 1, 2, 4 and 5, the measurement before any narrower rule, both arms written out; part 2 by Task 3 with a probe and a live wrapped floating button; failing tests first; one full run at the end (Task 7); README and item 14 (Task 6).
- Tests said to fail are new or renamed; the renamed ones and `describe('README')` exist on `look/1`. Names agree across tasks (`spillByX`, `spillByY`, `paintsBox`, `holds`, `outer`, Task 3's live test name in Task 6).
- jsdom 29.1.1: unset `border-top-width` is `medium`, `box-shadow` `''`, `outline-style` `none`, `background-color` `rgba(0, 0, 0, 0)`. The two fast probe files pass today (167 tests). 58 live-file tests today, 60 after; 25 test files read the stylesheet.
- Unsure: how many rows Task 2 marks affected (nobody has run the rule); whether an unpainted sticky element with controls (the rail) has a control scrolled under it in some case (Task 7 Step 4 handles it); the live pages' numbers are worked by hand.
