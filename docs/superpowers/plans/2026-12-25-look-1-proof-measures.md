# Look release 1, proof tool: the new measures. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The proof tool (`scripts/look-proof/`) gains what release 1 needs to measure before any screen changes: a `hover` step that moves the real pointer, a `colours` check (one meaning per colour, everything else neutral), text over a gradient measured at its weakest stop, `::before` and `::after` read by every collector, a `cvd` check for colour-blindness, and a `page` case kind that opens `electron/remote-offline.html` in an emulated colour scheme.

**Architecture:** The tool's existing split stays: pure judging functions in `measure.mjs` run in Node and are unit-tested; small self-contained page functions (no imports, no outer names) collect raw samples inside the page and are tested in jsdom with stubs and, where layout matters, in a real headless Chrome on `data:` pages. Cases stay JSON and are checked by `validateCase` in `cases.mjs`; each new check is switched on per `measure` step by its name in `checks`, so no existing case changes behaviour. This pull request turns nothing on in a case: `colours` and `cvd` are first used by later steps.

**Tech Stack:** Node 24 ES modules with `.d.mts` beside each, the Chrome DevTools Protocol over Node's `WebSocket`, Vitest (jsdom for page functions), Google Chrome on macOS for the opt-in live test.

**Spec:** `docs/superpowers/specs/2026-12-23-one-at-a-time-design.md` (sections 3, 5 and 7). The plan carries out step 1 (`look/1-proof-checks`) of the release 1 build decisions and their proof rulings P3 to P6, P8, P19 and P21.

Code read for this plan: the default branch plus the proof tool clean-up, the state `look/1` is cut from. Line numbers below are from that tree; re-find them by the quoted name if the branch has moved.

Outside source, read on 2026-12-25: `ChromeDevTools/devtools-protocol` master, `json/browser_protocol.json`: `Emulation.setEmulatedMedia { media?: string, features?: Array<{ name: string, value: string }> }` and `Emulation.setEmulatedVisionDeficiency { type: 'none' | 'blurredVision' | 'reducedContrast' | 'achromatopsia' | 'deuteranopia' | 'protanopia' | 'tritanopia' }`, neither marked experimental. The run's own `missingMethods` check against the installed Chrome's `/json/protocol` is the final word.

## Global Constraints

From the design (quotations, except the third line, which summarises the section 5 table):

- Section 3: "**Contrast**: text 4.5 to 1, marks 3 to 1, both themes, with the decorative exceptions section 9 names; colour never alone."
- Section 5: "every surface, line and shadow is a neutral grey (red, green and blue within 3), with no wash, fade or glow."
- Section 5, one meaning per colour (summary): pink only "needs you"; a project hue only on discs, dots, chips, bars; green only done or landed; red only a real failure; ink steps everything else.
- Section 7, release 1 "Proof also": "surfaces, lines and shadows measured neutral; colour-blindness simulated."

From the release 1 build decisions (binding values, copied here because the builder does not have that file):

- Neutral: a colour is neutral when the largest and smallest of its R, G and B (0-255, after compositing, rounded) differ by 3 or less.
- `FAMILIES` (P19), exactly: `pink: ['accentMark', 'accentSoft']`, `green: ['green', 'greenSoft']`, `red: ['red']`, `project: ['slot1', 'slot2', 'slot3', 'slot4', 'slot5', 'slot6', 'slotStone', 'slot1Band', 'slot2Band', 'slot3Band', 'slot4Band', 'slot5Band', 'slot6Band', 'slotStoneBand']`. `accent` is in no family, so a leftover `--app-accent` fill is caught.
- Design values for the test fixture (dark / light): `accent` #EB84BB / #A63864; `accentMark` #EB84BB / #D0507F; `accentSoft` #4F253C / #FCDFE9; `green` #7BC27E / #4D9351; `greenSoft` #1B381C / #DBF3DB; `red` #F55F5E / #A91610; `slot1` #2CC5C5 / #008F90; `slot2` #E49C59 / #C56604; `slot3` #79B1F9 / #4C82C6; `slot4` #EACB6C / #A27E00; `slot5` #A3E0EF / #00608B; `slot6` #F9DEC2 / #90643C; `slotStone` #828282 / #626262; bands dark `slot1Band` #173837, `slot2Band` #402D1D, `slot3Band` #243345, `slot4Band` #443C24, `slot5Band` #324245, `slot6Band` #49423B, `slotStoneBand` #232323; bands light `slot1Band` #D4F6F6, `slot2Band` #FFE6CE, `slot3Band` #DCF1FF, `slot4Band` #FAEECE, `slot5Band` #C3E7FF, `slot6Band` #EDDACA, `slotStoneBand` #EEEEEE. The owner chose the light values of slots 4 to 6 and stone on 2026-12-25, after this plan was written, so nothing in the fixture is pending.
- Colour vision (P5): Machado, Oliveira and Fernandes (2009), severity 1, applied to linear sRGB, then clipped to 0..1. Deuteranopia `[[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.011820, 0.042940, 0.968881]]`; protanopia `[[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]]`. Distance is OKLab Euclidean distance times 100 (Ottosson's published sRGB D65 matrices). Targets the cases will use: at least 10 between project colours in normal vision, at least 6 under each simulation, at least 12 from pink, green and red.
- Names other plans use (section 2.6 of the decisions): check names `colours` and `cvd`; step `hover` with `page.hover(x, y)` in `cdp.mjs`; `FAMILIES` in `measure.mjs`; case keys `allow` (`{ "pink": [selectors], "green": [...], "red": [...], "project": [...] }`), `pairs` (`[{ "a": selector, "b": selector, "normal": n, "simulated": n }]`) and `page`; finding strings `<state>: colour <family or rgb(r, g, b)> at <path>` (a pseudo-element's path ends in `::before` or `::after`) and `<state>: cvd <a> and <b> <distance> <normal|protan|deutan>`.

Project rules:

- Public repository: fixture names only (projects garden, kitchen, orchard; Macs laptop and studio; owner@example.com, guest@example.com; homes under `/Users/owner/`). No person names.
- No new dependency. Nothing under `scripts/look-proof/` imports from `src/`. Nothing is added to `public/`, `electron/` or `src/`.
- Every port the tool opens is in 4400-4499 and comes from `pickPort`. No `rm`, `pkill`, `killall`, `bash -c` or `sh -c` in code, steps or tests. The tool never launches Electron; it stops only processes it recorded.
- Pictures and reports are never written inside the repository, and never committed.
- Workers run only the test files their task names (`npx vitest run <files>`) and `npm run typecheck`; never the full `npm test`. `npm run test:look-proof` runs only in Task 8. The coordinator runs `unslop-code` once over the branch before the pull request; workers do not. Every commit ends with the session's attribution lines. Commit subjects start with `look-proof:` and carry no issue number; the pull request names issue 818.

## Review Focus

1. **A pink wash that slips through as "near grey".** Today's selected rows paint the accent at 10% over a card. A check that judges the raw `rgba` (alpha ignored) or skips translucent colours would pass it. Test: Task 3 `fails a pink wash on a row` (light `rgba(208, 80, 127, .1)` over white is `rgb(250, 238, 242)`).
2. **Key caps drawn by `content: attr(data-shortcut)`.** Chrome may report the computed `content` unresolved, so a sampler that reads only quoted strings measures no key cap at all. Tests: Task 5 `collectTexts reads a key cap drawn by ::after with attr()` (jsdom) and `reads a key cap drawn by ::after and a ring drawn by ::before` (real Chrome, 4.48 to 1 on the cap).
3. **Text over a translucent gradient measured against the wrong layer.** A white-alpha key cap sits over its own background colour; measuring the stop alone, or the element's background alone, gives the wrong ratio. Tests: Task 2 `lays a translucent gradient over the element's own background` (5.95) and `keeps nearer translucent backgrounds above the gradient` (3.98).
4. **A renamed or missing token key empties a family in silence.** Then every pink mark reads as an unknown colour, or worse, the family is empty and only the neutral test runs. Test: Task 3 `paletteOf throws on a missing family key`.
5. **A page case that reads a file outside the repository, or none.** `"page": "../../x.html"` or an absolute path would open any file on the machine in the tool's Chrome and photograph it; a path with no file would start Chrome for nothing. Tests: Task 7 `refuses a page path that leaves the repository`, `refuses an absolute page path` and `refuses a page that is not a file before it starts anything`.

---

## File Structure

| File | What changes |
|---|---|
| `scripts/look-proof/cdp.mjs` + `.d.mts` | `page.hover`, `page.scheme`, `page.vision` |
| `scripts/look-proof/measure.mjs` + `.d.mts` | `aimHover`, `isHovered`; `gradientStops` and the gradient rule in `judge`; `FAMILIES`, `isNeutral`, `paletteOf`, `offMeaning`, `collectColours`; pseudo-elements in `collectTexts`, `collectMarks`, `collectColours`; `CVD`, `simulate`, `oklab`, `oklabDistance`, `cvdColour`, `pairsTooClose`; `USED_METHODS` gains two methods |
| `scripts/look-proof/cases.mjs` + `.d.mts` | step `hover`; picture `vision`; checks `colours`, `cvd`; case keys `allow`, `pairs`, `page`; exception kinds `colours`, `cvd` |
| `scripts/look-proof/proof.mjs` + `.d.mts` | `hoverStep`; `STEPS` exported for tests, with the `hover` step; `paletteReader`; `colours` and `cvd` in the `measure` step; vision pictures; the page-case refusals and start-up; `pageSource`, `pageReadyIn` |
| `scripts/look-proof/views.mjs` + `.d.mts` | `offlineBridge` |
| `scripts/look-proof/README.md` | the case-format section (lines 211-241), and one sentence in "What it keeps where" (173-183) |
| `test/fixtures/look-proof-tokens.json` | new: a token file in the real file's shape with the design's values |
| `test/look-proof-*.test.ts` | the tests each task names |

---

### Task 1: a hover step that moves the real pointer

Carries out step 1 (T1.1) of the release 1 build decisions, ruling P6.

**Files:**
- Modify: `scripts/look-proof/cdp.mjs:128-134` (beside `mouse`) and the page object at `:150-180`; `scripts/look-proof/cdp.d.mts:6-22`
- Modify: `scripts/look-proof/measure.mjs` (two page functions after `aimPress`, `:201-212`); `scripts/look-proof/measure.d.mts:58-67`
- Modify: `scripts/look-proof/cases.mjs:18` (`STEP_DOS`), `:87-146` (`stepProblems` switch), `:158` (`state.checked`); `scripts/look-proof/cases.d.mts:21-35`
- Modify: `scripts/look-proof/proof.mjs:223` (beside `pressStep`), `:388-504` (`STEPS`), `:728` (the run context); `scripts/look-proof/proof.d.mts:51`
- Modify: `scripts/look-proof/README.md:227-233` (the steps bullet)
- Test: `test/look-proof-cdp.test.ts`, `test/look-proof-cases.test.ts`, `test/look-proof-probes.test.ts`, `test/look-proof-cli.test.ts` (a new `describe('STEPS')` after the pressStep tests, `:380-406`), `test/look-proof-live.test.ts` (inside `describe.skipIf(off)`, `:330-421`)

**Interfaces:**
- Consumes: `Page.mouse`, `REST` (`{ x: 2, y: 2 }`, `cdp.mjs:12`), `pathOf`-style helpers already repeated in each page function.
- Produces:
  - `Page.hover(x: number, y: number): Promise<void>`: sends exactly one `Input.dispatchMouseEvent { type: 'mouseMoved', x, y }`. `Page.mouse` is unchanged and still ends at `REST`.
  - Page functions: `aimHover(win, selector: string): { x: number; y: number; hit: boolean } | null` (first match, `scrollIntoView({ block: 'nearest' })`, its centre, `hit` as in `aimPress`; `null` when nothing matches or the box is empty) and `isHovered(win, selector: string): boolean` (`el.matches(':hover')` on the first match; `false` when none).
  - `hoverStep(page: Page, selector: string): Promise<HoverStepResult>`, `HoverStepResult = { ok: boolean; problems: string[]; hit: boolean; hovered: boolean }`: `aimHover`; `page.hover`; two animation frames; `isHovered`. Exact problems: `nothing to hover at <selector>` (null), `<selector> is covered at its centre` (`hit` false; the pointer still moves), `<selector> does not match :hover`.
  - Step `{ do: 'hover', selector: string }` (with `views?` as every step). `validateCase` message: `step N: hover needs a selector`. A hover counts as a check of its selector for a later `gone`, as `see` and `press` do.
  - The `STEPS.hover` result: `{ selector, hit, hovered, problems }` after `fill`. The run context gains `ctx.hovering: string | null`: `hover` sets it to the filled selector whenever `aimHover` gave a point (the pointer moved, covered or not), `press` sets it to `null` (the press ends with the pointer at `REST`). Task 4 and Task 6 read it.
  - `STEPS` is exported, for tests only (`test/dead-exports.test.ts` scans `public/` and `src/` alone). `proof.d.mts`: `type StepContext = { page: Page; marker: string; combo: Combo; refs: Record<string, string>; seeder: unknown; out: string; hovering: string | null }` and `const STEPS: Readonly<Record<string, (step: Step, ctx: StepContext) => Promise<{ problems: string[]; [measured: string]: unknown }>>>`. The one context literal at `proof.mjs:728` gains `hovering: null`.
  - Test helper in `test/look-proof-cli.test.ts`, `fakePage(answers)`: `evaluate: async (fn, ...args) => answers[fn.name]?.(...args)`, pushing each `fn.name` to a `calls` list; `hover`, `mouse`, `picture` and `vision` record their arguments. Tasks 4 and 6 reuse it.

- [ ] **Step 1: Write the failing tests.**
  - `test/look-proof-cdp.test.ts`, `hover sends one mouseMoved and nothing else`: `await page.hover(120.5, 48)`; `sent(devtools.seen.messages)` equals `[{ method: 'Input.dispatchMouseEvent', params: { type: 'mouseMoved', x: 120.5, y: 48 } }]`.
  - `test/look-proof-cases.test.ts`: `accepts a hover step` (`base()` plus `{ do: 'hover', selector: '.tab' }` → `[]`); `refuses a hover step with no selector` (`steps: [{ do: 'hover' }]` → contains `step 1: hover needs a selector`); `accepts a gone after a hover of the same selector`.
  - `test/look-proof-probes.test.ts` (stub `getBoundingClientRect` to a 40 by 20 box and `document.elementFromPoint` as the `aimPress` test does): `aimHover returns the centre and hit for the element` (`{ x: 30, y: 20, hit: true }` for a box at 10, 10); `aimHover returns null for a missing selector`; `isHovered is false for a missing selector`.
  - `test/look-proof-cli.test.ts`, `STEPS.hover records the selector it hovers, and a press clears it`: answers `aimHover → { x: 10, y: 20, hit: true }`, `isHovered → true`, and `markPress`, `aimPress`, `pressResult` as `pageThatRecords` gives them; `ctx = { page, refs: { soil: 'ab12cd34' }, hovering: null, ... }`. `await STEPS.hover({ do: 'hover', selector: '#r-{soil}' }, ctx)` equals `{ selector: '#r-ab12cd34', hit: true, hovered: true, problems: [] }`; `ctx.hovering` is `'#r-ab12cd34'`; after `await STEPS.press({ do: 'press', selector: '#go' }, ctx)`, `ctx.hovering` is `null`.
  - `test/look-proof-live.test.ts`, `hover applies :hover` (60 s): `chromeWith` a page with `<style>#h:hover{background:#000;color:#fff}</style><button id="h" style="position:absolute;left:40px;top:40px;width:120px;height:40px;background:#fff">Plan</button>`; `hoverStep(page, '#h')` equals `{ ok: true, problems: [], hit: true, hovered: true }`; `getComputedStyle(#h).backgroundColor` is `'rgb(0, 0, 0)'`.
  - Same file, `reports a hover on a covered button` (60 s): the same button under a `<div style="position:absolute;left:0;top:0;width:400px;height:200px">`; `hoverStep` gives `ok: false`, `hit: false`, `problems[0] === '#h is covered at its centre'`.
- [ ] **Step 2: Run** `npx vitest run test/look-proof-cdp.test.ts test/look-proof-cases.test.ts test/look-proof-probes.test.ts test/look-proof-cli.test.ts`. Expect FAIL (`page.hover is not a function`, the hover messages, `aimHover` and `STEPS` not exported).
- [ ] **Step 3: Implement** `Page.hover` in `cdp.mjs` and `cdp.d.mts`; `aimHover` and `isHovered` in `measure.mjs` and `measure.d.mts`; `'hover'` in `STEP_DOS` and its `stepProblems` case (`needSelector()`), the `Step` union member in `cases.d.mts`; `hoverStep` and `STEPS` (exported) with `STEPS.hover` in `proof.mjs`, `hoverStep`, `HoverStepResult`, `StepContext` and `STEPS` in `proof.d.mts`; `hovering: null` in the context at `proof.mjs:728`, and `ctx.hovering = null` in `STEPS.press`. README: add `hover` (moves the real pointer to the centre and leaves it there until the next press) to the steps bullet.
- [ ] **Step 4: Run** the four files and `npm run typecheck`. Expect PASS. Run `AGENT_INBOX_LOOK_PROOF=1 npx vitest run test/look-proof-live.test.ts -t "hover"`. Expect the two hover tests to PASS.
- [ ] **Step 5: Commit** `look-proof: a hover step that moves the real pointer and checks :hover`.

### Task 2: text over a gradient, measured at its weakest stop

Carries out step 1 (T1.4) of the release 1 build decisions, ruling P4 (its pseudo-element half is Task 5).

**Files:**
- Modify: `scripts/look-proof/measure.mjs:59-102` (`settle`, `judge`, `contrastFailures`, `markFailures`), `:294-305` (the background walk in `collectTexts`), `:376-387` (the walk in `collectMarks`); `scripts/look-proof/measure.d.mts:5-15`
- Test: `test/look-proof-measure.test.ts`, `test/look-proof-probes.test.ts`

**Interfaces:**
- Produces:
  - `gradientStops(css: string): string[] | null` (pure): splits a computed `background-image` at top-level commas into layers; returns every colour token of every layer, in order, when each layer starts with `linear-gradient(` or `repeating-linear-gradient(`; `[]` for `'none'`; `null` when any layer is something else (`url(`, `radial-gradient(`, `conic-gradient(`, `image-set(`) or has no colour token. A colour token matches `/(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^()]*\)|#[0-9a-fA-F]{3,8}\b|\btransparent\b/g`.
  - `TextSample` and `MarkSample` gain `gradient?: { at: number; stops: RGBA[] } | null`. `at` is how many entries of `backgrounds` lie nearer than the gradient; the gradient element's own `background-color`, when it has one, is `backgrounds[at]`, beneath the stops.
  - `judge` (internal): with a gradient, each stop is laid in at `at` (`[...backgrounds.slice(0, at), stop, ...backgrounds.slice(at)]`), settled, and measured; the ratio is the lowest. No stops: unmeasured with today's reason `over an image or gradient`. The same rule serves `contrastFailures` and `markFailures`.
  - Page side, in both walks: an element whose `backgroundImage` is not `none` gives `gradient` when it is the first one met and the inline copy of `gradientStops` returns tokens that all convert through the canvas `bytes`; its own `background-color` is still pushed and the walk goes on to the first opaque background. A second gradient, or one that cannot be read, sets `image: true` and stops the walk, as today.

- [ ] **Step 1: Write the failing tests.** In `test/look-proof-measure.test.ts`:
  - `gradientStops reads linear and repeating-linear layers`: `'linear-gradient(rgb(255, 255, 255) 0%, rgb(239, 239, 239) 100%)'` → `['rgb(255, 255, 255)', 'rgb(239, 239, 239)']`; `'linear-gradient(180deg, rgba(255, 255, 255, 0.2) 0%, rgba(255, 255, 255, 0.09) 48%)'` → two tokens; `'repeating-linear-gradient(-45deg, color(srgb 0.6 0.6 0.6 / 0.4) 0px 1.5px, rgba(0, 0, 0, 0) 1.5px 5px)'` → `['color(srgb 0.6 0.6 0.6 / 0.4)', 'rgba(0, 0, 0, 0)']`; two layers `'linear-gradient(rgb(1, 2, 3), rgb(4, 5, 6)), linear-gradient(rgb(7, 8, 9), rgb(10, 11, 12))'` → four tokens; `'none'` → `[]`.
  - `gradientStops refuses what is not a linear gradient`: `'url("x.png")'`, `'radial-gradient(circle, rgb(0, 0, 0) 1px, rgba(0, 0, 0, 0) 2px)'` and `'linear-gradient(rgb(0, 0, 0), rgb(255, 255, 255)), url("x.png")'` → `null`.
  - `measures text over a gradient at its weakest stop`: `sample({ color: [119, 119, 119, 1], backgrounds: [WHITE], gradient: { at: 0, stops: [WHITE, [238, 238, 238, 1]] } })` → `failures.map(f => f.ratio)` equals `[3.86]`, `unmeasured` `[]`.
  - `passes ink2 on the light key cap gradient`: `#525252` text, stops `#FFFFFF`, `#FBFBFB`, `#EFEFEF` at 0 over `[WHITE]` → no failure, no unmeasured.
  - `lays a translucent gradient over the element's own background`: text `[208, 208, 208, 1]`, `backgrounds: [[42, 42, 42, 1]]`, stops `[[255, 255, 255, 0.14], [255, 255, 255, 0.06]]` at 0 → `contrastFailures([s]).failures` `[]` and `contrastFailures([s], 6).failures[0].ratio` `5.95`.
  - `keeps nearer translucent backgrounds above the gradient`: white text, `backgrounds: [[0, 0, 0, 0.5], WHITE]`, stops `[WHITE]` at 1 → ratio `3.98`.
  - `puts a gradient with no stops in unmeasured`: `gradient: { at: 0, stops: [] }` → one unmeasured, reason matching `/image/`.
  - `markFailures measures a mark over a gradient at its weakest stop`: fill `BLACK`, `backgrounds: [WHITE]`, stops `[WHITE, [80, 80, 80, 1]]` at 0 → `failures[0].ratio` `2.6`.
  - In `test/look-proof-probes.test.ts`, a new helper `parsingCanvas()` (not the `what is not rendered` stub, `:260-268`, whose `getImageData` gives opaque black for every colour, so the walk would stop at the transparent span): `getContext` returns a stub whose `getImageData` parses the last `fillStyle` set, `rgb(r, g, b)` → `[r, g, b, 255]`, `rgba(r, g, b, a)` → `[r, g, b, Math.round(a * 255)]`, anything else (an empty string included) → `[0, 0, 0, 0]`; jsdom computes an unset background as `'rgba(0, 0, 0, 0)'`. Tasks 4 and 5 reuse it. `vi.spyOn(window, 'getComputedStyle')` returns, for the chosen elements, `new Proxy(real, { get: (t, k) => (k === 'backgroundImage' ? value : t[k]) })`: `collectTexts records the first gradient and where it sits` (`<div id="g"><span id="t">Key</span></div>`, `#g` given `'linear-gradient(rgb(255, 255, 255), rgb(239, 239, 239))'` → the `Key` sample has `gradient.at === 0`, `gradient.stops.length === 2`, `image === false`); `collectTexts takes a second gradient as an image` (both `#g` and `body` given gradients → `image: true`).
- [ ] **Step 2: Run** `npx vitest run test/look-proof-measure.test.ts test/look-proof-probes.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement** `gradientStops` (exported), the `gradient` field, `judge` and both walks. The page functions carry their own copy of the layer split and the token pattern (the "helpers repeat" rule in the file header); `TextSample.gradient` is optional so today's tests stay as written.
- [ ] **Step 4: Run** the two files and `npm run typecheck`. Expect PASS.
- [ ] **Step 5: Commit** `look-proof: text and marks over a linear gradient are measured at its weakest stop`.

### Task 3: one meaning per colour, the judging half

Carries out step 1 (T1.2, the pure part) of the release 1 build decisions, rulings P3 and P19.

**Files:**
- Create: `test/fixtures/look-proof-tokens.json`
- Modify: `scripts/look-proof/measure.mjs` (a new "Colour meaning" block after `markFailures`, `:92-102`); `scripts/look-proof/measure.d.mts`
- Test: `test/look-proof-measure.test.ts`

**Interfaces:**
- Consumes: `composite`, `settle` (`measure.mjs:32-64`).
- Produces:
  - `type Family = 'pink' | 'green' | 'red' | 'project'`; `FAMILIES: Readonly<Record<Family, readonly string[]>>`, frozen, exactly the Global Constraints table, keys in the order pink, green, red, project.
  - `isNeutral(rgb: RGBA, tol = 3): boolean`: `Math.max(r, g, b) - Math.min(r, g, b) <= tol`.
  - `type Palette = Record<Family, RGBA[]>`; `paletteOf(look: { tokens: Record<string, { light: string; dark: string }> }, theme: Theme): Palette`: for each family key, the token's value in that theme when it is a 6-digit hex (`/^#[0-9a-f]{6}$/i`), as `[r, g, b, 1]`; any other value (`var(--app-inset)`, `color-mix(...)`) is skipped. A key missing from `look.tokens` throws `look-tokens.json has no token <key>`.
  - `type Allow = Partial<Record<Family, string[]>>`.
  - `type ColourSample = { path: string; property: string; colour: RGBA | null; backgrounds: RGBA[]; allowedBy: string[]; excepted: boolean }`. `allowedBy` lists the `allow` selectors (any family) that match the sample's element; the page decides it (Task 4), because a pure function cannot match selectors.
  - `offMeaning(entries: ColourSample[], allow: Allow, palette: Palette): { failures: ColourFailure[]; unmeasured: Array<{ path: string; reason: string }> }`, `ColourFailure = { path: string; colour: string; properties: string[] }`. For each entry not excepted: `colour: null` → unmeasured `a colour the tool cannot read`; alpha 0 → skipped; an opaque colour is shown as itself; a translucent one is composited over `settle(backgrounds)`, and is unmeasured `backgrounds never become opaque` when that is `null`; channels rounded with `Math.round`. Neutral → pass. Else the family is the first in `FAMILIES` order holding a palette colour within 1 of each channel. Pass when that family's `allow` list shares a selector with `allowedBy`. Otherwise a failure whose `colour` is the family name, or `rgb(r, g, b)` (comma and space) when no family holds it. One failure per `path` and `colour`, with every property that gave it, in the order met.
- Fixture `test/fixtures/look-proof-tokens.json`: `{ "about": "A stand-in for design/look-tokens.json with the design's values, for the proof tool's tests.", "appearances": ["light", "dark"], "tokens": { ... } }`, each token `{ "light", "dark", "vars": [] }` with the values of the Global Constraints, plus `"accent"` and `"ink"` (#F1F1F1 / #1B1B1B).

- [ ] **Step 1: Write the failing tests** in `test/look-proof-measure.test.ts`, reading the fixture with `readFileSync`; `light = paletteOf(fixture, 'light')`, `dark = paletteOf(fixture, 'dark')`; `entry(over)` builds a `ColourSample` with `property: 'background-color'`, `backgrounds: [WHITE]`, `allowedBy: []`, `excepted: false`:
  - `FAMILIES is the decided table` (deep equal to the Global Constraints lists).
  - `isNeutral passes grey and #2A2A2B and fails #2A2A30`.
  - `paletteOf takes hex values and skips a value that is not a hex colour`: `light.project` and `dark.project` have 14 entries each, and 13 once one band's light value is `var(--app-inset)`; `light.pink` equals `[[208, 80, 127, 1], [252, 223, 233, 1]]`.
  - `paletteOf throws on a missing family key`: a copy without `accentMark` throws `look-tokens.json has no token accentMark`.
  - `passes a grey surface`: `[42, 42, 42, 1]` → no failure.
  - `passes #2A2A2B and fails #2A2A30`: the second gives `{ path, colour: 'rgb(42, 42, 48)', properties: ['background-color'] }`.
  - `fails a pink wash on a row`: `[208, 80, 127, 0.1]` over `[WHITE]`, light → `colour: 'rgb(250, 238, 242)'`.
  - `passes the pink mark on an allowed selector`: `[208, 80, 127, 1]`, `allowedBy: ['.dot']`, `allow: { pink: ['.dot'] }`, light → none; in dark `[235, 132, 187, 1]` → none.
  - `names the family of a pink mark on a selector it is not allowed`: the same without `allowedBy` → `colour: 'pink'`.
  - `fails the old light accent`: `[166, 56, 100, 1]`, light, allowed pink → `colour: 'rgb(166, 56, 100)'` (accent is in no family).
  - `fails a green word`: `property: 'color'`, `[77, 147, 81, 1]`, allowed `{ green: ['.tick'] }` but `allowedBy: []` → `colour: 'green'`.
  - `reports one failure per path and colour, with each property`: border and background of one path, both `[166, 56, 100, 1]` → one failure, `properties: ['background-color', 'border-top-color']`.
  - `puts an unreadable colour and a translucent one over nothing in unmeasured`: reasons `a colour the tool cannot read`, `backgrounds never become opaque`.
  - `skips excepted entries and fully transparent colours`.
- [ ] **Step 2: Run** `npx vitest run test/look-proof-measure.test.ts`. Expect FAIL (`FAMILIES` not exported).
- [ ] **Step 3: Implement** the block and its types (`Theme` imported as a type from `cases.mjs` in the `.d.mts`). `FAMILIES` carries a comment that `look/1-tokens` adds a test that every key exists in the real `design/look-tokens.json`.
- [ ] **Step 4: Run** the file and `npm run typecheck`. Expect PASS.
- [ ] **Step 5: Commit** `look-proof: judge colours by meaning, with the families read from the token file`.

### Task 4: one meaning per colour, in the page and in a case

Carries out step 1 (T1.2, the rest) of the release 1 build decisions, ruling P3.

**Files:**
- Modify: `scripts/look-proof/measure.mjs` (a new page function after `collectMarks`, `:324-392`); `scripts/look-proof/measure.d.mts`
- Modify: `scripts/look-proof/cases.mjs:14-16` (`CHECKS`, `EXCEPTION_KINDS`, `CASE_KEYS`), `:163-204` (`validateCase`); `scripts/look-proof/cases.d.mts:17, 37-48`
- Modify: `scripts/look-proof/proof.mjs:283-293` (`emptyMeasure`), `:416-456` (`STEPS.measure`), `:641` (beside `let previous = null`, before the combination loop), the context at `:728`; `scripts/look-proof/proof.d.mts:59-70`
- Modify: `scripts/look-proof/README.md:228-241`
- Test: `test/look-proof-cases.test.ts`, `test/look-proof-cli.test.ts` (`describe('emptyMeasure')`, `:352-377`), `test/look-proof-probes.test.ts`, `test/look-proof-live.test.ts`

**Interfaces:**
- Consumes: `FAMILIES`, `paletteOf`, `offMeaning`, `ColourSample` (Task 3); `ctx.hovering` (Task 1).
- Produces:
  - `collectColours(win, scope: string, allowSelectors: readonly string[], exceptions?: Exceptions): ColourSample[]`. For each rendered element under `scope` (the root included; skipped as `collectTexts` skips: `display: none`, `visibility: hidden`, an empty box, `checkVisibility()` false, opacity 0), the opacity of it and its ancestors folded into each colour's alpha, these samples, each colour read through the canvas `bytes`:
    - `background-color` (alpha above 0), backdrop: the parent's chain.
    - `background-image`: each colour token (the Task 2 pattern, after removing `url(...)`), property `background-image`, backdrop: the element's own background colour, then the parent's chain.
    - `border-top-color`, `border-right-color`, `border-bottom-color`, `border-left-color`, each when its width is above 0 and its style is not `none` or `hidden`; `outline-color` when `outline-style` is not `none` and its width is above 0; `color` (`webkitTextFillColor` first) only on an element with a direct text node that is not blank; `text-shadow` colour tokens. Backdrop for these: the element's own chain.
    - `box-shadow` colour tokens, backdrop: the parent's chain.
    - On an SVG `path`, `circle`, `rect`, `line`, `polyline`, `polygon`, `ellipse` or `text`: `fill` and `stroke` unless `none` or a `url(...)`; backdrop: the chain from the nearest HTML ancestor.
    - A chain is the `background-color` of each element upward until one is opaque, nearest first; it ignores `background-image`. `allowedBy` is every selector in `allowSelectors` for which `el.closest(selector)` is not null. `excepted` as in `collectTexts`.
  - Check `colours` joins `CHECKS` (`['overlap', 'clip', 'contrast', 'colours']`); exception kind `colours` joins `EXCEPTION_KINDS` (entries `{ selector, reason }`, as the others).
  - Case key `allow?: Allow`. Exact messages: `allow: expected an object`; `allow: unknown family "teal"`; `allow.pink: expected a list of selectors`; `allow.pink 2: a selector is required`.
  - `paletteReader(file: string): (theme: Theme) => Palette`, exported from `proof.mjs`: reads and parses `file` on the first call only, then caches each theme's `paletteOf`, returning the same object for the same theme. `runProof` creates one, `paletteReader(join(REPO, 'design', 'look-tokens.json'))`, before the combination loop (`:641`), and the one context literal at `:728` gains `palette` (it serves every combination, a page case's too, Task 7). `StepContext` gains `palette: (theme: Theme) => Palette`.
  - In `STEPS.measure`, when `checks` holds `colours`: `samples = collectColours(scope, every selector in case.allow, exceptions.colours ?? [])`; `offMeaning(samples, case.allow ?? {}, ctx.palette(combo.theme))` (an error from `paletteOf` is thrown, so it ends the combination with its message). The result gains `colours: samples.length` and `failures.colours: ColourFailure[]`; unmeasured samples go to `unmeasured`; one problem per failure, exactly `colour <colour> at <path> (<properties joined by ', '>)`.
  - `emptyMeasure` gains `colours?: number`: with `colours` in `checks` and `colours === 0`, the problem `no colour under <scope> could be read`.
  - Order of a measure step's `problems` (binding for the live test's arithmetic): first the step's own problems (`emptyMeasure`, and Task 6's pair problems), then one per failure in the order contrast, marks, colours, cvd, overlap, clip.

- [ ] **Step 1: Write the failing tests.**
  - `test/look-proof-cases.test.ts`: `accepts colours and an allow table` (`allow: { pink: ['.dot'], project: ['.project-disc'] }`, a measure step with `checks: ['contrast', 'colours']` → `[]`); one test per exact `allow` message above; `accepts a colours exception with a reason, and refuses one without` (`exceptions.colours 1: a reason is required`).
  - `test/look-proof-cli.test.ts`: `fails a colours check that read no colour` → `emptyMeasure({ ...base, checks: ['colours'], colours: 0 })` equals `['no colour under main could be read']`; with `colours: 4` → `[]`.
  - Same file, `paletteReader reads the file once and keeps each theme`: on the fixture, `read('light').pink` equals `[[208, 80, 127, 1], [252, 223, 233, 1]]` and `read('light')` is (`toBe`) the first result; on a missing file the first call throws.
  - Same file, in `describe('STEPS')`, `STEPS.measure puts its own problems first, then contrast, then colours`: `fakePage` answers `countOf → 1`, `collectControls → []`, `collectClips → []`, `collectTexts → [{ path: 'main > p', text: 'Plan', color: [119, 119, 119, 1], opacity: 1, backgrounds: [[238, 238, 238, 1]], image: false, excepted: false }]`, `collectColours → [{ path: 'main > div#row', property: 'background-color', colour: [208, 80, 127, 0.1], backgrounds: [WHITE], allowedBy: [], excepted: false }]`; `ctx.palette = (t) => paletteOf(fixture, t)`, `combo = { theme: 'light', case: { allow: { pink: ['.dot'] } } }`; step `{ do: 'measure', scope: 'main', checks: ['contrast', 'colours'] }`. `problems` equals `['contrast 3.86 to 1 for "Plan" at main > p', 'colour rgb(250, 238, 242) at main > div#row (background-color)']`, `colours` is 1, `failures.colours` has 1 entry; with `collectColours → []` the first problem is `'no colour under main could be read'`.
  - `test/look-proof-probes.test.ts` (`parsingCanvas()` from Task 2; boxes stubbed): `collectColours reads a background, a border and a word`: `<main><div id="row" style="background: rgb(1, 2, 3); border-top: 1px solid rgb(4, 5, 6)">Row</div></main>` → properties for `div#row` include `background-color`, `border-top-color` and `color`; `collectColours marks allowed selectors by closest`: `allowSelectors: ['.dot', '#row']` on `<div id="row"><span class="dot">x</span></div>` → the span's samples have `allowedBy: ['.dot', '#row']`; `collectColours skips color on an element with no text of its own`.
  - `test/look-proof-live.test.ts`, `colours finds a pink wash and passes an allowed pink dot` (60 s): `chromeWith` a page with `body` background `#EFEFEF`, a `div.card` (white, padding 10px) holding `div#row` (`background: rgba(208, 80, 127, .1)`, text "Row") and `span.dot` (`display: inline-block`, 8 by 8, `background: #D0507F`), and a `button`; the samples of `await page.evaluate(collectColours, 'body', ['.dot'], [])` include one whose `path` ends `span.dot` with `allowedBy: ['.dot']`; `offMeaning(samples, { pink: ['.dot'] }, paletteOf(fixture, 'light'))` → `unmeasured` `[]`, exactly one failure, its `path` `'div.card > div#row'`, its `colour` matching `/^rgb\(\d+, \d+, \d+\)$/` (exact bytes are the canvas's rounding of a 10% fill).
- [ ] **Step 2: Run** `npx vitest run test/look-proof-cases.test.ts test/look-proof-cli.test.ts test/look-proof-probes.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement** `collectColours`, the case key and kinds, the `measure` dispatch, `paletteReader` and `ctx.palette`, `emptyMeasure`, and the types (`Check` gains `'colours'`, `Case` gains `allow?: Allow`, `exceptions` gains `colours?: Exception[]`). README: `colours` in the measure list (every non-neutral colour must equal a token of a family on a selector the case's `allow` gives that family), and the `allow` key.
- [ ] **Step 4: Run** the three files, `npm run typecheck`, and `AGENT_INBOX_LOOK_PROOF=1 npx vitest run test/look-proof-live.test.ts -t "colours"`. Expect PASS.
- [ ] **Step 5: Commit** `look-proof: a colours check that reads every surface, line, shadow and word in the page`.

### Task 5: ::before and ::after in every collector

Carries out step 1 (T1.3) of the release 1 build decisions, ruling P21 and the pseudo-element part of P4.

**Files:**
- Modify: `scripts/look-proof/measure.mjs`: `collectTexts` (`:230-317`, its comment first), `collectMarks` (`:324-392`), `collectColours` (Task 4)
- Modify: `scripts/look-proof/README.md:211-241`
- Test: `test/look-proof-probes.test.ts`, `test/look-proof-live.test.ts`

**Interfaces:**
- Consumes: `collectColours`, `offMeaning`, `paletteOf` (Tasks 3, 4); the gradient walk (Task 2).
- Produces (all page-side; no new export):
  - Hosts: every rendered element under the scope (the root included) is a host for `::before` and `::after`, whether or not it holds text; `collectTexts` therefore walks all elements for pseudo-elements, not only `held` (`measure.mjs:276-287`).
  - A pseudo-element counts when `getComputedStyle(el, '::before' | '::after').content` is neither `none` nor `normal`, its `display` is not `none`, its own `visibility` is not `hidden`, the host's opacity chain times its own `opacity` is above 0 (as the host's own check at `measure.mjs:293`), and its host passes the host checks of each collector. Today's `.nrow-asked::after` tooltip (`public/style.css:566-585`, `content: attr(data-exact); opacity: 0`, on every ask row) is skipped by this rule; without it each row would add a 1 to 1 failure. Its path is the host's path plus `::before` or `::after` (for example `button#k::after`).
  - Its text is its `content` with each quoted string unquoted (`\"` and `\'` unescaped) and each `attr(name)` replaced by `el.getAttribute(name) ?? ''`; any other token (`counter(...)`, `url(...)`, `open-quote`) adds nothing. A pseudo-element with no text after that still counts for `collectMarks` and `collectColours`.
  - `collectTexts`: one sample per pseudo-element with text: `text` (first 80 characters), its own colour, opacity the host's chain times its own `opacity`, and backgrounds: its own `background-color` and gradient (as Task 2, nearest), then the host's walk from the host itself.
  - `collectMarks`: a selector ending in `::before` or `::after` queries the part before it and reads that pseudo-element; its fill is its background colour, else its top border colour (width above 0), else its text colour when it has text; backgrounds from the host itself. A selector without one is read as today.
  - `collectColours`: the same samples as for an element, read from the pseudo-element's style; backdrop for `background-color` and `box-shadow` is the host's chain from the host itself, for the others its own background colour first, then that chain.
  - Selector suffixes, the same rule in `collectTexts` (contrast exceptions) and `collectColours` (`allow` and colours exceptions): a selector ending in `::before` or `::after` matches only that pseudo-element of a host for which `el.matches(<part before it>)`, and never an element's own sample (today `el.closest('#k::after')` throws and the catch at `measure.mjs:258-265` turns it into "not excepted"); one without a suffix matches an element by `closest`, and a pseudo-element by `closest` on its host. Overlap and clip exceptions are unchanged.

- [ ] **Step 1: Write the failing tests.**
  - `test/look-proof-probes.test.ts` (`parsingCanvas()` from Task 2; boxes stubbed as in Task 4; wrap `window.getComputedStyle` so that `(el, '::after')` on `#k` returns `{ content: 'attr(data-shortcut)', display: 'inline-flex', visibility: 'visible', opacity: '1', color: 'rgb(119, 119, 119)', webkitTextFillColor: '', backgroundColor: 'rgb(255, 255, 255)', backgroundImage: 'none', borderTopWidth: '0px', ... }` and every other pseudo call returns `{ content: 'none' }`): `collectTexts reads a key cap drawn by ::after with attr()` (`<main><button id="k" data-shortcut="K">Go</button></main>` → a sample with path ending `button#k::after` and text `K`); `collectTexts reads a quoted content string` (content `'"·"'` → text `·`); `collectTexts skips a pseudo-element whose content is none or empty` (content `'""'` → no text sample for it); `collectMarks reads a selector ending in ::after` (`['#k::after']` → one sample, path ending `::after`, fill not null); `skips a hidden tooltip drawn by ::after` (`#k::after` given `opacity: '0'`, and in a second run `visibility: 'hidden'` → no text, mark or colour sample whose path ends `::after`, while the `Go` sample of `button#k` stays); `collectTexts reads a key cap drawn on an empty element` (`<main><span id="k" data-shortcut="K"></span></main>` → a sample with text `K`); `a contrast exception with ::after excepts only the pseudo-element` (`collectTexts(win, 'main', ['#k::after'])` → the `K` sample `excepted: true`, the `Go` sample `excepted: false`; with `['#k']` both are excepted).
  - `test/look-proof-live.test.ts`, `reads a key cap drawn by ::after and a ring drawn by ::before` (60 s): a white page with `<style>#k::after{content:attr(data-shortcut);color:#777;background:#fff;margin-left:4px} .ring::before{content:"";display:inline-block;width:8px;height:8px;border:2px solid #A91610;border-radius:50%}</style><button id="k" data-shortcut="K" style="background:#fff;color:#000;border:0">Go</button><span class="ring">studio offline</span>`. Assert: `contrastFailures(collectTexts('body'))` has a failure with text `K`, path ending `button#k::after`, ratio `4.48`; `markFailures(collectMarks(['.ring::before']))` has one sample measured, no failure (7.48 to 1), and its path ends `span.ring::before`; `offMeaning(collectColours('body', [], []), {}, light)` has a failure `colour: 'red'` at a path ending `span.ring::before` whose `properties` include `border-top-color`; with `allowSelectors ['.ring::before']` and `allow { red: ['.ring::before'] }`, that failure is gone.
- [ ] **Step 2: Run** `npx vitest run test/look-proof-probes.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement** the pseudo-element reading in the three page functions (each keeps its own copy of the content reader). README: one sentence under Cases that every check reads `::before` and `::after` (a hidden or fully transparent one is skipped), and that a `marks`, `allow`, `contrast` exception or `colours` exception selector may end in either.
- [ ] **Step 4: Run** `npx vitest run test/look-proof-probes.test.ts test/look-proof-measure.test.ts`, `npm run typecheck`, and `AGENT_INBOX_LOOK_PROOF=1 npx vitest run test/look-proof-live.test.ts -t "::after"`. Expect PASS.
- [ ] **Step 5: Commit** `look-proof: key caps, rings and dots drawn by ::before and ::after are measured`.

### Task 6: colour-blindness, simulated in numbers and in pictures

Carries out step 1 (T1.5) of the release 1 build decisions, ruling P5.

**Files:**
- Modify: `scripts/look-proof/measure.mjs:8-20` (`USED_METHODS`) and a new "Colour vision" block; `scripts/look-proof/measure.d.mts`
- Modify: `scripts/look-proof/cdp.mjs` (page object `:150-180`), `scripts/look-proof/cdp.d.mts`
- Modify: `scripts/look-proof/cases.mjs` (`CHECKS`, `EXCEPTION_KINDS`, `CASE_KEYS`, the `picture` case at `:110-112`, the exceptions loop at `:182-196`); `scripts/look-proof/cases.d.mts`
- Modify: `scripts/look-proof/proof.mjs` (`STEPS.picture` `:411-415`, `STEPS.measure` `:416-456`)
- Modify: `scripts/look-proof/README.md:211-241`
- Test: `test/look-proof-measure.test.ts` (`lists the methods the driver sends`, `:267-281`), `test/look-proof-cdp.test.ts`, `test/look-proof-cases.test.ts`, `test/look-proof-cli.test.ts` (`describe('STEPS')`, Task 1)

**Interfaces:**
- Consumes: `composite`, `settle`, `MarkSample` (with Task 2's `gradient`), `collectMarks` (with Task 5's pseudo selectors), `ctx.hovering` (Task 1).
- Produces:
  - `CVD: Readonly<{ protan: number[][]; deutan: number[][] }>`, the two matrices of the Global Constraints, frozen.
  - `simulate(rgb: RGBA, matrix: number[][]): RGBA`: channels to linear sRGB (the 0.04045 rule), multiplied, clipped to 0..1, back to 0-255 sRGB (0.0031308 rule), not rounded; alpha kept.
  - `oklab(rgb: RGBA): [number, number, number]`; `oklabDistance(x: RGBA, y: RGBA, matrix?: number[][]): number`: both simulated first when `matrix` is given; Euclidean distance times 100.
  - `cvdColour(sample: MarkSample): RGBA | null`: an opaque fill as itself, a translucent one as `composite(fill, settle(backgrounds))`; `null` when `fill` is null, `image` is true, a `gradient` is present, or a translucent fill's backgrounds never become opaque.
  - `type Pair = { a: string; b: string; normal: number; simulated: number }`; `type PairException = { a: string; b: string; reason: string; themes?: Theme[] }`; `type CvdFailure = { a: string; b: string; vision: 'normal' | 'protan' | 'deutan'; distance: number; target: number }`.
  - `pairsTooClose(rows: Array<Pair & { colourA: RGBA; colourB: RGBA }>, exceptions: PairException[] = [], theme?: Theme): CvdFailure[]`: per row, normal distance against `normal`, protan and deutan against `simulated`; a failure when the unrounded distance is below the target; `distance` rounded to one place. A row is skipped when an exception names the same two selectors in either order and either has no `themes` or lists `theme`.
  - Case key `pairs?: Pair[]`. Messages: `pairs: expected a list`; `pairs 1: a and b are required`; `pairs 1: normal and simulated must be numbers above 0`. A measure step with `cvd` in a case with no pairs: `step N: cvd needs pairs in the case`.
  - `cvd` joins `CHECKS`; exception kind `cvd` with entries `PairException`. Messages: `exceptions.cvd 1: a and b are required`; `exceptions.cvd 1: a reason is required`; `exceptions.cvd 1: themes must name dark or light`.
  - In `STEPS.measure`, when `checks` holds `cvd` and `ctx.hovering` is null: per pair (selectors filled with refs), `collectMarks([a])` and `collectMarks([b])`, the first sample of each through `cvdColour`. Own problems, before every failure problem: `cvd pair N: nothing matches <selector>`, `cvd pair N: cannot read the colour of <selector>`. Then `pairsTooClose(rows, exceptions.cvd ?? [], combo.theme)` into `failures.cvd`, one problem each, exactly `cvd <a> and <b> <distance> <vision>, under <target>`. The result gains `pairs: <rows measured>`.
  - Marks at rest (P6): when `ctx.hovering` is set, `STEPS.measure` collects neither marks nor pairs, and its result has no `marks` or `pairs` key. Contrast, colours, overlap and clip run as at rest: `failures.contrast` is reported, and the problem order of Task 4 holds (own problems first). Every measure result gains `atRest: boolean` (`ctx.hovering === null`).
  - Picture step gains `vision?: 'protanopia' | 'deuteranopia'` (message `step N: picture vision must be protanopia or deuteranopia`): `page.vision(vision)`, the capture, then `page.vision('none')`, in a `finally`.
  - `Page.vision(type: 'none' | 'protanopia' | 'deuteranopia'): Promise<void>` sends `Emulation.setEmulatedVisionDeficiency { type }`. `USED_METHODS` gains `'Emulation.setEmulatedVisionDeficiency'` at its end.

- [ ] **Step 1: Write the failing tests.**
  - `test/look-proof-measure.test.ts`, with `hex = (h: string): RGBA` in the test:
    - `simulate gives the palette's deuteranopia of the dark pink mark`: `simulate(hex('#EB84BB'), CVD.deutan)` close to `[167.784, 171.789, 184.385]` (each `toBeCloseTo(v, 2)`); protan `[141.297, 154.586, 188.927]`.
    - `oklab of the dark pink mark`: `[0.74107, 0.13794, -0.02972]`, each to 4 places.
    - `oklabDistance between teal and pink`: `#2CC5C5` and `#EB84BB`: normal `25.38`, protan `10.98`, deutan `2.12` (each to 2 places); `#FFFFFF` and `#000000` `100` to 2 places.
    - `pairsTooClose fails teal and pink under deuteranopia only`: targets `{ normal: 12, simulated: 6 }` → `[{ a: '.p1', b: '.pink', vision: 'deutan', distance: 2.1, target: 6 }]`.
    - `pairsTooClose passes dark teal and blue`: `#2CC5C5`, `#79B1F9`, `{ normal: 10, simulated: 6 }` → `[]` (12.04, 9.52, 8.24).
    - `pairsTooClose fails green and teal against the status target`: `#7BC27E`, `#2CC5C5`, `{ normal: 12, simulated: 6 }` → one failure, `vision: 'normal'`, `distance: 10.1`, `target: 12`.
    - `an exception names the pair in either order and only its themes`: the teal-pink row with exception `{ a: '.pink', b: '.p1', reason: 'approved, carried by letters and dots', themes: ['dark'] }` → `[]` for `'dark'`, one failure for `'light'`.
    - `cvdColour composites the fill and refuses what it cannot read`: `[208, 80, 127, 0.5]` over `[WHITE]` → `[231.5, 167.5, 191, 1]`; `null` for `fill: null`, for `image: true` and for a `gradient`.
    - `lists the methods the driver sends`: the existing list plus `'Emulation.setEmulatedVisionDeficiency'` last.
  - `test/look-proof-cdp.test.ts`, `vision sends the deficiency to emulate`: `page.vision('deuteranopia')` then `page.vision('none')` → two `Emulation.setEmulatedVisionDeficiency` messages with `{ type: 'deuteranopia' }` and `{ type: 'none' }`.
  - `test/look-proof-cases.test.ts`: `accepts cvd with pairs and a cvd exception`; one test per exact message above; `refuses a picture vision it does not know` (`'tritanopia'`).
  - `test/look-proof-cli.test.ts`, in `describe('STEPS')`, with `fakePage` (Task 1) and `countOf → 1`, `collectControls → []`, `collectClips → []`, and Task 4's failing `Plan` text sample:
    - `STEPS.measure puts pair problems before the cvd failures`: `ctx.hovering: null`; case `pairs: [{ a: '.p1', b: '.pink', normal: 12, simulated: 6 }, { a: '.p2', b: '.gone', normal: 12, simulated: 6 }]`; `collectMarks` answers by its selector: `.p1` and `.p2` → one sample with fill `hex('#2CC5C5')`, `.pink` → fill `hex('#EB84BB')` (each `backgrounds: [[0, 0, 0, 1]]`, `image: false`), `.gone` → `[]`; step `checks: ['cvd']`, theme `dark`. `problems` equals `['cvd pair 2: nothing matches .gone', 'cvd .p1 and .pink 2.1 deutan, under 6']`; `pairs` is 1; `atRest` is `true`.
    - `STEPS.measure after a hover still judges contrast but no marks or pairs`: `ctx.hovering: '#h'`, case `marks: ['.dot']` and the pairs above, step `checks: ['contrast', 'cvd']`. `calls` holds no `collectMarks`; `atRest` is `false`; `'marks' in result` and `'pairs' in result` are `false`; `failures.contrast` has one entry; `problems` equals `['contrast 3.86 to 1 for "Plan" at main > p']`.
    - `STEPS.picture resets the vision even when the capture fails`: `picture` rejects with `capture failed`; `STEPS.picture({ do: 'picture', name: 'start', vision: 'deuteranopia' }, ctx)` rejects with `capture failed`, and the `vision` calls are `['deuteranopia', 'none']`.
- [ ] **Step 2: Run** `npx vitest run test/look-proof-measure.test.ts test/look-proof-cdp.test.ts test/look-proof-cases.test.ts test/look-proof-cli.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement** the block, `Page.vision`, the case keys and kinds, `STEPS.picture` and the `measure` dispatch, and the types (`Check` gains `'cvd'`, `Case` gains `pairs?: Pair[]`, `exceptions` gains `cvd?: PairException[]`, the picture step gains `vision?`). Header comment on `CVD`: the source (Machado, Oliveira and Fernandes 2009, severity 1) and that the matrices are the palette's own. README: `cvd`, `pairs`, the `cvd` exception and `vision` pictures.
- [ ] **Step 4: Run** the four files and `npm run typecheck`. Expect PASS.
- [ ] **Step 5: Commit** `look-proof: a cvd check over the pairs a case lists, and pictures under simulated vision`.

### Task 7: a page case for the offline page, in an emulated colour scheme

Carries out step 1 (T1.6) of the release 1 build decisions, ruling P8.

**Files:**
- Modify: `scripts/look-proof/views.mjs:136-144` (beside `deskBridge`), `scripts/look-proof/views.d.mts:40-41`
- Modify: `scripts/look-proof/cdp.mjs`, `scripts/look-proof/cdp.d.mts` (`Page.scheme`)
- Modify: `scripts/look-proof/measure.mjs:8-20` (`USED_METHODS`)
- Modify: `scripts/look-proof/cases.mjs` (`CASE_KEYS`, `validateCase`), `scripts/look-proof/cases.d.mts`
- Modify: `scripts/look-proof/proof.mjs:586-600` (refusals before anything starts), `:655-725` (the per-combination start), `:335-349` (beside `startSource`); `scripts/look-proof/proof.d.mts:78`
- Modify: `scripts/look-proof/README.md:173-183` ("What it keeps where"), `:211-241`
- Test: `test/look-proof-views.test.ts`, `test/look-proof-cdp.test.ts`, `test/look-proof-cases.test.ts`, `test/look-proof-cli.test.ts` (`describe('the start-up marker')`, `:314-350`), `test/look-proof-measure.test.ts`, `test/look-proof-live.test.ts`

**Interfaces:**
- Consumes: `installRecorder`, `pollsIn`'s pattern, `startSource`'s pattern, `openPage`, `closeStartTabs`, `runSteps`.
- Produces:
  - `offlineBridge(): string` in `views.mjs`: source that defines `window.agentInboxDesk = { connection: async () => ({ mode: 'hub', label: 'studio', state: 'retrying', version: null }), onConnection: () => () => {}, retry: async () => ({ ok: false }) }`, the shape `electron/remote-preload.cjs` exposes, so `electron/remote-offline.js` draws "Can’t reach studio".
  - `Page.scheme(theme: Theme): Promise<void>` sends `Emulation.setEmulatedMedia { features: [{ name: 'prefers-color-scheme', value: theme }] }`. `USED_METHODS` gains `'Emulation.setEmulatedMedia'` after `'Emulation.setFocusEmulationEnabled'` (so the order ends `…, 'Emulation.setFocusEmulationEnabled', 'Emulation.setEmulatedMedia', 'Emulation.setEmulatedVisionDeficiency'`).
  - Case key `page?: string`: a repository-relative path to an `.html` file. Exact messages: `page: expected a repository path to an .html file` (absolute, a `..` segment, a backslash, or not ending `.html`; the accepted form is `/^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9._/-]+\.html$/`); `page: a page case seeds nothing`; `page: a page case sets no storage`; `page: a page case runs only the other-mac view` (its `views` must be exactly `["other-mac"]`, the view whose Mac the offline page stands for); `step N: wait needs the app's polls, which a page case does not have` (the same for `still` and `seed`).
  - `pageSource({ url, marker, desk }: { url: string; marker: string; desk: string }): string` in `proof.mjs`: runs only when `location.href === url`; runs `desk`; stamps `window[marker] = true`; installs the recorder once. `pageReadyIn(win, marker: string): boolean`: `win[marker] === true && win.document.readyState === 'complete'`.
  - Refusals before anything starts, in this order: (1) right after `const attach = o.mode === 'attach'` (`proof.mjs:586`), before the one-combination check, attach mode refuses a page case: `attach mode drives the app's own page, not the page case <name>` (a page case has two or four combinations and the other-mac view, so any later attach refusal would fire first); (2) after the three attach refusals and before `const forbidden = forbiddenRoots()` (`:600`), for each case with `page`, `resolve(REPO, page)` must be a file and `within(resolvedPath(file), resolvedPath(REPO))` (`:137`, as `--out` is checked at `:175`), else `the page <page> is not a file in the repository`.
  - The run loop, for a combination whose case has `page`, changes only the start-up: no `childEnv`, no viewer, no proxy, no seeder, so the combination makes no folder in the run folder (its entries stay `chrome`, `chrome-home`, `pids.json` and `tmp`). Then `openPage` (and `closeStartTabs` for the first), `Page.enable`, `Runtime.enable`, `Emulation.setFocusEmulationEnabled { enabled: true }`, `size`, `page.scheme(combo.theme)`, `Page.addScriptToEvaluateOnNewDocument { source: pageSource({ url: pathToFileURL(file).href, marker, desk: offlineBridge() }) }`, `Page.navigate` to that URL, then wait until `pageReadyIn` (100 ms steps, 10 s, else the error `the page did not load within 10 s`). During this wait an error whose message starts with `Runtime.evaluate: ` counts as not ready yet, as `pollsReach`'s `settling` does (`:356-361`); a closed connection still throws. Then two animation frames.
  - It then rejoins the shared tail at `:727-729`: `result.gutter`, the one context literal (`refs: {}` and `seeder: null` for a page case; `hovering: null`, `palette`, `page`, `marker`, `combo`, `out` as for every combination), and the one `runSteps(stepsFor(combo.case, combo.view), ctx)` call. No second context or `stepsFor` call is written, so the next pull request's change to `stepsFor` (a size argument) edits one call site.
- [ ] **Step 1: Write the failing tests.**
  - `test/look-proof-views.test.ts`, `offlineBridge names studio as retrying, with retry and onConnection`: evaluate the source with `new Function('window', source)` on a plain object; `await window.agentInboxDesk.connection()` equals `{ mode: 'hub', label: 'studio', state: 'retrying', version: null }`; `await window.agentInboxDesk.retry()` equals `{ ok: false }`; `typeof window.agentInboxDesk.onConnection(() => {})` is `'function'`.
  - `test/look-proof-cdp.test.ts`, `scheme sends prefers-color-scheme`: `page.scheme('dark')` → `[{ method: 'Emulation.setEmulatedMedia', params: { features: [{ name: 'prefers-color-scheme', value: 'dark' }] } }]`.
  - `test/look-proof-measure.test.ts`, `lists the methods the driver sends`: the full list with both new methods, in the order above.
  - `test/look-proof-cases.test.ts`: `accepts a page case` (`{ name: 'offline-page', about, page: 'electron/remote-offline.html', views: ['other-mac'], seed: [], steps: [{ do: 'picture', name: 'start' }, { do: 'see', selector: '#title' }] }` → `[]`); `refuses a page path that leaves the repository` (`'electron/../../x.html'` and `'../x.html'`); `refuses an absolute page path` (`'/Users/owner/x.html'`); `refuses a page that is not html` (`'electron/remote-offline.css'`); `refuses seeds, storage, other views and polls in a page case` (one assertion per exact message).
  - `test/look-proof-cli.test.ts`, `pageSource stamps its marker only on its own file` (as the `startSource` test at `:339`, with two stand-in `location.href` values) and `pageReadyIn needs the marker and a complete document`.
  - Same file, `refuses a page case in attach mode before it starts anything`: a scratch case file (the `accepts a page case` case), `runIn({ PATH, HOME: <scratch>/home, TMPDIR: <scratch>/tmp }, 'run', '--out', OUT, '--attach', '4410', '--viewer-port', '4411', '--db', '/tmp/x/inbox.db', '--case', file)` with no theme, size or view; exit 1, stderr exactly `look-proof: attach mode drives the app's own page, not the page case offline-page\n`, `readdirSync(tmp)` `[]`.
  - Same file, `refuses a page that is not a file before it starts anything`: the same case with `page: 'electron/missing.html'`, `run --out OUT --case <file>` (no attach); exit 1, stderr exactly `look-proof: the page electron/missing.html is not a file in the repository\n`, `readdirSync(tmp)` `[]` (without the refusal the run makes its folder and then fails for want of Chrome).
  - `test/look-proof-live.test.ts`:
    - `emulates prefers-color-scheme` (60 s): `chromeWith(html, 'body')` (the default `ready` is `'button'`, which this page has not) on a page whose `body` is white with `@media (prefers-color-scheme: dark) { body { background: #000 } }`; after `page.scheme('dark')`, `getComputedStyle(document.body).backgroundColor` is `'rgb(0, 0, 0)'`; after `page.scheme('light')`, `'rgb(255, 255, 255)'`.
    - `proves the offline page in both themes` (2 * `COMBO_MS`): write a case file in a scratch folder: name `offline-page`, `page: 'electron/remote-offline.html'`, `views: ['other-mac']`, `seed: []`, steps `picture start`, `see #title` with `text: 'Can’t reach studio'` and `exact: true`, `measure body` with `overlap`, `clip`, `contrast`. Run the command with `--case <file> --size 1440x900`. Expect exit 0, `report.ok`, combination ids `offline-page-other-mac-dark-1440x900` and `offline-page-other-mac-light-1440x900`, the `see` step ok in each, the measure step with at least 3 texts and 1 control, `report.unmeasured` `[]`, two PNG files, the one run folder's entries exactly `['chrome', 'chrome-home', 'pids.json', 'tmp']` (no combination folder), and every pid in `report.pids` gone (`waitUntil`).
- [ ] **Step 2: Run** `npx vitest run test/look-proof-views.test.ts test/look-proof-cdp.test.ts test/look-proof-measure.test.ts test/look-proof-cases.test.ts test/look-proof-cli.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement** the bridge, `Page.scheme`, the case key, the refusal, `pageSource`, `pageReadyIn` and the page branch of the run loop; types in each `.d.mts`. README: the `page` key, what the stand-in bridge says, that the theme comes from the emulated `prefers-color-scheme` and not from `localStorage`, and that a page case runs only the other-mac view; in "What it keeps where", one sentence that a page case's combinations start no viewer and make no folder in the run folder.
- [ ] **Step 4: Run** the five files, `npm run typecheck`, and `AGENT_INBOX_LOOK_PROOF=1 npx vitest run test/look-proof-live.test.ts -t "prefers-color-scheme|offline page"`. Expect PASS. If the offline page fails a check today, do not loosen it and do not add an exception: return the step, the path and the ratio or box numbers to the coordinator.
- [ ] **Step 5: Commit** `look-proof: a page case that opens a repository page in an emulated colour scheme`.

### Task 8: the whole step, proven on today's Home

Carries out the proof line of step 1 of the release 1 build decisions ("the tool's fast tests and `npm run test:look-proof`").

**Files:**
- Modify only if the run shows new findings: `test/look-proof-live.test.ts:71-82` (`HOME`), `:84-88` (`VIEW_FINDINGS`), and `scripts/look-proof/README.md:123-146` ("What today's Home fails")

**Interfaces:**
- Consumes: everything above. `home-today.json` is not changed; it turns on no new check.

- [ ] **Step 1: Run** `npx vitest run test/look-proof-env.test.ts test/look-proof-cases.test.ts test/look-proof-measure.test.ts test/look-proof-probes.test.ts test/look-proof-seed.test.ts test/look-proof-cdp.test.ts test/look-proof-cli.test.ts test/look-proof-views.test.ts test/look-proof-surfaces.test.ts test/look-proof-stop.test.ts test/look-proof-crash.test.ts test/look-proof-live.test.ts` and `npm run typecheck`. Expect PASS (the live file's Chrome tests skipped without the switch).
- [ ] **Step 2: Run** `npm run test:look-proof`, output to a file under `$TMPDIR`; read the failing tail only. Expect PASS. Task 5 makes the contrast sampler read pseudo-element text, so today's Home may show findings it did not before (a "·" or "›" drawn by `::before` at reduced opacity, for example). If it does: confirm each by its path and ratio in `report.json`, add each, exactly, to `HOME` and to the README's list, and list them in the pull request text with their cause. `HOME` is shared by all three views (`VIEW_FINDINGS`, `:84-88`): a finding seen in only some views goes into a per-view copy of `HOME` (for example `'other-mac': { ...HOME, ... }` built from it), not into `HOME`. A new entry in `report.unmeasured` (which `proveView` requires to be `[]`, `:251`) is not excepted and not recorded: return its path and reason to the coordinator and stop. Do not loosen a check and do not add an exception.
- [ ] **Step 3: Commit** (only when Step 2 changed a file) `look-proof: record what today's Home shows once pseudo-elements are measured`.

---

## What this pull request needs from the others

- From the coordinator: issue 821's pull request merged and `look/1` cut (decisions O1 and O4); this branch is `look/1-proof-checks`, based on `look/1`.
- For the next plan (steps 2 and 3, `look/1-proof-seeds` and `look/1-proof-cases`), the names this pull request makes, all defined in the Interfaces blocks above:
  - Steps: `{ do: 'hover', selector }`; `{ do: 'picture', name, vision?: 'protanopia' | 'deuteranopia' }`. Checks: `'colours'`, `'cvd'`. Case keys: `allow`, `pairs`, `page`; exception kinds `colours` (`{ selector, reason }`) and `cvd` (`{ a, b, reason, themes? }`).
  - A measure step's result: `{ problems, scope, texts, controls, clips, marks?, colours?, pairs?, atRest, failures: { contrast?, marks?, colours?: ColourFailure[], cvd?: CvdFailure[], overlap?, clip? }, unmeasured }`, with `ColourFailure = { path, colour, properties }` and `CvdFailure = { a, b, vision, distance, target }`. Its `problems` list its own problems first, then one per failure in the order contrast, marks, colours, cvd, overlap, clip. The live test's `otherProblems` (`test/look-proof-live.test.ts:136-147`) must subtract `failures.colours` and `failures.cvd` too once a case turns them on, and `findingsOf` must add `<state>: colour <colour> at <path>` and `<state>: cvd <a> and <b> <distance> <vision>` (with `a` and `b` as the case writes them).
  - A hover step's result: `{ selector, hit, hovered }`. Marks and pairs are measured only at rest: after a `hover` and before the next `press`, a measure step reports `atRest: false` and has no `marks` or `pairs`. It still reports `failures.contrast` (and colours, overlap, clip) and puts its own problems first; Task 6's `STEPS.measure after a hover still judges contrast but no marks or pairs` pins it.
  - A page case runs only `views: ["other-mac"]`, with `seed: []`, no `storage`, and no `wait`, `still` or `seed` step. Its combinations make no folder at all in the run folder (not an empty one): the run folder's entries are exactly `chrome`, `chrome-home`, `pids.json` and `tmp`, which Task 7's live test asserts.
  - Both branches of the run loop share one `runSteps(stepsFor(combo.case, combo.view), ctx)` call (`proof.mjs:729` today) and one context literal; step 2's change of `stepsFor` to take a size (`${combo.width}x${combo.height}`) edits that one call and covers page cases too.
  - `STEPS`, `StepContext` and `paletteReader` are exported from `proof.mjs`; `fakePage` (`test/look-proof-cli.test.ts`) and `parsingCanvas` (`test/look-proof-probes.test.ts`) are test helpers later tests may reuse.
  - The live test gains six `it`s inside `describe.skipIf(off)` (`hover applies :hover`, `reports a hover on a covered button`, `colours finds a pink wash and passes an allowed pink dot`, `reads a key cap drawn by ::after and a ring drawn by ::before`, `emulates prefers-color-scheme`, `proves the offline page in both themes`); step 2's rewrite of the case list keeps them.
- From `look/1-tokens` (step 4): the test that every key of `FAMILIES` exists in the real `design/look-tokens.json` (P19). Until then the real file has no `accentMark`, so a case that turned `colours` on would end with `look-tokens.json has no token accentMark`; no case does before step 24.

## Rulings made in this plan

1. Ruling: colours are read in the page through the canvas (`bytes`), and gradient and shadow strings are split into colour tokens in the page, each page function keeping its own copy of the token pattern; the pure `gradientStops` is the tested statement of that rule - the canvas reads every colour form Chrome computes, which a Node parser would have to reimplement - if wrong, a page copy drifts, which the live tests catch. (our call)
2. Ruling: a gradient sits above its element's own `background-color`, and its stops are each measured alone; a second gradient, a radial or conic one, or `url(...)` leaves the text unmeasured - a key cap's white-alpha fill is drawn over its own tile colour, and stacking layers is more code than release 1 needs - if wrong, a two-layer gradient reads one stop off, and `unmeasured: []` stops a case that meets one. (our call)
3. Ruling: the weakest-stop rule also serves marks - `judge` is shared, and a mark on a key cap would otherwise be unmeasured - no cost. (our call)
4. Ruling: `offMeaning(entries, allow, palette)` keeps the decisions' signature, and each entry carries `allowedBy` - a pure function cannot match selectors - if wrong, one extra field. (our call)
5. Ruling: a rendered colour equals a token when each channel is within 1 after rounding - the canvas rounds translucent channels - if wrong, an off-by-one colour is named by family instead of `rgb`, still a failure. (our call)
6. Ruling: the colours check's backdrop is `background-color` only; a translucent colour over a backdrop that never becomes opaque is unmeasured - neutrality, not contrast, is judged, and gradient stops are their own entries - if wrong, a translucent stop over a gradient is composited over the colour under it. (our call)
7. Ruling: `colours` also reads SVG `fill` and `stroke`, and reads `color` only on elements holding text of their own - P3's list leaves out SVG, but release 1's green ticks, which step 14 adds, are SVG paths, and an inherited colour on an empty box paints nothing - if wrong, a `currentColor` colour is read on the child instead. (our call)
8. Ruling: an `allow`, contrast exception or colours exception selector without a pseudo suffix matches by `closest` (on the host for a pseudo-element); one ending `::before` or `::after` matches only that pseudo-element of a host it matches - the rule exceptions already use, made precise for key caps and rings - no cost. (our call)
9. Ruling: the pointer stays where a `hover` left it until the next `press`, and meanwhile a measure step collects neither marks nor pairs (`atRest: false`) - P6: marks at rest only; a press already ends at (2, 2) - if wrong, a case presses something before measuring marks. (the decisions say, mechanism our call)
10. Ruling: `hoverStep` fails when the element is covered at its centre or does not match `:hover` - a hover on a cover would measure the wrong state - no cost. (our call)
11. Ruling: a `cvd` exception is `{ a, b, reason, themes? }`, matching the pair in either order, limited to its themes - step 24 excepts the light pairs the owner accepted in light only, and teal and pink in both - if wrong, one more field. (our call)
12. Ruling: `Emulation.setEmulatedVisionDeficiency` joins `USED_METHODS`, and `picture` may take `vision` - P5 allows pictures when the protocol lists the method, and it does - if wrong, every run fails at start on that browser, naming the method. (the decisions say)
13. Ruling: a page case runs only the other-mac view, seeds nothing, sets no storage, has no polls, and opens the file by its `file:` URL with a bridge in the `retrying` state - Electron loads the same file by `pathToFileURL` (`electron/hub-view.cjs:389`) for the other Mac, and `retrying` draws "Can’t reach studio" - if wrong, the refused form is pictured by hand. (our call)
14. Ruling: page paths are refused at validation when absolute, holding `..` or not ending `.html`, and again before anything starts unless the resolved path is a file inside the repository - a case is data anyone can write, and a refusal after Chrome starts cannot be tested without Chrome - no cost. (our call)
15. Ruling: distances are judged unrounded and reported to one place, ratios to two as today - the palette's tables use one place - no cost. (our call)
16. Ruling: each task adds its own lines to the README's case-format section; step 2 owns the findings section and the hand list - no cost. (our call)
17. Ruling: "home-today unchanged" in the decisions' proof line means the case file is unchanged; findings that pseudo-element text adds to today's Home are recorded exactly by Task 8 - P21 requires reading them, and the README forbids loosening a check - if wrong, step 2 re-records `TODAY` anyway. (our call)
18. Ruling: `STEPS` is exported for tests, and the step wiring (hover, the colours and cvd dispatch, problem order, `atRest`, vision reset) is unit-tested with a fake page keyed by page-function name - no live test turns these on, and the next plan's arithmetic depends on the exact problem strings - if wrong, one export only tests use. (our call)
19. Ruling: a pseudo-element is skipped when its own `visibility` is hidden or its opacity times its host's chain is not above 0 - today's `.nrow-asked::after` tooltip has `opacity: 0` on every ask row and would otherwise be a 1 to 1 failure - no cost. (our call)
20. Ruling: a page case changes only the run loop's start-up and rejoins the shared context and `stepsFor` call; attach mode refuses it before the one-combination check - one context gives page cases `palette` and `hovering` with no second copy, and the earlier attach refusals would hide the page-case message - no cost. (our call)
21. Ruling: the jsdom canvas stub for gradient and pseudo-element probes parses `rgb` and `rgba` and gives alpha 0 for anything else - the existing stub's opaque black stops every background walk at the first element - no cost. (our call)

Findings not taken: none. Every finding of the adversarial check was confirmed against the code and fixed.

## Self-review notes

- Coverage: P6 is Task 1; P4 is Task 2 (gradients) and Task 5 (pseudo-element samples); P3 and P19 are Tasks 3 and 4; P21 is Task 5 for all three collectors and `marks` selectors; P5 is Task 6, with pictures; P8 is Task 7; step 1's proof line is Task 8. Section 4.1's rows for step 1 (hover, weakest stop, pseudo-elements read, colours, cvd, the offline page in both schemes) each have a task. Switching the checks on in cases is step 24's (P14), the seeds and the live-test rewrite step 2's.
- Differences from the decisions, each a ruling above: `offMeaning`'s entries carry `allowedBy` (4); the gradient rule also covers marks (3); `colours` reads SVG fill and stroke (7); "home-today unchanged" read as the case file (17); hidden pseudo-elements are skipped (19). No difference from the design was found.
- The next plan's questions are answered in "What this pull request needs from the others": no combination folder for a page case; the one `stepsFor` call; contrast still judged after a hover, own problems first.
- Names used across tasks: every name in the File Structure table, plus `HoverStepResult`, `StepContext`, `Family`, `Palette`, `Allow`, `ColourSample`, `ColourFailure`, `Pair`, `PairException`, `CvdFailure`, `atRest`, `ctx.hovering`, `ctx.palette` and the test helpers `fakePage` and `parsingCanvas`, is defined once in an Interfaces block and used later with the same name and shape.
- Every "Run:" names a file that exists today or that an earlier step creates (`test/fixtures/look-proof-tokens.json` in Task 3). Every failing test named is new; the one existing test changed is `lists the methods the driver sends` (`test/look-proof-measure.test.ts:267`), in Tasks 6 and 7.
- Test values were computed from the palette's own colour code (contrast, simulation, OKLab), not estimated: 3.86, 5.95, 3.98, 2.6, 4.48, 7.48, 25.38, 10.98, 2.12, 12.04, 9.52, 8.24, 10.07.
