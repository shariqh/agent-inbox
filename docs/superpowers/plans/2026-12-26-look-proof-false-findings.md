# Look release 1: the proof tool stops reporting four false findings. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One small pull request, `look/1-proof-false-findings` into `look/1`, that corrects the proof tool's clip and overlap measures so the 130 false lines of `TODAY` (sidebar resize handle, Plan flow's connector line, two controls scrolled under a sticky bar) go, and every other line stays exactly. Task 5, added after the first full run, makes it five kinds and 166 lines (the close button of an open card), and completes the clip rule with the top and left edges.

**Architecture:** The page functions keep returning plain data and the pure functions keep doing all the judging (the rule in the header of `scripts/look-proof/measure.mjs`). `collectClips` adds, per box, how far content passes its right and bottom padding edges (`spillX`, `spillY`); `clippedText` counts an axis whose overflow is `visible` only when that spill is over the tolerance. `collectControls` adds, per control, the parts of it that a sticky or fixed bar draws over after a scroll (`covered`); `overlappingPairs` skips a pair whose crossing lies wholly inside such a part. Both new fields ride the existing channel (`page.evaluate(fn, ...args)` in `proof.mjs`, lines 536-537); `proof.mjs` does not change.

**Tech Stack:** Node 24 ES modules, Vitest 4 (`npx vitest run <file>`), jsdom 29.1.1 for the probe tests, `tsc --noEmit` (`npm run typecheck`), headless Chrome 159.0.8154.113 for the live tests.

**Spec:** The coordinator's ruling C10 of the release 1 build decisions (with C11 and P13), quoted in the Global Constraints, and the audit of `TODAY` on the new tokens, which found the cause of each of the four kinds; the causes are restated in "What the page shows today". The numbers below come from the tokens as merged into `look/1` (`c35fa20`) and their proof report.

## Global Constraints

- C10, verbatim: "the clip measure counts a box only when text, an image or an in-flow descendant passes its edge or is cut by it", "the overlap measure counts a pair only when both controls can be hit where they cross", "Its proof run removes the 130 lines and adds none".
- P13: no pull request adds a line to `TODAY`. The finding strings (`<state>: clip <path>`, `<state>: overlap <a> and <b>`) and `test/look-proof-findings.ts` do not change.
- No case file, seed, other measure, `proof.mjs` or app file (`public/`, `electron/`, `src/`) changes.
- Page functions stand alone: no imports and no outer names (`test/look-proof-probes.test.ts` runs them as source text). The `clippedAway` copies stay byte-identical (the probe test `every page function has the same clippedAway`).
- Hidden-for-screen-reader text is never measured. A press that did not land is a real failure: run that combination again once and report it; never change a rule, a case or a list to get past it.
- One proof command at a time; the tool takes the lowest free port in 4400-4499. A full live run takes about 18 minutes and prints `<case> <view> <theme> <size>: N presses, M rebuilt`.
- Public repository: fixture names only (garden, kitchen, orchard; laptop, studio; owner@example.com; /Users/owner/...), no person names, "the owner", they/them, no em or en dashes. Never commit a report, a pids file or a picture.
- Workers run only the test files their task names plus `npm run typecheck`. No `rm` (move to `~/.Trash`), no inline `bash -c` or `sh -c`, no foreground sleep, never `pkill`, `killall` or a kill by pattern (stop only a recorded pid after `ps -o pid=,command= -p <pid>`). Tests and runs keep state in `$TMPDIR`. Scratch files start `p-ff-`.
- Commit subjects start with `look-proof:` and carry no issue number; each commit ends with the session's attribution lines.

## Review Focus

1. **Text cut by a child, counted past the outer box**: an ellipsis keeps its full text rect, which would keep `SIDEBAR`. Test: Task 1 probe `cuts text at the edge of a child that hides its overflow`.
2. **A form control's own clip lost**: its content is in the browser's shadow tree. Tests: Task 1 probe `measures no spill for a box that is itself a form control ...`, pure `judges a visible axis as before when its spill was not measured`.
3. **`-Infinity` reaching Node as `null`** through JSON, read as "not measured". Test: Task 1 probe `gives 0, not -Infinity, ...`.
4. **A pair only partly under the bar** must stay. Test: Task 2 pure `still reports the pair when the bar covers only part of the crossing`.
5. **A page without `elementFromPoint`** (jsdom) must not throw. Test: Task 2 probe `covers nothing where the page has no elementFromPoint, ...`.
6. **A `display: contents` wrapper** has no box, so `checkVisibility()` is false for it (CSSOM View, checkVisibility step 1, drafts.csswg.org/cssom-view, read 2026-12-26): the walk must pass through it, not skip its subtree. Test: Task 1 probe `walks through a display: contents wrapper`.
7. **A bar that hides nothing**: a sticky element at rest on an unscrolled page, a transparent or `opacity: 0` layer, or a fixed control (a floating button) must not count as a bar. Tests: Task 2 probes `takes no bar on a page nothing scrolled`, `takes no bar that paints nothing, nor one that is a control`.

---

## What the page shows today (worked out from `public/style.css`, `public/index.html`, `public/app.js` and the report)

| Line kind | Box and its overflow | What passes the padding edge | New rule |
|---|---|---|---|
| SIDEBAR (88) | `aside.sidebar-shell`, 220 px with a 1 px right border, visible (style.css 1043-1053); x 225 in 219 | only `#sidebarResize`, a textless, childless `div` (index.html 83), `position: absolute; inset: 0 -6px 0 auto` (1082): 219 + 6 | gone |
| FLOW_ROOT (12) | `div.mission-root-column`, visible; x 240 in 220, 200 in 180 | only its `::after` line, `right: -20px` (460); the card inside is `width: 100%` | gone |
| KEYBOARD (6) | `button#keyboardHelp` in `header#topbar`, sticky, z-index 20 (1348) | `button.row-expand` lies under the bar | gone |
| MASTHEAD (24) | at 1000x700 `.sidebar-shell` is sticky, z-index 30 (3330) | the panel's reply box and Send lie under it | gone |
| OUTCOMES card, list | visible (2034-2040, 2282), not hidden as the brief says; y 140 in 90, 110 in 60 | `.dashboard-empty`, in flow, `min-height: 110px` (2311), holding an svg or text (app.js 4408-4409): 50 px past | kept |
| every REPLY kind | `textarea.reply-input`, `overflow-y: hidden` (550) | cut | kept as today |
| CARD_CLOSE, ASK_CLOSE | `button.nrow-card-close`: 32 px, 1 px border, no padding, grid centred, `×` (app.js 9956) at 28 px (1669); y 32 in 30 | the glyph's line box, about 34 px centred in 30: about 2 px past the bottom | kept |
| GUEST_NOTE | `td.row-note.has-who`, `overflow: hidden` (958) | cut | kept as today |

Rows that move and every contrast line come from other measures, which this pull request does not touch.

Both rules only ever remove a finding (each adds a condition to an existing one), so no combination can gain a line unless a page function throws.

## File Structure

| File | Change | Task |
|---|---|---|
| `scripts/look-proof/measure.mjs` | `clippedText` (372-385), `collectClips` (1194-1257); `overlappingPairs` (355-369), `collectControls` (1124-1190) | 1, 2 |
| `scripts/look-proof/measure.d.mts` | `ClipSample` and `clippedText`'s result (80-93); `ControlSample` (77-78) | 1, 2 |
| `test/look-proof-measure.test.ts` | `describe('clippedText')`, `describe('overlappingPairs')` | 1, 2 |
| `test/look-proof-probes.test.ts` | two new describes | 1, 2 |
| `test/look-proof-live.test.ts` | two new real-Chrome tests (Tasks 1, 2); a README test (Task 3); `TODAY` (Task 4) | 1-4 |
| `scripts/look-proof/README.md` | what the two checks count, the by-eye list (Task 3); the case parts and counts (Task 4) | 3, 4 |

---

### Task 1: the clip measure counts what carries content

**Files:**
- Modify: `scripts/look-proof/measure.mjs` (`clippedText`, `collectClips`)
- Modify: `scripts/look-proof/measure.d.mts` (`ClipSample`, `clippedText`)
- Test: `test/look-proof-measure.test.ts`, `test/look-proof-probes.test.ts`, `test/look-proof-live.test.ts`

**Interfaces:**
- Produces: `ClipSample` gains the optional fields `spillX?: number | null; spillY?: number | null` (optional, so the existing `entry()` helper and samples without them still type-check), `clippedText`'s result gains them as required `spillX: number | null; spillY: number | null`. They hold how far, in CSS px, the farthest content passes the box's right (bottom) padding edge, `0` when nothing does, `null` when not measured (that axis's computed overflow is not `visible`, or the box is itself `input, textarea, select, img, svg, canvas, video, iframe, embed, object`). `clippedText(entries, tol = 1)` returns each item with `spillX` and `spillY` added (`e.spillX ?? null`). The finding strings do not change.

- [ ] **Step 1: Write the failing pure tests** in `describe('clippedText')`, using the existing `entry()` helper:

```ts
it('still flags a cut axis, whatever passes its edge', () => {
  expect(clippedText([entry({ scrollWidth: 120, spillX: 0 })])[0]?.axes).toEqual(['x'])
})
it('flags a visible axis only when content passes the padding edge by more than 1 px', () => {
  const visible = { overflowX: 'visible', overflowY: 'visible', scrollWidth: 120 }
  expect(clippedText([entry({ ...visible, spillX: 0 })])).toEqual([])
  expect(clippedText([entry({ ...visible, spillX: 1 })])).toEqual([])
  expect(clippedText([entry({ ...visible, spillX: 1.5 })])[0]).toMatchObject({ axes: ['x'], spillX: 1.5, spillY: null })
})
it('no longer flags the sidebar, whose resize handle holds nothing, nor Plan flow\'s root column, whose line is drawn by ::after', () => {
  const sidebar = entry({ path: 'aside.sidebar-shell', overflowX: 'visible', overflowY: 'visible', scrollWidth: 225, clientWidth: 219, scrollHeight: 900, clientHeight: 900, spillX: 0, spillY: 0 })
  const root = entry({ path: 'div.mission-root-column', overflowX: 'visible', overflowY: 'visible', scrollWidth: 240, clientWidth: 220, spillX: 0, spillY: 0 })
  expect(clippedText([sidebar, root])).toEqual([])
})
it('still flags the close button, whose glyph passes its bottom edge by 2 px, and an in-flow child 50 px past', () => {
  const close = entry({ path: 'button.nrow-card-close', overflowX: 'visible', overflowY: 'visible', scrollWidth: 30, clientWidth: 30, scrollHeight: 32, clientHeight: 30, spillX: 0, spillY: 2 })
  const card = entry({ path: 'section.dashboard-outcomes', overflowX: 'visible', overflowY: 'visible', scrollHeight: 140, clientHeight: 90, spillX: 0, spillY: 50 })
  expect(clippedText([close, card]).map((c) => [c.path, c.axes])).toEqual([['button.nrow-card-close', ['y']], ['section.dashboard-outcomes', ['y']]])
})
it('judges a visible axis as before when its spill was not measured', () => {
  expect(clippedText([entry({ overflowX: 'visible', scrollWidth: 120, spillX: null })])).toHaveLength(1)
  expect(clippedText([entry({ overflowX: 'visible', scrollWidth: 120 })])).toHaveLength(1)
})
it('judges each axis on its own overflow and spill', () => {
  expect(clippedText([entry({ overflowX: 'visible', scrollWidth: 120, spillX: 0, scrollHeight: 40, spillY: null })])[0]?.axes).toEqual(['y'])
})
```

- [ ] **Step 2: Write the failing probe tests** in a new `describe('collectClips: how far content passes the edge')` in `test/look-proof-probes.test.ts`. jsdom has no layout: stand in a rect per element id (`vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) { return RECTS[this.id] ?? ZERO })`), `clientWidth`, `clientHeight`, `scrollWidth`, `scrollHeight` by `Object.defineProperty` on `#box`, and `window.Range.prototype.getClientRects` (jsdom 29.1.1 has none; checked) assigned to return `[TEXT[this.startContainer.parentElement.id]]` when that id has an entry, `[]` otherwise, deleted in `afterEach`. jsdom computes `overflow-x`, `overflow-y` and `position` from longhands with defaults `visible` and `static`, but does not expand the `overflow` shorthand (checked in 29.1.1), so the fixture writes longhands. Fixture, inside `<main>`:

```html
<div id="box">Beds<span id="handle" style="position: absolute"></span><div id="kid">Loam</div>
  <span id="badge" style="position: absolute">12</span><span id="gone" style="display: none">Gone</span>
  <span id="toast" style="position: fixed">Saved</span>
  <div id="cut" style="overflow-x: hidden; overflow-y: hidden"><span id="long">A long note</span></div>
  <svg id="pic"></svg><span id="sr" class="vh" style="position: absolute; clip-path: inset(50%)">for screen readers</span>
  <span id="wrap" style="display: contents"><span id="inner">Rows</span></span>
  <div id="icon"><span id="iconsr" style="position: absolute; clip-path: inset(50%)">Close</span></div></div>
<div id="hid" style="overflow-x: hidden; overflow-y: hidden">x</div><textarea id="ta">Soil</textarea>
```

jsdom 29.1.1 has no `checkVisibility` (checked: `typeof` is `undefined`), so `rendered` passes `#wrap` there and would hide the defect Chrome has. The describe assigns `Element.prototype.checkVisibility = function (this: Element) { return getComputedStyle(this).display !== 'contents' }` (CSSOM View step 1: no box, `false`) and deletes it in `afterEach`.

TEXT rects are whole rects with width and height above 0 ("right 112" is left 0, top 0, right 112, bottom 16, width 112, height 16). `#box` is 100 x 20 at (0, 0) with `clientWidth` 100, `clientHeight` 20, `scrollWidth` 140, `scrollHeight` 40; every other element and text has an empty rect (`left`, `top`, `right`, `bottom`, `width`, `height` all 0) unless the test gives one. Each test moves one thing past the edge and reads `spill('#box')`, the sample of `div#box` from `clips(window, 'main', [])`. Tests and assertions:
- `gives 0, not -Infinity, for a box whose only overflow is decoration`: `#handle` at right 140, `#toast` at right 300, `#gone` at right 300, `#sr` text at right 300: `{ spillX: 0, spillY: 0 }`.
- `counts the box's own text, a descendant's text, and a positioned descendant's text`: TEXT for `box` right 112 gives `spillX` 12; TEXT for `badge` right 130 gives 30 (and `badge`'s own rect alone, with no text past, gives 0).
- `counts an in-flow descendant that holds text, and an svg`: `#kid` rect bottom 35 gives `spillY` 15; `#pic` rect right 125 gives `spillX` 25.
- `cuts text at the edge of a child that hides its overflow`: TEXT for `long` right 160; `#cut` has no text of its own and an empty rect apart from `left` 0, and `clientWidth` by `Object.defineProperty` (`configurable: true`): `clientWidth` 100 gives `spillX` 0; `clientWidth` 110 gives `spillX` 10, which can only come from the text cut at `#cut`'s padding edge.
- `walks through a display: contents wrapper`: TEXT for `inner` right 130 gives `spillX` 30 (with the `checkVisibility` stand-in above; without the fix the walk skips `#wrap` and gives 0).
- `does not take an in-flow element whose only text is for screen readers`: `#icon` rect right 150, TEXT for `iconsr` right 150: `spillX` 0.
- `measures no spill for a box that is itself a form control or an image, or on an axis that is cut`: with `scrollWidth` set on `#hid` and `#ta`, their samples have `spillX: null`; `#ta` also `spillY: null`.

- [ ] **Step 3: Run them to see them fail.** `npx vitest run test/look-proof-measure.test.ts test/look-proof-probes.test.ts`. Expected: FAIL on the new tests only (no `spillX` in samples; `clippedText` flags the decoration shapes).

- [ ] **Step 4: Implement.** In `clippedText`, an axis counts when, as today, its scroll size passes its client size by more than `tol` and its overflow is not `auto` or `scroll`, and also when its overflow is not `visible`, or its spill is `null`/`undefined`, or its spill is over `tol`. Add `spillX` and `spillY` to each result. Update its comment ("Entries whose content is larger than they are on an axis that does not scroll, where that content is cut, or passes an uncut edge by more than `tol`").

In `collectClips`, after `rendered`, add the walk below and put `spillX`, `spillY` in each pushed sample. Measure an axis only when its computed overflow does not match `CUT` and the box does not match `SHADOWED`; otherwise `null`. Update the doc comment above the function to say what `spillX` and `spillY` hold.

```js
const CARRIES = 'img, svg, canvas, video, iframe, embed, object, input, textarea, select, button, meter, progress'
const SHADOWED = 'input, textarea, select, img, svg, canvas, video, iframe, embed, object'
const CUT = /^(hidden|clip|auto|scroll)$/
// a text node counts when it is not blank, its parent is not clipped away (screen-reader text) or hidden, and it has a rect
const shownText = (t) => {
  if (t.data.trim() === '' || clippedAway(t.parentElement) || win.getComputedStyle(t.parentElement).visibility === 'hidden') return false
  const range = doc.createRange()
  range.selectNodeContents(t)
  return typeof range.getClientRects === 'function' && [...range.getClientRects()].some((q) => q.width > 0 && q.height > 0)
}
const held = new Map()
const holds = (el) => {
  if (!held.has(el)) {
    const texts = doc.createTreeWalker(el, 4) // NodeFilter.SHOW_TEXT
    let found = [...el.querySelectorAll(CARRIES)].some(rendered)
    while (!found && texts.nextNode()) found = shownText(texts.currentNode)
    held.set(el, found)
  }
  return held.get(el)
}
// how far content passes the box's right and bottom padding edges, never below 0 (JSON has no -Infinity): text by its
// rects, a carrier by its box, an in-flow element that holds either by its box; cut at any descendant that cuts;
// a display: contents wrapper has no box (checkVisibility() is false for it), so the walk passes through it
const spillOf = (box) => {
  const r = box.getBoundingClientRect()
  const right = r.left + box.clientLeft + box.clientWidth
  const bottom = r.top + box.clientTop + box.clientHeight
  let x = 0
  let y = 0
  const take = (t, clip) => {
    const r2 = Math.min(t.right, clip.right)
    const b2 = Math.min(t.bottom, clip.bottom)
    if (!(r2 > Math.max(t.left, clip.left) && b2 > Math.max(t.top, clip.top))) return
    x = Math.max(x, r2 - right)
    y = Math.max(y, b2 - bottom)
  }
  const walk = (el, clip) => {
    const seen = win.getComputedStyle(el).visibility !== 'hidden'
    for (const node of el.childNodes) {
      if (node.nodeType === 3) {
        if (!seen || node.data.trim() === '' || clippedAway(el)) continue
        const range = doc.createRange()
        range.selectNodeContents(node)
        if (typeof range.getClientRects === 'function') for (const t of range.getClientRects()) take(t, clip)
        continue
      }
      if (node.nodeType !== 1) continue
      const cs = win.getComputedStyle(node)
      if (cs.display === 'contents') {
        if (!clippedAway(node)) walk(node, clip)
        continue
      }
      if (cs.display === 'none' || cs.position === 'fixed' || !rendered(node)) continue
      const nr = node.getBoundingClientRect()
      const shown = cs.visibility !== 'hidden'
      if (node.matches(CARRIES)) {
        if (shown) take(nr, clip)
        continue
      }
      if (shown && cs.position !== 'absolute' && holds(node)) take(nr, clip)
      const inner = { ...clip }
      if (CUT.test(cs.overflowX)) {
        inner.left = Math.max(clip.left, nr.left + node.clientLeft)
        inner.right = Math.min(clip.right, nr.left + node.clientLeft + node.clientWidth)
      }
      if (CUT.test(cs.overflowY)) {
        inner.top = Math.max(clip.top, nr.top + node.clientTop)
        inner.bottom = Math.min(clip.bottom, nr.top + node.clientTop + node.clientHeight)
      }
      walk(node, inner)
    }
  }
  walk(box, { left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity })
  return { x, y }
}
```

Call `spillOf` once per sample that needs an axis measured. In `measure.d.mts`, add the two fields to `ClipSample` as optional (`spillX?: number | null`) and to `clippedText`'s result type as required, each with a one-line comment.

- [ ] **Step 5: Run the fast tests.** `npx vitest run test/look-proof-measure.test.ts test/look-proof-probes.test.ts test/look-proof-cli.test.ts` and `npm run typecheck`. Expected: PASS (the CLI test's stubbed `collectClips: () => []` is untouched; `every page function has the same clippedAway` still passes).

- [ ] **Step 6: Write the real-Chrome test** in `describe.skipIf(off)('look-proof in a real headless Chrome', ...)` of `test/look-proof-live.test.ts`, after `skips text the app hides for screen readers only, ...`, in that file's style (`chromeWith`, 60 s timeout):

```ts
it('counts a clip where content passes the edge of a box that cuts nothing, and not a handle or a drawn line', async () => {
  // the app's own close button, as public/style.css writes it, at the 28 px page size the tokens give it
  const close = /\.nrow-card-close \{[^}]*\}/.exec(readFileSync(join(REPO, 'public', 'style.css'), 'utf8'))?.[0]
  expect(close).toMatch(/font-size: var\(--fs-page\)/)
  const page = await chromeWith(`<!doctype html><body style="margin:0;font:14px/1.5 sans-serif">
<style>:root{--fs-page:28px;--app-outline:#888;--radius-control:12px;--app-surface:#fff;--app-text:#000}${close}
.line::after{content:'';position:absolute;top:0;bottom:0;right:-20px;width:2px;background:#888}</style>
<div id="handle" style="position:relative;width:200px">Garden<div style="position:absolute;top:0;bottom:0;right:-6px;width:12px"></div></div>
<div id="line" class="line" style="position:relative;width:200px">Kitchen</div>
<button id="spill" style="width:60px;white-space:nowrap">Compost mix for beds</button>
<div id="wide" style="width:100px"><div style="width:150px">Loam</div></div>
<button id="badge" style="position:relative;width:80px">Soil<span style="position:absolute;right:-14px;top:0">12</span></button>
<div id="cut" style="width:100px;overflow:hidden;white-space:nowrap">A long note that is cut</div>
<div id="contents" style="width:100px"><span style="display:contents"><span style="display:inline-block;width:150px">Rows</span></span></div>
<button class="nrow-card-close">×</button></body>`)
  const all = await page.evaluate(collectClips, 'body', [])
  // the two that cut nothing are still collected (their content is wider than they are), with nothing past the edge
  expect(all.filter((c) => /^div#(handle|line)/.test(c.path)).map((c) => [c.path, c.spillX])).toEqual([['div#handle', 0], ['div#line.line', 0]])
  const found = clippedText(all)
  expect(found.map((c) => c.path).sort()).toEqual(['button#badge', 'button#spill', 'button.nrow-card-close', 'div#contents', 'div#cut', 'div#wide'])
  // the close button: its glyph passes its bottom edge, as in TODAY's 32 px in 30
  const x = found.find((c) => c.path === 'button.nrow-card-close')!
  expect(x.axes).toEqual(['y'])
  expect(x.spillY).toBeGreaterThan(1)
}, 60_000)
```

- [ ] **Step 7: Run it.** `AGENT_INBOX_LOOK_PROOF=1 npx vitest run test/look-proof-live.test.ts -t "counts a clip where content passes" --reporter=default`, then the same with `-t "skips text the app hides"` and `-t "measures nothing in a closed details"` (both read clips of cut boxes). Expected: PASS all three. If the close button's `spillY` is 1 or less, stop and report: the close lines would leave `TODAY`, which C12 gives to step 15. Do not loosen the tolerance.

- [ ] **Step 8: Commit** `look-proof: a box that cuts nothing is clipped only where content passes its edge`.

---

### Task 2: the overlap measure skips a control under a sticky or fixed bar

**Files:**
- Modify: `scripts/look-proof/measure.mjs` (`overlappingPairs`, `collectControls`)
- Modify: `scripts/look-proof/measure.d.mts` (`ControlSample`)
- Test: `test/look-proof-measure.test.ts`, `test/look-proof-probes.test.ts`, `test/look-proof-live.test.ts`

**Interfaces:**
- Produces: `ControlSample` becomes `{ path: string; box: Box; within: number[]; excepted: boolean; covered?: Box[] }` (optional on the input, so samples built without it still type-check; `overlappingPairs` reads `covered ?? []`; `collectControls` always returns it). `covered` holds, in viewport pixels, each part of the control's box (clipped to the viewport) that a bar draws over: the element `document.elementFromPoint` returns at that part's centre lies inside the bar. A bar is an element whose computed `position` is `sticky` or `fixed`, that is displayed, visible and rendered with a non-empty rect, that neither holds the control nor lies inside it, that is not itself a control (a floating button over a control is an overlap), and that paints: from the element hit up to the bar, none has `opacity` 0 and at least one has a background colour that is not fully transparent or a background image. And the control was scrolled under it: some ancestor of the control, up to the root element, has `scrollTop` or `scrollLeft` above 0 and, for a sticky bar, holds the bar (the root element's `scrollTop` is the window's `scrollY` in standards mode: CSSOM View, scrollTop getter step 6, read 2026-12-26). `overlappingPairs(controls, tol = 0.5)` keeps its signature and result type.

- [ ] **Step 1: Write the failing pure tests** in `describe('overlappingPairs')`. Add `covered: over.covered ?? []` to the `ctl` helper (and `covered?: Box[]` to its `over` type; `Box` is exported by `measure.d.mts`, line 5).

```ts
it('skips a pair whose crossing lies under a bar drawn over one of the two', () => {
  // b's part under the bar holds the whole crossing (10..20 by 10..20)
  expect(overlappingPairs([ctl('a', 0, 0), ctl('b', 10, 10, { covered: [{ x: 10, y: 10, width: 20, height: 10 }] })])).toEqual([])
  // and the same when the covered control comes first
  expect(overlappingPairs([ctl('b', 10, 10, { covered: [{ x: 10, y: 10, width: 20, height: 10 }] }), ctl('a', 0, 0)])).toEqual([])
})
it('skips the Keyboard button over a step\'s open button scrolled under the top bar', () => {
  const keyboard = { path: 'header#topbar > button#keyboardHelp', box: { x: 1300, y: 20, width: 80, height: 30 }, within: [], excepted: false, covered: [] }
  const open = { path: 'td.row-action > button.row-expand', box: { x: 1366.734375, y: 31.5, width: 24, height: 20 }, within: [], excepted: false,
    covered: [{ x: 1366.734375, y: 31.5, width: 24, height: 20 }] }
  expect(overlappingPairs([keyboard, open])).toEqual([])
  expect(overlappingPairs([keyboard, { ...open, covered: [] }])).toEqual([{ a: keyboard.path, b: open.path, width: 13.265625, height: 18.5 }])
})
it('still reports the pair when the bar covers only part of the crossing', () => {
  expect(overlappingPairs([ctl('a', 0, 0), ctl('b', 10, 10, { covered: [{ x: 10, y: 10, width: 20, height: 5 }] })])).toHaveLength(1)
})
it('still reports two controls drawn over each other in the same layer or the same bar', () => {
  // neither has a covered part: a negative margin, a positioned badge, or both inside one sticky bar
  expect(overlappingPairs([ctl('badge', 15, 0), ctl('button', 0, 0)])).toHaveLength(1)
})
```

- [ ] **Step 2: Write the failing probe tests** in a new `describe('collectControls: what a sticky or fixed bar covers')`. Fixture:

```html
<header id="bar" style="position: sticky; background-color: rgb(255, 255, 255)"><button id="key">Keyboard</button></header>
<main><button id="open">Open</button><button id="free">Free</button><button id="low">Low</button></main>
<nav id="away" style="position: fixed; display: none"><button>Menu</button></nav>
<nav id="side" style="position: fixed; background-color: rgb(255, 255, 255)"><button id="menu">Menu</button></nav>
<div id="glass" style="position: fixed"></div><div id="veil" style="position: fixed; background-color: rgb(0, 0, 0); opacity: 0"></div>
<button id="fab" style="position: fixed; background-color: rgb(0, 0, 0)">+</button>
```

Rects by id (left, top, width x height; the stub returns whole rects with `right` and `bottom`): `bar` (0, 0, 400 x 60), `key` (300, 10, 100 x 40), `open` (310, 20, 60 x 30), `away` (290, 0, 120 x 60), `side` (0, 90, 100 x 60), `menu` (0, 140, 40 x 10), `free` (10, 100, 60 x 30), `low` (500, 300, 60 x 30), `glass` and `veil` (480, 290, 100 x 60), `fab` (520, 310, 20 x 20); everything else the empty rect. jsdom 29.1.1 computes `background-color` (default `rgba(0, 0, 0, 0)`), `background-image` (default `none`) and `opacity` (default `1`) from inline styles (checked). `beforeEach` gives `document.documentElement` `scrollTop` 440 by `Object.defineProperty` (`configurable: true`); `afterEach` deletes it, any `scrollTop` on `main`, and `document.elementFromPoint`. Each test reads `controls(window, 'body', [])`; jsdom's window is 1024 x 768. The stub is `vi.fn(() => document.getElementById(<id>))`.
- `covers nothing where the page has no elementFromPoint, as in jsdom`: every sample's `covered` is `[]`.
- `records the part of a control a sticky bar draws over, by what is on top at its centre`: the stub returns `#key`; `button#open` has `covered` `[{ x: 310, y: 20, width: 60, height: 30 }]`, and the stub was called with `(340, 35)`.
- `records the part of a control a fixed bar draws over`: the stub returns `#side`; `button#free` has `covered` `[{ x: 10, y: 100, width: 60, height: 30 }]`, called with `(40, 115)`.
- `records nothing where the control itself is on top`: the stub returns `#open`: `button#open` has `covered` `[]`.
- `never takes a bar that holds the control, nor one not displayed`: the stub returns `#key`; `button#key` has `covered` `[]`, and the stub was never called with `(350, 30)`, the centre of `#key`, which `#bar` holds and the undisplayed `#away` would cover.
- `takes no bar that paints nothing, nor one that is a control`: in turn the stub returns `#glass` (transparent), `#veil` (`opacity: 0`) and `#fab` (a fixed button): `button#low` has `covered` `[]` each time.
- `takes no bar on a page nothing scrolled, and a sticky bar only when what scrolled holds it`: with the root's `scrollTop` 0 and the stub returning `#key`, `button#open` has `covered` `[]` and the stub was never called with `(340, 35)`; then with `main`'s `scrollTop` 50 (root still 0), `button#open` still has `covered` `[]` (`main` does not hold the sticky `#bar`), while with the stub returning `#side`, `button#free` has `[{ x: 10, y: 100, width: 60, height: 30 }]` (a fixed bar needs only some scrolled ancestor).

- [ ] **Step 3: Run them to see them fail.** `npx vitest run test/look-proof-measure.test.ts test/look-proof-probes.test.ts`. Expected: FAIL on the new tests only.

- [ ] **Step 4: Implement.** In `overlappingPairs`, after the width and height check, build the crossing `{ x: max(a.box.x, b.box.x), y: max(a.box.y, b.box.y), width, height }` and `continue` when `a.covered ?? []` or `b.covered ?? []` holds a rect that contains the whole crossing within `tol` on each side. Update its comment: "Pairs of controls (`i < j`) whose boxes cross by more than `tol` both ways, unless one holds the other, or a sticky or fixed bar is drawn over one of them across the whole crossing (scrolled out of view, not overlapped)".

In `collectControls`: add the code below after `rendered` and `controls`, and `covered: coveredOf(el, rects[i])` to each returned sample, keeping each control's full `DOMRect` in a `rects` array beside `boxes`. Extend the doc comment: "`covered`: the parts of its box that a sticky or fixed bar draws over once something under it scrolled (by `elementFromPoint` at each part's centre); a bar is not a control, holds no part of it, and paints; none where the page has no `elementFromPoint`". Add `covered?: Box[]` to `ControlSample` in `measure.d.mts`.

```js
const CLEAR = /^transparent$|^rgba\(.*,\s*0\)$|\/\s*0\)$/
// sticky and fixed elements that could hide a control: shown, rendered, with a box, and not controls themselves
const bars = typeof doc.elementFromPoint !== 'function' ? [] : [...doc.body.querySelectorAll('*')].filter((b) => {
  const cs = win.getComputedStyle(b)
  if (!/^(sticky|fixed)$/.test(cs.position) || cs.display === 'none' || cs.visibility === 'hidden') return false
  if (b.matches(controls) || !rendered(b)) return false
  const q = b.getBoundingClientRect()
  return q.width > 0 && q.height > 0
})
// something under the bar scrolled: an ancestor of the control with a scroll offset, which for a sticky bar holds it
const scrolledUnder = (el, bar) => {
  const sticky = win.getComputedStyle(bar).position === 'sticky'
  for (let e = el.parentElement; e; e = e.parentElement) if ((e.scrollTop > 0 || e.scrollLeft > 0) && (!sticky || e.contains(bar))) return true
  return false
}
// from what was hit up to the bar, nothing is invisible and something paints a background
const paints = (hit, bar) => {
  let painted = false
  for (let e = hit; e; e = e.parentElement) {
    const cs = win.getComputedStyle(e)
    if (Number(cs.opacity) === 0) return false
    if (!CLEAR.test(cs.backgroundColor) || cs.backgroundImage !== 'none') painted = true
    if (e === bar) return painted
  }
  return false
}
const coveredOf = (el, r) => bars.flatMap((bar) => {
  if (bar.contains(el) || el.contains(bar)) return []
  const q = bar.getBoundingClientRect()
  const left = Math.max(r.left, q.left, 0)
  const top = Math.max(r.top, q.top, 0)
  const right = Math.min(r.right, q.right, win.innerWidth)
  const bottom = Math.min(r.bottom, q.bottom, win.innerHeight)
  if (!(right > left && bottom > top) || !scrolledUnder(el, bar)) return []
  const hit = doc.elementFromPoint((left + right) / 2, (top + bottom) / 2)
  return hit && bar.contains(hit) && paints(hit, bar) ? [{ x: left, y: top, width: right - left, height: bottom - top }] : []
})
```

- [ ] **Step 5: Run the fast tests.** `npx vitest run test/look-proof-measure.test.ts test/look-proof-probes.test.ts test/look-proof-cli.test.ts` and `npm run typecheck`. Expected: PASS.

- [ ] **Step 6: Write the real-Chrome test** after `reports two overlapping buttons` in `test/look-proof-live.test.ts`. Keep every box inside 700 x 300 px, since `chromeWith` sets no window size:

```ts
it('skips a control scrolled under a sticky or a fixed bar, and still reports two controls drawn over each other', async () => {
  const page = await chromeWith(`<!doctype html><body style="margin:0;height:3000px">
<header id="top" style="position:sticky;top:0;height:60px;background:#fff;z-index:20">
<button id="keys" style="margin:10px 0 0 300px;width:100px;height:40px">Keyboard</button><button id="mine" style="margin:10px 0 0 -20px;width:80px;height:40px">Show keys</button></header>
<button id="tuck" style="display:block;margin:-20px 0 0 310px;width:60px;height:30px">Tuck</button>
<nav id="side" style="position:fixed;top:0;left:500px;width:150px;height:60px;background:#fff;z-index:30"><button id="menu" style="width:120px;height:40px">Menu</button></nav>
<div id="strip" style="position:fixed;left:0;top:200px;width:120px;height:60px;z-index:40"></div>
<div style="height:400px"></div>
<div style="position:relative;height:60px"><button id="open" style="position:absolute;left:310px;top:0;width:60px;height:30px">Open</button>
<button id="pick" style="position:absolute;left:510px;top:0;width:60px;height:30px">Pick</button></div>
<div style="position:relative;height:40px"><button id="soil" style="position:absolute;left:40px;top:0;width:80px;height:30px">Soil</button>
<button id="count" style="position:absolute;left:100px;top:-6px;width:30px;height:20px">3</button></div>
<div style="position:relative;height:200px"><button id="a1" style="position:absolute;left:20px;top:70px;width:60px;height:30px">Beds</button>
<button id="a2" style="position:absolute;left:70px;top:70px;width:30px;height:30px">2</button>
<button id="row" style="position:absolute;left:200px;top:70px;width:80px;height:30px">Row</button></div>
<button id="fab" style="position:fixed;left:250px;top:200px;width:40px;height:30px">+</button></body>`)
  const named = (pairs: Array<{ a: string; b: string }>) => pairs.map((p) => [p.a, p.b].map((s) => s.split(' > ').pop()).join(' and ')).sort()
  // at rest nothing scrolled: Tuck, pulled under the sticky bar by a negative margin, overlaps Keyboard
  expect(named(overlappingPairs(await page.evaluate(collectControls, 'body', [])))).toContain('button#keys and button#tuck')
  // scrolled so Open lies under Keyboard in the sticky bar and Pick under Menu in the fixed bar; Beds and 2 cross
  // inside the transparent fixed strip, and Row under the fixed + button
  await page.evaluate((win) => win.scrollTo(0, 440))
  const controls = await page.evaluate(collectControls, 'body', [])
  expect(named(overlappingPairs(controls.map((c) => ({ ...c, covered: [] }))))).toEqual(['button#a1 and button#a2', 'button#keys and button#mine',
    'button#keys and button#open', 'button#menu and button#pick', 'button#row and button#fab', 'button#soil and button#count'])
  expect(named(overlappingPairs(controls))).toEqual(['button#a1 and button#a2', 'button#keys and button#mine', 'button#row and button#fab',
    'button#soil and button#count'])
}, 60_000)
```

Each name lists the pair in document order, as `collectControls` finds them. At scroll 440 Tuck lies above the viewport and is not collected; Open is at viewport y 30, Pick at 30, Soil at 90, and Beds, 2 and Row at 200, inside the strip (y 200 to 260) and under the + button. The fixed bar sits at x 500 to 650, so this needs a window at least 650 px wide and 300 px tall; if `chromeWith`'s window is smaller, move the bar and Pick left rather than resize anything.

- [ ] **Step 7: Run it.** `AGENT_INBOX_LOOK_PROOF=1 npx vitest run test/look-proof-live.test.ts -t "skips a control scrolled under" --reporter=default`, then `-t "reports two overlapping buttons"`. Expected: PASS both.

- [ ] **Step 8: Commit** `look-proof: a control under a sticky or fixed bar is hidden, not overlapped`.

---

### Task 3: the README says what the two checks count, and a person looks at the two shapes

**Files:**
- Modify: `scripts/look-proof/README.md` (lines 19-22; a new part after "Only what is rendered"; "What only a person can check", 416-475)
- Test: `test/look-proof-live.test.ts` (a new fast `describe('README')` after `describe('TODAY')`)

**Interfaces:**
- Consumes: the rules of Tasks 1 and 2 as their Interfaces blocks state them.
- Produces: README items 14 and 15 of the by-eye list, which Task 4's case parts point to.

- [ ] **Step 1: Write the failing test:**

```ts
describe('README', () => {
  it('numbers fifteen things only a person can check, and says fifteen', () => {
    const start = README.indexOf('## What only a person can check')
    const part = README.slice(start, README.indexOf('\n## ', start + 1))
    expect((part.match(/^\d+\. \*\*/gm) ?? []).map((m) => Number.parseInt(m, 10))).toEqual(Array.from({ length: 15 }, (_, i) => i + 1))
    expect(part).toMatch(/These\s+fifteen\s+things/)
  })
})
```

- [ ] **Step 2: Run it.** `npx vitest run test/look-proof-live.test.ts -t "numbers fifteen"`. Expected: FAIL (thirteen).

- [ ] **Step 3: Edit the README.**
  - Lines 21-22 become: "controls whose boxes overlap where both can be hit;" and "text clipped by a box that does not scroll, and content that passes the edge of a box that cuts nothing;".
  - A new part, `## What the clip and overlap checks count`, after "Only what is rendered", stating each rule as the Interfaces blocks of Tasks 1 and 2 give it, in plain sentences: when an axis cuts (`hidden`, `clip`) its size alone counts; when it is `visible`, text (by its rects), an image, svg, canvas, video or form control (a button included, by its box), or an in-flow element holding one must pass the right or bottom padding edge by more than 1 px; a textless positioned descendant (the sidebar's handle), a pseudo-element (Plan flow's line, and words drawn by `::before` or `::after`) and a fixed descendant do not count, and what a descendant that cuts holds is cut at its edge; a box that is itself a form control or an image is judged by size alone; the report gives `spillX` and `spillY`. Text the app hides for screen readers does not make an element hold text, and a `display: contents` wrapper is passed through. Two controls overlap only if both can be hit across the crossing: one a sticky or fixed bar is drawn over there, after something under the bar scrolled, is scrolled out of view; two drawn over each other in one layer or one bar still overlap, and so do a control under a sticky bar at rest, under a layer that paints nothing (transparent or `opacity: 0`), or under a fixed control such as a floating button. Name the two live tests that check this.
  - "These thirteen things" becomes "These fifteen things", and two items follow item 13:
    14. **A handle or a drawn line that leaves its box**: the sidebar's resize handle at 1440x900 (6 px past its right edge) and Plan flow's connector lines, in both themes, and any word drawn by `::before` or `::after` near a box's edge. Look that each sits where it should and covers nothing a person reads or presses. Why not the tool: a positioned element with no text and a pseudo-element are decoration to the clip check, so it no longer reports them.
    15. **What sits under a sticky bar or a fixed panel when the page scrolls**: scroll Plans with the archived plans open at both sizes, and look at the rows passing under the top bar at 1440x900 and under the compact masthead at 1000x700, in both themes: the bar is opaque, nothing under it shows through, and nothing under it can be pressed through it. Look the same way at fixed panels, which never scroll clear: the ask in front at 1440x900 and the guide sheet, that no control of the page lies under them where a person cannot scroll it free. Why not the tool: a control under a sticky or fixed bar, once the page scrolled, is hidden, so the overlap check no longer reports it.

- [ ] **Step 4: Run** `npx vitest run test/look-proof-live.test.ts` (the switch off: only the fast `TODAY`, `README`, `runEveryStage` and `stopAndKeep` blocks run). Expected: PASS.

- [ ] **Step 5: Commit** `look-proof: the README says what the clip and overlap checks count`.

---

### Task 4: the proof run, and TODAY without the five false kinds

**Files:**
- Modify: `test/look-proof-live.test.ts` (`TODAY` and its constants, lines 59-341)
- Modify: `scripts/look-proof/README.md` ("What each case fails on look/1", 157-414)
- Test: `npm run test:look-proof -- --reporter=default`

**Interfaces:**
- Consumes: Tasks 1-3 and Task 5 committed (Task 5 is built before this task runs); README items 14, 15 and 16.
- Produces: `TODAY` of 841 lines; README counts home-today 148, look-plans 324, look-find 45, look-agents 152, look-cards 25, look-sheets 6, look-dialogs 75, look-calm 39, look-empty 27, look-offline 0.

The four kinds, by finding: `clip div.app-shell > aside.sidebar-shell` (88 lines: home-today 6, look-plans 24, look-find 18, look-agents 12, look-cards 10, look-dialogs 6, look-calm 6, look-empty 6); `clip ... div.mission-root-column` (12, look-plans); `overlap ... button#keyboardHelp and ... button.row-expand` (6, look-plans); `overlap div.app-shell > aside.sidebar-shell ... and ...` (24, look-plans). Total 130.

The fifth kind, found by this task's first full run and ruled false in Task 5 (ruling 15): `clip ... > div.nrow-card > div.nrow-card-head > button.nrow-card-close`, 36 lines. Under `div.nrow.nrow-row` (`CARD_CLOSE`): home-today 30 (in `details` and `more` in all twelve combinations, and in `home` in the six at 1440x900). Under `div.nrow.nrow-item` (`ASK_CLOSE`): look-dialogs 6 (in `archived` in this-mac and other-mac at 1440x900, and in the guest's `home` at 1440x900). Total with the four kinds: 166.

This task was built once before Task 5 existed: its Steps 1 to 3 were done for the four kinds, its full run passed for those and stopped on the 36 missing close-button lines, and nothing was committed. The coordinator hands the builder that first attempt's diff of the two files; apply it, then carry out the fifth kind on top.

- [ ] **Step 1: Delete the five kinds from `TODAY`, and nothing else.** For the fifth: take `` `clip ${CARD_CLOSE}` `` out of `CARD_CLIPPED` and `HOME_CARD_CLIPPED`, and `ASK_CLOSE` out of `HOME_WIDE`'s list and out of every other list that holds it; delete the two constants once grep shows no other use, and fix the comments that name the close button. For the four: Remove `SIDEBAR_CLIPPED` and every use (HOME 1440 lists, QUIET_HOME, EMPTY); `` `clip ${SIDEBAR}` `` from FIND, GUEST_AGENTS, CARDS, PLANS_WIDE and HOME_WIDE's list; `` `clip ${FLOW_ROOT}` `` from PLANS_EVERY; PLANS_WIDE's keyboard overlap (PLANS_WIDE then holds nothing and goes, with its uses); PLANS_NARROW and its uses. Delete the constants left unused (`SIDEBAR`, `FLOW_ROOT`, `SESSIONS`, `PROJECTS_TOGGLE`, `AGENT_SELECT`, `KEYBOARD_HELP`, `PANEL_SEND`; first check with grep that each has no other use) and fix the comments that name the sidebar clip (lines 63, 235, 246, 319). The diff of the `TODAY` region holds only deletions and comment edits.

- [ ] **Step 2: Rewrite the README's case parts.** Take the sidebar out of the Clipping bullets of home-today, look-find (the bullet goes), look-agents, look-cards (both bullets), look-dialogs, look-calm and look-empty; in look-plans take out the root column and sidebar sentences and both Overlap bullets, keeping "Measured alone, Plan flow overlaps nothing." Take the close button out of the Clipping bullets of home-today and look-dialogs (the words on `button.nrow-card-close`, 32 px in 30 px). Set each "Lines in `TODAY`" to the Interfaces values. After the section's second paragraph add: "Three shapes are not findings: a positioned handle or a drawn line that reaches past its box cuts nothing (the sidebar's resize handle, Plan flow's connector); a control scrolled under a sticky bar is hidden, not overlapped (under the top bar at 1440x900 and the compact masthead at 1000x700 in look-plans' `archived`); and a line of text that is taller than its glyphs adds to a box's scroll size without painting anything past its edge (the close button of an open card: its line is 32 px in a 30 px box, its glyph's rect passes the edge by 1 px, and its ink ends 9 px inside). A person looks at the first two (items 14 and 15 of "What only a person can check"), and at tight labels with item 16."

- [ ] **Step 3: Run the fast tests.** `npx vitest run test/look-proof-live.test.ts test/look-proof-findings.test.ts test/look-proof-cases.test.ts` and `npm run typecheck`. Expected: PASS; `the README states how many lines each case has in TODAY` holds the ten counts above, and their sum is 841.

Why this proves the removed set: the new `TODAY` is the old one with lines deleted (Step 1's diff), no line of the five kinds is left (`grep -nE "SIDEBAR|FLOW_ROOT|KEYBOARD_HELP|PROJECTS_TOGGLE|AGENT_SELECT|SESSIONS|PANEL_SEND|CARD_CLOSE|ASK_CLOSE|nrow-card-close" test/look-proof-live.test.ts` finds nothing inside `TODAY` and its constants), and 1,007 - 841 = 166 is exactly the five kinds' count, so the deleted lines are those 166 and no other.

- [ ] **Step 4: Run every case.** When no other proof run or development copy holds ports 4400-4499, run `npm run test:look-proof -- --reporter=default > "$TMPDIR/p-ff-live.txt" 2>&1` in the background and wait for it to exit (about 18 minutes). Read only its tail and the `N presses, M rebuilt` lines. Expected: PASS for all 112 combinations, which means each combination's received list equals the new `TODAY`: the old list minus exactly the five kinds, with nothing added.

If it fails, act by what differs; never edit `TODAY`, a case or a rule to get past it:
  - A press that did not land: run that case once more (`AGENT_INBOX_LOOK_PROOF=1 npx vitest run test/look-proof-live.test.ts -t "<case>" --reporter=default`); if it fails again, report it.
  - A line of the five kinds still received: for a clip, read its `spillX`/`spillY` in the kept run's `report.json` (`combos[].steps[].failures.clip`) and the picture, find what passes the edge, and report it with the numbers. For an overlap the report holds no `covered` (only the pair and its crossing size, `failures.overlap`): read the picture and the crossing, and report which condition failed by elimination (the centre of the part under the bar did not hit the bar, the bar and the element hit paint no background, or nothing under the bar had scrolled). Do not add fields to the report in this pull request. Fix the rule here only for a gap C10 names; after two fixes in one mechanism, stop and report (the circuit breaker).
  - Any other line missing, or any line added: stop and report the line, its combination and its report entry. It is a defect in Task 1 or 2.

- [ ] **Step 5: Commit** `look-proof: TODAY no longer lists the sidebar's handle, Plan flow's line, controls under a sticky bar or the close button's line`.

Before review, the pull request text holds: the two rules in a sentence each; the 166 lines removed by kind and case (the tables above), with what was measured for the close button; the counts 1,007 to 841; the output of each named test file; the live run's combination count and its pass; that no case, seed, other measure or app file changed; and the three by-eye items added.

### Task 5: a clip counts at both edges of an axis, and the live test pins the rule and not a font

Built after Tasks 1 to 3 and before Task 4 runs again. It replaces the close-button part of Task 1's live test, and ruling 2.

What Task 4's first full run showed, and what measuring the button in the page showed (Chrome 159, all 112 combinations, every sample the same):
- The card's close button (`button.nrow-card-close`: 32 px square, 30 px inside its border, `font-size` 28 px, `line-height: normal`, one glyph in Arial). The glyph's text rect is 31 px high and starts at the top padding edge, so it passes the bottom padding edge by 1 px, which is not more than the 1 px the rule allows. Its line is 32 px high, which is the scroll height of 32 in 30 the size-only rule reported; the extra pixel is the font's line gap and paints nothing. The glyph's ink ends about 9 px inside both edges, and the pictures show nothing cut. So Task 1's rule is right about it, and its 36 lines are a fifth false kind (ruling 15).
- Task 1's live test passed for another reason. Its page is a `data:` URL with no charset, Chrome read it as windows-1252, and the button held two characters that wrapped onto a second line (scroll height 64, `spillY` 33).
- One gap in Task 1's rule. `spillOf` reads only the right and bottom edges. Content centred in a box smaller than itself passes the top or left edge too, and where text sits at the top of its line it passes the top by more: a 28 px capital with an accent, centred by a flex box whose content box is 28 px, has its text rect 2 px past the top and 1 px past the bottom, and the accent shows above the button. The size-only rule reported that box; Task 1's rule does not. No box in the ten cases is one today (reading both edges adds no finding in any of the 112 combinations), but later steps resize buttons and labels, so the rule is completed here (ruling 16).

**Files:**
- Modify: `scripts/look-proof/measure.mjs` (`spillOf` inside `collectClips`, the comment above it, and the doc comment of `collectClips`)
- Modify: `scripts/look-proof/measure.d.mts` (the comments of `spillX` and `spillY`)
- Modify: `scripts/look-proof/README.md` ("What the clip and overlap checks count": which edge; the sentence on `spillX` and `spillY`; by-eye item 16)
- Test: `test/look-proof-measure.test.ts`
- Test: `test/look-proof-live.test.ts` (`chromeWith`; the test `counts a clip where content passes the edge of a box that cuts nothing, and not a handle or a drawn line`; the test that counts the by-eye items)

**Interfaces:**
- Consumes: Task 1's `collectClips`, `spillOf` and `clippedText`; Task 3's README text and by-eye items 14 and 15.
- Produces: `spillX` is how far content passes the left or the right padding edge, whichever is more, and `spillY` the same for top and bottom; 0 when nothing passes, `null` as before. No new field, and `clippedText` does not change. README by-eye item 16, and "These sixteen things".

- [ ] **Step 1: Write the failing tests** in `test/look-proof-measure.test.ts`, with fixtures built the way that file's spill tests build theirs (stubbed rects and sizes; give every element the rect and the client size the walk reads):

  - `counts content that passes the top edge of a box that cuts nothing`: a box with rect top 100, `clientTop` 0, `clientHeight` 30, `scrollHeight` 40, overflow visible; an in-flow child holding text, its rect and its text's rect top 96 and bottom 116. Expected: the sample's `spillY` is 4, and `clippedText` returns the box with axes `['y']`.
  - `counts content that passes the left edge`: a box with rect left 50, `clientLeft` 0, `clientWidth` 100, `scrollWidth` 150; its own text's rect left 44 and right 90. Expected: `spillX` 6, axes `['x']`.
  - `takes the larger of the two edges of an axis`: text 2 px past the top and 5 px past the bottom. Expected: `spillY` 5.
  - `cuts text at a cutting descendant's left edge too`: a descendant with `overflow: hidden` whose padding box starts at the box's own left edge, holding text whose rect starts 20 px left of it. Expected: `spillX` 0 for the outer box.

  In the same file rename `still flags the close button, whose glyph passes its bottom edge by 2 px, and an in-flow child 50 px past` to `still flags a button whose text passes its bottom edge by 2 px, and an in-flow child 50 px past`, and change its entry's path to `button#label`: the rule it pins holds, and the close button is no longer an example of it.

- [ ] **Step 2: Run them.** `npx vitest run test/look-proof-measure.test.ts`. Expected: the first three new tests FAIL (the spill is 0); the fourth may pass already.

- [ ] **Step 3: Read both edges in `spillOf`.** The edges and `take` become:

```js
    const left = r.left + box.clientLeft
    const top = r.top + box.clientTop
    const right = left + box.clientWidth
    const bottom = top + box.clientHeight
    let x = 0
    let y = 0
    const take = (t, clip) => {
      const l2 = Math.max(t.left, clip.left)
      const t2 = Math.max(t.top, clip.top)
      const r2 = Math.min(t.right, clip.right)
      const b2 = Math.min(t.bottom, clip.bottom)
      if (!(r2 > l2 && b2 > t2)) return
      x = Math.max(x, r2 - right, left - l2)
      y = Math.max(y, b2 - bottom, top - t2)
    }
```

  The walk, what counts as content, and the cut at a descendant stay as they are. Reword the comment above `spillOf`, the doc comment of `collectClips` and the two comments in `measure.d.mts` from the right and bottom edges to "a padding edge of that axis (left or right for x, top or bottom for y), whichever content passes farther".

- [ ] **Step 4: Run the fast tests.** `npx vitest run test/look-proof-measure.test.ts test/look-proof-probes.test.ts test/look-proof-findings.test.ts` and `npm run typecheck`. Expected: PASS.

- [ ] **Step 5: The README.** In "What the clip and overlap checks count", say that a box whose axis cuts nothing is a finding only when content passes a padding edge of that axis by more than 1 px: left or right for x, top or bottom for y. Say that `spillX` and `spillY` hold the farther of the two edges. Add: "A line of text taller than its glyphs adds to the scroll size and paints nothing past the edge, so it is not a finding on its own." Then "These fifteen things" becomes "These sixteen things", and one item follows item 15:

  16. Content that passes only the top or the left edge of a box, and ink outside its text's rect. A box's scroll size does not count what lies above or to the left of it, so a box that overflows only there is never measured; and a rect is the font's ascent and descent, not the glyph's ink, so an accent above a capital or an italic's overhang can leave a box that measures as fitting. A person looks at tight buttons, tags and counts with capitals, accents and italics.

  Rename the test `numbers fifteen things only a person can check, and says fifteen` to say sixteen, and make it expect sixteen. Run it: `npx vitest run test/look-proof-live.test.ts -t "numbers sixteen"`. Expected: PASS.

- [ ] **Step 6: The live test pins the rule.** In `test/look-proof-live.test.ts`:

  - `chromeWith` opens `data:text/html;charset=utf-8,${encodeURIComponent(html)}`, so every small page is read as UTF-8.
  - In the test `counts a clip where content passes the edge of a box that cuts nothing, and not a handle or a drawn line`: delete the `close` constant, its `expect`, the `:root{...}${close}` part of the style, the `<button class="nrow-card-close">` element and the three expectations on it. Keep `#handle`, `#line`, `#spill`, `#wide`, `#badge`, `#cut` and `#contents` as they are. Add four boxes whose sizes the page's own CSS fixes:

```html
<div id="tall" style="height:30px;width:60px"><div style="height:40px">Beds</div></div>
<div id="slack" style="height:30px;width:60px;font-size:10px;line-height:32px">Beds</div>
<div id="top" style="height:30px;width:60px"><div style="position:relative;top:-4px;height:20px;line-height:20px">Rows</div><div style="height:20px"></div></div>
<div id="left" style="width:100px;white-space:nowrap"><span style="position:relative;left:-6px">Rows</span><div style="width:150px;height:1px"></div></div>
```

  - Expectations: `document.characterSet` is `'UTF-8'`; the paths found, sorted, are `['button#badge', 'button#spill', 'div#contents', 'div#cut', 'div#left', 'div#tall', 'div#top', 'div#wide']`; `div#tall` has axes `['y']` and `spillY` 10 (an in-flow child 10 px past the bottom); `div#slack` is collected with `spillY` 0 and is not found (its line is 32 px in 30, its text is inside); `div#top` has axes `['y']` and `spillY` 4 (content 4 px past the top, while an empty block makes the scroll size); `div#left` has axes `['x']` and `spillX` 6.

  These numbers are worked by hand from the CSS. If Chrome gives another number for a box, read its rects, correct the number in the test and say so in the report; never change the rule to fit a number. If `div#slack` is not collected at all, say so and keep the expectation that it is not found.

- [ ] **Step 7: Run the small pages.** One proof command at a time. Run the rewritten test: `AGENT_INBOX_LOOK_PROOF=1 npx vitest run test/look-proof-live.test.ts -t "counts a clip where content passes" --reporter=default`. Then, because `chromeWith` changed for every small page, run each other test of that file that calls `chromeWith`, by its name with `-t`, one command after another. Expected: PASS for all. A test that fails only because its page now reads as UTF-8 was pinning a misread character: report it with the character and fix its expectation, not the helper.

- [ ] **Step 8: Run the fast list and commit.** `npx vitest run test/look-proof-measure.test.ts test/look-proof-probes.test.ts test/look-proof-findings.test.ts test/look-proof-live.test.ts test/look-proof-cases.test.ts test/look-proof-cli.test.ts` and `npm run typecheck`, then commit `look-proof: a clip counts at both edges of an axis, and its live test pins the rule`.

---

## What this pull request needs from the others

- The tokens are merged into `look/1` (as `c35fa20`, per the C10 order note). Before Task 4, merge `origin/look/1` into this branch and check that `TODAY` there is still the tokens' 1,007 lines (`readmeCounts` agrees). If `look/1` gained another `TODAY` edit meanwhile, recount the four kinds on it before Step 1.
- The C10 order note lets the strip and this pull request merge in either order: whichever is ready first goes first, and the other takes `look/1` in before its own proof run. The strip changes no `TODAY` line. Depth and ink take this correction in before their proof tasks and count from 877 lines; the audit's four kinds owned by the tool are closed by it.
- From the coordinator: nothing else, unless it rejects rulings 11 to 13 (the narrowed bar).

## Rulings made in this plan (the coordinator can change any)

1. Ruling: the outcomes card and list stay through the in-flow rule - both have overflow visible (style.css 2034, 2282), not hidden, and the empty item passes both bottoms by 50 px - cost if wrong: none, Task 4 shows them kept. (our call, correcting the brief)
2. (Replaced by ruling 15 after Task 4's first full run.) Ruling: the close button is judged by its glyph's rects - a line box of about 34 px centred in 30 passes the bottom by about 2 px, as the report's 32 in 30 shows; Task 1's live test pins it on Chrome 159 - cost if wrong: Task 1 Step 7 stops. (our call)
3. Ruling: text inside a descendant that cuts its overflow is cut at that descendant's edge first - C10's "text by its rects" would count an ellipsis's full rect, which Chrome's scroll size does not - cost if wrong: a spill hidden in a cut child is missed, but that child is reported itself. (our call, refining C10)
4. Ruling: a fixed descendant is not walked; an absolute one is (its text, images, controls and in-flow children count) - a fixed box is no part of its ancestor's overflow, and C10 counts a positioned descendant holding text - cost if wrong: a positioned box whose containing block lies outside could keep a line, never add one. (our call)
5. Ruling: a box that is itself a form control or an image is judged as today - its content is out of the walk's reach - cost if wrong: none today; the reply boxes are cut anyway. (our call)
6. Ruling: a button carries content by its box, and words drawn by `::before` or `::after` no longer count, named in by-eye item 14 - C10 names "a form control" and makes every pseudo-element decoration - cost if wrong: a key cap past an uncut edge goes unseen by the tool. (the decisions say)
7. Ruling: a pair is skipped only when the whole crossing lies in a covered part (0.5 px slack) - C10's "where they cross"; a half-visible pair is a real overlap - cost if wrong: none, both false kinds lie wholly under their bar. (our call)
8. Ruling: "covered" is one `elementFromPoint` per control and bar, at the centre of the part under the bar, returned by `collectControls` through its existing `page.evaluate`; judging stays in `overlappingPairs`, and `proof.mjs` does not change - the brief's one channel and the module's pure-judging rule - cost if wrong: a bar with a hole at that point is not seen (the pair is kept). (our call)
9. Ruling: no "before" live run; `TODAY` is edited first and one full run must pass - the tests prove the rules and Step 3's set argument proves exactly the 130 lines went - cost if wrong: diagnosis starts from the after run's report. (our call)
10. Ruling: a fast test counts the by-eye items - the brief allows it and two are added - cost if wrong: one line to edit per new item. (our call)
11. Ruling: a bar counts only after something under it scrolled (an ancestor of the control with a scroll offset, holding the bar when the bar is sticky) - C10's premise is "scrolled out of view"; without it a sticky element at rest, or a fixed panel on an unscrolled page, would hide a control a layout bug put under it - cost if wrong: a control under a bar on an unscrolled page is still reported, a line the run would show. (our call, narrowing C10)
12. Ruling: a bar counts only where it paints: from the element hit up to the bar none has `opacity` 0 and one paints a background colour or image - a transparent strip (`#inspectorResize`, fixed, 12 px) or an `opacity: 0` layer takes the hit but hides nothing - cost if wrong: a bar drawn only by a border or a shadow is not seen, and its pair stays. (our call, narrowing C10)
13. Ruling: a fixed or sticky control (a floating button) is never a bar - a control over a control is what the overlap check exists to find - cost if wrong: none for the 130 lines, whose bars are a `header` and an `aside`. (our call, narrowing C10)
14. Ruling: an element holds text only by text it shows (not clipped away, not hidden, with a rect) - the tool's rule that screen-reader text is not measured - cost if wrong: none; it can only remove a reason to keep a line. (our call)
15. Ruling: the close button of an open card is a fifth false kind, and its 36 lines leave `TODAY` with the other 130 - measured in every combination: its text rect passes the bottom padding edge by 1 px, its line by 2, its ink ends about 9 px inside, and nothing is cut; the size-only rule counted the line - cost if wrong: a glyph that really leaves its button goes unreported until it passes an edge by more than 1 px. (our call, from a measurement)
16. Ruling: a clip counts at both edges of each axis, the farther one - content centred in a box smaller than itself passes the top or left edge too, the size-only rule reported it, and later steps resize buttons and labels - cost if wrong: none today (no finding is added in the 112 combinations); a later false finding would be a box whose content starts above or left of it while something else makes it scroll. (our call)
17. Ruling: the live test no longer reads the close button's rule from the stylesheet - a pin on one font's numbers (31 px of text in a 32 px line) flips with a font or a browser update; boxes whose sizes the page's own CSS fixes pin the rule - cost if wrong: none. (our call)
18. Ruling: content that passes only the top or left edge of a box whose scroll size does not grow, and ink outside its rect, stay unmeasured and become by-eye item 16 - measuring them means walking every element of the page - cost: a person looks. (our call)

## Self-review notes

- C10 coverage: the clip rule (Task 1), the overlap rule (Task 2), each still-fail shape (text out of a button, an in-flow child, two controls in one layer or bar, a positioned badge with text) in a pure test and a real-Chrome test. The no-longer shapes: a textless handle and a pseudo line in a pure and a real-Chrome test; a control under a sticky bar and under a fixed bar in probe tests (`records the part ... a sticky bar ...`, `... a fixed bar ...`) and the real-Chrome test. The narrowed shapes that must still fail (a sticky bar at rest, a transparent or `opacity: 0` layer, a floating button, a `display: contents` wrapper) each have a probe test, and all but the `opacity: 0` layer a real-Chrome line. README and by-eye list (Task 3); 130 lines out, none in (Task 4).
- Names agree across tasks: `spillX`, `spillY`, `covered`, `ClipSample`, `ControlSample`, `Box`. The new fields are optional on the input types, so `entry()`, `ctl()` and other built samples still type-check (the check reproduced 18 TS2739 errors when they were required).
- Counts come from `TODAY` on the tokens as merged (`c35fa20`), evaluated: 1,007 lines; the four kinds 88 + 12 + 6 + 24. The check applied Step 1 to a copy and got 877 lines, each list the old one minus the four kinds, in order.
- Checked here: jsdom 29.1.1 (the worktree's `node_modules`) computes `overflow-x`, `overflow-y`, `position`, `background-color` (default `rgba(0, 0, 0, 0)`), `background-image` (`none`), `opacity` (`1`) and `display: contents` from inline styles, does not expand the `overflow` shorthand, and has no `Range.prototype.getClientRects`, no `document.elementFromPoint`, no `checkVisibility` and no `scrollingElement`. CSSOM View (drafts.csswg.org/cssom-view, read 2026-12-26): `checkVisibility()` returns false for an element with no box; the root element's `scrollTop` is `scrollY` in standards mode. Chrome's UA stylesheet is compiled into `Google Chrome Framework` 159.0.8154.113 and could not be read as text, so the button facts are pinned by the live tests instead.

## Findings not taken

- The stricter "a sticky bar counts only while stuck" (its rect at its resolved inset): ruling 11's scroll test is simpler and removes the same shapes the check named except a sticky element at rest in a scrolled scrollport that a layout bug put a control under. That remainder, and a control left under a fixed panel on a scrolled page, are the shape C10 rules out on purpose ("a control that a sticky or fixed bar covers"); by-eye item 15 now names fixed panels (the ask in front, the guide sheet) too.
- Words drawn by `::before` or `::after` past an uncut edge: not counted by design (C10 makes every pseudo-element decoration); by-eye item 14 names them.

## What I am unsure of

- Whether anything else in the sidebar at 1440x900 passes its 219 px edge by more than 1 px; I could not run the app. The 225 equals the handle exactly and no sidebar child is reported clipped, so I expect not; Task 4 settles it.
- Whether Chrome gives a button `overflow: visible`; the close lines stay either way, and the live test shows which.
- The window size of a `chromeWith` page (the small pages stay inside 700 x 300 px), and the extra time per measure step (the walk runs only for collected boxes; `collectControls` now reads every element's computed `position` once).
- That an ancestor of the open button and of the panel's reply box has a scroll offset in look-plans' `archived` (the audit says the page is scrolled there, and the archived fold is opened by a press that scrolls). If KEYBOARD or MASTHEAD lines are still received in Task 4, this is the first condition to look at.
- How Chrome 159 serializes `#topbar`'s `color-mix(... 94%, transparent)` background; any form with alpha 0.94 fails the `CLEAR` pattern and counts as painting, which the run shows.
