# Look release 1: edges in forced colours. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

Workers do not run the `unslop-code` skill; the coordinator runs it once over the branch before the pull request. Every commit subject starts with `look:` and carries no issue number. The pull request text names issues 830 and 818.

**Goal:** One small pull request, `look/1-forced` into `look/1`, that gives back an edge in forced colours (a Windows High Contrast theme) to every surface that had one before the new look, and lets the look proof tool take pictures with forced colours emulated.

**Architecture:** A surface that lost its border gets a 1 px outline at offset -1 px in the one existing `@media (forced-colors: active)` block of `public/style.css` (and one rule in the offline page's sheet), so nothing moves. The lists of what lost its edge are test constants, found on the day by a scratch finder that is not committed. The proof tool gains `page.scheme(theme, { forced })` and `proof.mjs run --forced`.

**Tech Stack:** plain CSS, ES modules in `scripts/look-proof/`, Vitest 4, `tsx`, `npm run typecheck`, headless Chrome through the DevTools protocol (Node 24).

**Spec:** issue 830, and `docs/superpowers/specs/2026-12-23-one-at-a-time-design.md` section 5 ("Neutral base with depth": each surface's edge outside forced colours) and section 7 ("Every proof").

**Where this sits.** Cut from `look/1` once the plan picture and issue 834's proof follow-up have merged; merged before the docs piece. Pieces still merging change `TODAY`, the cases and the README counts, so this plan names selectors and tests, not line numbers; every list has the command that finds it, and that command's output on the day wins (report each difference).

## What was measured

Chrome's emulation (`Emulation.setEmulatedMedia` with `forced-colors: active`, Chrome 159, both themes) forces colours as a real theme does, and computed style matched painted pixels every time: `box-shadow` computes to `none` and paints nothing; backgrounds are forced to `Canvas`; every border colour is forced to `CanvasText`, **and a border whose colour was `transparent` is painted too**; an outline is painted; `forced-color-adjust: none` keeps an element's own colours. The palette belongs to that Chrome version, so tests compare by relation, never by a colour literal. So an element that kept a transparent border already has an edge and needs no rule.

## Global Constraints

- The design, section 5, verbatim: "Cards sit one step above a near-black page with no hairline or shadow (light cards keep a 4.5% ring); insets a second step." and "Floating things take one deep soft shadow with a rim".
- The issue, verbatim: "Cover every surface that release 1 leaves without a border", "Choose one method for all of them", "Prove it with pictures taken with forced colours emulated."
- The block: one in `public/style.css`, before `@media (max-width: 1279px) {`; indented two spaces; under 60 lines; no colour literal; nothing moves.
- From the release 1 build decisions: no pull request adds a line to `TODAY` in `test/look-proof-live.test.ts`; a finding it causes is fixed in it. After adding a test file, run `node scripts/look-proof/proof.mjs surfaces --write`. Reports, `pids.json` and pictures are never committed. A piece that changes the proof tool ends with one full run.
- One proof run on the machine at a time (a full run takes about 20 minutes), in the background, output in a file under `$TMPDIR`, waited on by pid: `while kill -0 "$(cat <pidfile>)" 2>/dev/null; do sleep 15; done`. Stop only a recorded pid that `ps -o pid=,command= -p <pid>` confirms. No `rm`.

## Rule of scope

A selector is in scope when (1) on `origin/main` it drew a border or an outline on some side, and (2) at the top of `look/1` it draws none (its edge is now `border: 0`, a shadow, a fill or a gradient). A transparent border counts as drawn. What drew no edge on `origin/main` is "Known before the new look" (Task 5, pull request text only).

## Review Focus

1. A focused card, menu or switch keeps its 2 px focus ring. Task 3, "leaves every focus ring to the focus rule".
2. The narrow menus get an edge only in the narrow layout. Task 3, "draws the menu edges only where the narrow layout names its container".
3. Nothing moves in forced colours. Task 3, "sets nothing that changes a box"; Task 5 Step 6.
4. A later equal-weight reset (`.keyboard-panel:focus { outline: none; }`) erases an edge, or `:where()` drops a pseudo-element. Task 3, "marks every edge important"; Task 2, "keeps every pseudo-element out of :where()".
5. A forced picture overwrites a normal one, or a forced id reads as a `TODAY` combination. Task 4, "keeps a forced run's output apart".

## File Structure

New: `test/look-forced.test.ts`. Changed: the forced block, `electron/remote-offline.css`, the proof tool's `cdp`, `proof` and `cases.d.mts`, its README, `design/one-at-a-time/tests-by-surface.md`, and the tests each task names. `scripts/look-proof/measure.mjs` does not change.

---

### Task 1: take look/1 in, and emulate forced colours

Carries out the issue's "Check the browser's protocol documentation to see whether it can emulate forced colours".

**Files:**
- Modify: `scripts/look-proof/cdp.mjs` (`scheme`), `scripts/look-proof/cdp.d.mts` (`Page.scheme`)
- Test: `test/look-proof-cdp.test.ts` ("scheme sends prefers-color-scheme"), `test/look-proof-live.test.ts` (beside "emulates prefers-color-scheme")

**Interfaces:**
- Consumes: `chromeWith(html, ready)`, `page.send`.
- Produces: `page.scheme(theme: 'dark' | 'light', options?: { forced?: boolean }): Promise<void>`, sending both features every call (a call replaces the previous set).

- [ ] **Step 1: Take look/1 in.** Run: `git fetch origin && git switch -c look/1-forced origin/look/1 && grep -c '^\.step-mark {' public/style.css && grep -c spillByX scripts/look-proof/measure.mjs`. Expected: `1`, then a number above 0; else stop and report. Then `npx vitest run test/look-proof-live.test.ts > "$TMPDIR/look-forced-before.txt" 2>&1; tail -5 "$TMPDIR/look-forced-before.txt"`; keep the test total for Task 5.

- [ ] **Step 2: Change the fast test on purpose.** Rename it "scheme sends prefers-color-scheme and forced-colors none"; add "scheme with forced sends forced-colors active":

```ts
await page.scheme('dark')
expect(sent(devtools.seen.messages)).toEqual([{ method: 'Emulation.setEmulatedMedia', params: { features: [
  { name: 'prefers-color-scheme', value: 'dark' }, { name: 'forced-colors', value: 'none' }] } }])
// the new test: page.scheme('light', { forced: true }) sends 'light', then forced-colors 'active'
```

- [ ] **Step 3: See both fail.** Run: `npx vitest run test/look-proof-cdp.test.ts -t scheme > "$TMPDIR/look-forced-t1.txt" 2>&1; tail -30 "$TMPDIR/look-forced-t1.txt"`. Expected: 2 failed.

- [ ] **Step 4: Implement `scheme(theme, { forced = false } = {})`** in `cdp.mjs`, its doc line in `cdp.d.mts` (https://chromedevtools.github.io/devtools-protocol/tot/Emulation/#method-setEmulatedMedia; `USED_METHODS` already lists it).

- [ ] **Step 5: See them pass**, same command.

- [ ] **Step 6: Write the live test** "emulates forced colours as a real theme does" (60 000 ms). `chromeWith(PAGE, '#done')`: a `#fafafa` body; absolutely placed 40 x 40 boxes at top 20 px: `#shadow` left 20 (`box-shadow: 0 0 0 8px #f00`), `#fill` 100 (`background: #f00`), `#clear` 180 (`border: 4px solid transparent`), `#ring` 260 (`outline: 4px solid #f00`), and, with `forced-color-adjust: none`, `#canvas` 340 (`background: Canvas`) and `#canvastext` 420 (`background: CanvasText`); `#done` last. A local `paintedAt(page, x, y)` takes `Page.captureScreenshot` with `{ format: 'png', clip: { x, y, width: 1, height: 1, scale: 1 } }` and decodes it in the page (`createImageBitmap`, `OffscreenCanvas`) to `[r, g, b]`; `style(selector, property)` reads `getComputedStyle`.

```ts
for (const theme of ['dark', 'light'] as const) {
  await page.scheme(theme, { forced: true })
  expect(await page.evaluate("matchMedia('(forced-colors: active)').matches")).toBe(true)
  const ground = await paintedAt(page, 10, 100)
  expect(await style('#shadow', 'boxShadow')).toBe('none')
  expect(await style('#fill', 'backgroundColor')).toBe(await style('#canvas', 'backgroundColor'))
  expect(await style('#clear', 'borderTopColor')).toBe(await style('#canvastext', 'backgroundColor'))
  expect(await paintedAt(page, 181, 40)).not.toEqual(ground)   // the transparent border
  expect(await paintedAt(page, 257, 40)).not.toEqual(ground)   // the outline
  await page.scheme(theme)
  expect(await page.evaluate("matchMedia('(forced-colors: active)').matches")).toBe(false)
}
```

- [ ] **Step 7: Run it alone, in the background.** Run: `AGENT_INBOX_LOOK_PROOF=1 npx vitest run test/look-proof-live.test.ts -t 'emulates forced colours' > "$TMPDIR/look-forced-t1-live.txt" 2>&1 & echo $! > "$TMPDIR/look-forced-t1.pid"`; wait on the pid. Expected: 1 passed. If any assertion is false, stop and report: the plan rests on these values.

- [ ] **Step 8: Commit** the two tool files and two tests: `look: the proof tool emulates forced colours`.

### Task 2: the lists of what lost its edge

Carries out "Cover every surface that release 1 leaves without a border".

**Files:**
- Create: `test/look-forced.test.ts`
- Scratch, never committed: `$TMPDIR/look-forced-finder.ts` and the main sheets it reads

**Interfaces:**
- Consumes: `allRules`, `blocks`, `blockBody`, `collapse`, `readRepo`, `rule`, `splitSelectors`, `stripComments`, `topLevel` from `test/look-css.ts`.
- Produces in `test/look-forced.test.ts`: `LOST: Record<'surface' | 'held' | 'menu' | 'switch' | 'offline', string[]>` (in each rule's order); `EXCLUDED: Record<string, string>` (selector to reason); `MARKS = ['.step-mark', '.brand-mark']`; `css`, `offline` (comment-stripped sheets); `forced = blockBody(css, '@media (forced-colors: active)')`; `narrow = blockBody(forced, '@container compact-masthead (min-width: 0px)')`; `heads(sheet)`; `whereList(head)` (`splitSelectors` of the head's first `:where( )`, else `[]`); `OUTLINE(c)` = `` `outline: 1px solid ${c} !important; outline-offset: -1px !important;` ``.

- [ ] **Step 1: Run the scratch finder.** `$TMPDIR/look-forced-finder.ts` imports `blocks`, `splitSelectors`, `stripComments` from the worktree's `test/look-css.ts` by absolute path. For a pair of sheets (main, now):
  - walk `blocks()` of the comment-stripped sheet; skip `@keyframes` and the `@media` blocks for `forced-colors`, `prefers-reduced-motion` and `hover: none`; enter every other at-rule; a rule inside `@media (max-width: 1279px)`, at any depth, is narrow;
  - split selector lists; skip a selector holding `:hover`, `:focus` (any `:focus-*`) or `:active`;
  - per selector, fold in sheet order `border`, `border-<side>`, `border-style`, `border-width`, `border-<side>-style`, `border-<side>-width`, `outline`. A side is drawn when its style is not `none` or `hidden` and its width is not 0; colour is ignored; an outline that is not `none` or 0 draws every side. The wide state folds rules outside the narrow block; the narrow state folds the narrow rules on top;
  - print `  <selector>\tlost` when it drew a side in the wide state on main and draws none now; `N <selector>\tlost` when that holds in the narrow state only; `  <selector>\tgone` when it drew a side on main and is no longer a selector.

Run: `git show origin/main:public/style.css > "$TMPDIR/look-forced-main.css" && git show origin/main:electron/remote-offline.css > "$TMPDIR/look-forced-main-offline.css" && npx tsx "$TMPDIR/look-forced-finder.ts" "$TMPDIR/look-forced-main.css" public/style.css > "$TMPDIR/look-forced-scope.txt"; npx tsx "$TMPDIR/look-forced-finder.ts" "$TMPDIR/look-forced-main-offline.css" electron/remote-offline.css >> "$TMPDIR/look-forced-scope.txt"; cat "$TMPDIR/look-forced-scope.txt"`

Expected today, 40 lines: 36 wide `lost`; `.hub-strip-switch button + button` `gone`; `N` for `.closed-projects-popover` and `#projectDisclosure #rail`; `button` from the offline sheet.

- [ ] **Step 2: Sort the lines into families.**
  - **surface** (32), every wide `lost` line not named below: cards `#setup`, `.item`, `.nrow-card`, `.dash-focus`, `.ma-card`, `.ms-rows`, `.ms-review`, `.ms-card`, `.chats-usage-block`, `.sc`, `.stalled-fold`; insets `.card-context`, `.connect-confirm`, `.ma-json-text`, `.mac-approval`, `.rs-confirm`, `.rs-made`, `.sp-appr`, `.sp-ask`, `.sp-transcript-box`, `.structured-code`; floats `.launch-dialog`, `.lb-panel`, `.relay-panel`, `.mission-panel`, `.mission-detail-panel`, `.search-results`, `.dash-ribbon-tip`, `.keyboard-status`, `.selection-copy-status`, `.link-open-status`, `.guide-sheet`.
  - **held** (1): `.keyboard-panel` (its `:focus { outline: none; }` shows no ring).
  - **menu** (2): the `N` lines.
  - **switch** (2): `.hub-strip-switch`, and for the `gone` line `.hub-strip-switch button`, which draws those buttons now. By eye: the strip shows only in the desktop app's hub view.
  - **offline** (1): `button` (the page's one button, Retry).
  - **EXCLUDED**: `.board` ("the full board, `#boards .board[data-form=\"full\"]`, keeps the 1 px top border it had on main, transparent, which forced colours paint, and had no side edges there either"), `.dashboard-card` ("`.dashboard .dashboard-card` set `border: 0` on main").

Report a line that fits none of these, or a count that differs.

- [ ] **Step 3: Write the failing tests**, `describe('what lost its edge')`, every `LOST` array empty. `selectorsOf(sheet)` is the `splitSelectors` set over `allRules` of the sheet with its forced block cut out.

```ts
it.each(Object.keys(LOST))('lists %s selectors the stylesheet holds', (name) => {
  const list = LOST[name as keyof typeof LOST]
  expect(list.length).toBeGreaterThan(0)
  for (const s of list) expect(selectorsOf(name === 'offline' ? offline : css).has(s), s).toBe(true)
})
it('lists each selector once, and none of them excluded', () => {
  const all = [...Object.values(LOST).flat(), ...Object.keys(EXCLUDED)]
  expect(new Set(all).size).toBe(all.length)
})
it('draws each family with one rule', () => {
  const one = (sheet: string, list: string[], body: string) => blocks(sheet).filter((b) => b.head.endsWith(':not(:focus-visible)')
    && whereList(b.head).join() === list.join() && collapse(b.body) === body)
  expect(one(forced, LOST.surface, OUTLINE('CanvasText'))).toHaveLength(1)
  expect(one(forced, LOST.switch, OUTLINE('ButtonBorder'))).toHaveLength(1)
  expect(one(narrow, LOST.menu, OUTLINE('CanvasText'))).toHaveLength(1)
  expect(rule(forced, LOST.held[0]!)).toBe(OUTLINE('CanvasText'))
  expect(rule(blockBody(offline, '@media (forced-colors: active)'), 'button:not(:focus-visible)')).toBe('outline: 1px solid ButtonBorder; outline-offset: -1px;')
})
it('is the one forced block, before the width query, and the offline page has one', () => {
  expect(css.match(/@media \(forced-colors: active\)/g)).toHaveLength(1)
  expect(css.indexOf('@media (forced-colors: active)')).toBeLessThan(css.indexOf('@media (max-width: 1279px)'))
  expect(offline.match(/@media \(forced-colors: active\)/g)).toHaveLength(1)
})
it('keeps every pseudo-element out of :where()', () => {
  for (const h of [...heads(forced), ...heads(narrow)]) expect(whereList(h).filter((s) => s.includes('::')), h).toEqual([])
})
```

- [ ] **Step 4: See them fail.** Run: `npx vitest run test/look-forced.test.ts > "$TMPDIR/look-forced-t2.txt" 2>&1; tail -30 "$TMPDIR/look-forced-t2.txt"`. Expected: the five "lists" rows, "draws each family" and "is the one forced block" fail.

- [ ] **Step 5: Fill `LOST`, `EXCLUDED` and `MARKS`** from Step 2.

- [ ] **Step 6: See the lists pass**, same command. Expected: all pass but "draws each family with one rule" and "is the one forced block", red until Task 3 (say so in the report).

- [ ] **Step 7: Commit** `test/look-forced.test.ts`: `look: list every surface the new look left without an edge`.

### Task 3: the forced block

Carries out "Choose one method for all of them".

**Files:**
- Modify: `public/style.css` (the block under `@media (forced-colors: active) {`), `electron/remote-offline.css` (end), `design/one-at-a-time/tests-by-surface.md` (regenerated)
- Test: `test/look-forced.test.ts`; `test/look-ink.test.ts` ("goes back to the native checkbox in forced colours, which paint the drawn switch as none"; `focusRules` in `describe('focus and links (S15, S16)')`); `test/shell.test.ts` ("the compact project-menu rules live INSIDE the single @media block")

**Interfaces:**
- Consumes: Task 2's names.
- Produces the block, in this order (`L(name)` is `LOST[name].join(', ')`, wrapped at about 160 characters):

```css
@media (forced-colors: active) {
  .settings-switch-row > input[type="checkbox"] { appearance: auto; width: 18px; height: 18px; }
  :where(L(surface)):not(:focus-visible) { outline: 1px solid CanvasText !important; outline-offset: -1px !important; }
  .keyboard-panel { outline: 1px solid CanvasText !important; outline-offset: -1px !important; }
  :where(L(switch)):not(:focus-visible) { outline: 1px solid ButtonBorder !important; outline-offset: -1px !important; }
  :where(:focus-visible, .floating-search:focus-within, .find-field:focus-within) { outline-color: Highlight !important; }
  .step-mark, .brand-mark { forced-color-adjust: none; }
  @container compact-masthead (min-width: 0px) {
    :where(L(menu)):not(:focus-visible) { outline: 1px solid CanvasText !important; outline-offset: -1px !important; }
  }
}
```

The offline sheet ends with, on three lines, `@media (forced-colors: active) {` / `  button:not(:focus-visible) { outline: 1px solid ButtonBorder; outline-offset: -1px; }` / `}`. `.app-shell`'s container is named only inside the width query, so the nested `@container` matches only in the narrow layout.

- [ ] **Step 1: Write the failing tests**, `describe('the forced block')`:

```ts
it('colours focus Highlight', () => expect(rule(forced, ':where(:focus-visible, .floating-search:focus-within, .find-field:focus-within)')).toBe('outline-color: Highlight !important;'))
it('draws the menu edges only where the narrow layout names its container', () => {
  expect(rule(topLevel(css), '.app-shell')).not.toMatch(/container:/)
  expect(rule(blockBody(css, '@media (max-width: 1279px)'), '.app-shell')).toMatch(/container: compact-masthead \/ inline-size;/)
  for (const s of LOST.menu) expect(heads(forced).some((h) => !h.startsWith('@') && h.includes(s)), s).toBe(false)
})
it('leaves every focus ring to the focus rule', () => {
  for (const r of allRules(forced).filter((r) => /(?:^|[;\s])outline:/.test(r.body) && r.selector !== '.keyboard-panel'))
    expect(r.selector).toMatch(/:not\(:focus-visible\)$/)
})
it('sets nothing that changes a box', () => {
  for (const r of allRules(forced).filter((r) => !r.selector.startsWith('.settings-switch-row')))
    for (const m of r.body.matchAll(/([\w-]+)\s*:/g)) expect(['forced-color-adjust', 'outline', 'outline-color', 'outline-offset']).toContain(m[1])
})
it('marks every edge important', () => {
  for (const r of allRules(forced).filter((r) => /outline|border/.test(r.body)))
    for (const d of r.body.split(';').filter((d) => d.trim())) expect(d, r.selector).toMatch(/!important\s*$/)
})
it('keeps the author colours of the step marks and the logo', () => expect(rule(forced, MARKS.join(', '))).toBe('forced-color-adjust: none;'))
it('stays well under 100 lines', () => expect(forced.split('\n').length).toBeLessThan(60))
```

- [ ] **Step 2: Change the guards on purpose.**
  - `test/look-ink.test.ts`, "goes back to the native checkbox...": `expect(rule(blockBody(css, '@media (forced-colors: active)'), sw)).toBe('appearance: auto; width: 18px; height: 18px;')` (it pinned the whole block; now the switch's rule in it).
  - `test/look-ink.test.ts`, `focusRules`: filter on `r.selector.replace(/:not\(:focus-visible\)/g, '')`, else "draws every focus outline as the 2 px ink ring" fails on the surface rule.
  - `test/shell.test.ts`, "the compact project-menu rules live INSIDE...": `const media = css.indexOf('@media (max-width: 1279px)')`; `css.search(/@media\s*\(/)` finds the forced block first, and the menu's forced rule would pass it falsely.

Unchanged and passing: "has exactly one responsive @media rule, appended at EOF", `test/guide-sheet-css.test.ts`, `test/dom/ux-plans.test.ts`, `test/find-style.test.ts` (`@container` is not `@media`; their slices start after the block); `test/remote-offline.test.ts`, `test/look-stray.test.ts`, `test/look-tokens.test.ts` (system colours are not literals).

- [ ] **Step 3: See the new tests fail.** Run: `npx vitest run --maxWorkers=2 test/look-forced.test.ts test/look-ink.test.ts test/shell.test.ts > "$TMPDIR/look-forced-t3.txt" 2>&1; tail -40 "$TMPDIR/look-forced-t3.txt"`. Expected: Task 2's two red tests, "colours focus Highlight" and "keeps the author colours" fail; the rest pass (some vacuously).

- [ ] **Step 4: Write the block and the offline rule**, with one comment above the new rules: `/* Forced colours: each surface that lost its border gets a 1 px edge; nothing moves (issue 830). */`

- [ ] **Step 5: See them pass, then every stylesheet reader.** Run: `npx vitest run --maxWorkers=2 $(grep -lE "style\.css|remote-offline\.css" test/*.test.ts test/dom/*.test.ts) > "$TMPDIR/look-forced-t3b.txt" 2>&1; tail -20 "$TMPDIR/look-forced-t3b.txt"`. Expected: all pass (55 files today). Then `node scripts/look-proof/proof.mjs surfaces --write` and `npm run typecheck`.

- [ ] **Step 6: Commit** the two sheets, three tests and `design/one-at-a-time/tests-by-surface.md`: `look: every surface keeps an edge in forced colours`.

### Task 4: `proof.mjs run --forced`

Carries out "Prove it with pictures taken with forced colours emulated".

**Files:**
- Modify: `scripts/look-proof/proof.mjs` (`USAGE`, `parseRunArgs`, `STEPS.measure`, `runProof`), `proof.d.mts`, `cases.d.mts` (`Combo`)
- Test: `test/look-proof-cli.test.ts`

**Interfaces:**
- Consumes: `page.scheme(theme, { forced })`.
- Produces, helpers of the `--forced` run only, exported from `proof.mjs` and typed in `proof.d.mts` (which adds `Check` to its import from `./cases.mjs`):

```ts
// RunOptions gains forced?: true (absent without the option); Combo gains forced?: true
export function clipAndOverlap(checks: readonly Check[]): Check[]  // keeps 'overlap' and 'clip', in order
export function forcedTwin(combo: Combo): Combo                    // { ...combo, id: `${combo.id}-forced`, forced: true }
export function outDirOf(o: RunOptions): string                    // join(o.out, 'forced') when forced, else o.out
export function emulateMedia(page: Page, combo: Combo): Promise<void>
// forced: page.scheme(theme, { forced: true }); else a page case: page.scheme(theme); else nothing
```

`parseRunArgs` reads `--forced` beside the usual filters and refuses it with `--attach`. `USAGE`'s first form gains ` [--forced]` after `[--chrome <path>]`. `STEPS.measure` uses `ctx.combo.forced ? clipAndOverlap(step.checks) : step.checks` for every check and for `emptyMeasure`. `runProof`, when forced, maps combos through `forcedTwin`; it makes `outDirOf(o)` with `mkdirSync(..., { recursive: true })` where it makes `o.out`, passes `out: outDirOf(o)` in the step context and writes `report.json` there; it calls `emulateMedia` after `page.size(...)`, before either navigation, in place of the page case's own `page.scheme(combo.theme)`. Without `--forced`, nothing changes.

- [ ] **Step 1: Write the failing tests** (import `expandCase` and `loadCase` from `scripts/look-proof/cases.mjs`). In `describe('the run command refuses bad arguments')`, "names --forced in its usage": `(await run()).stderr` contains `[--chrome <path>] [--forced], or`. In `describe('parseRunArgs')`:

```ts
it('reads --forced with the filters, and leaves a run without it as it was', () => {
  expect(parseRunArgs(['run', '--out', OUT, '--forced', '--view', 'this-mac', '--theme', 'dark', '--size', '1000x700']))
    .toMatchObject({ mode: 'run', forced: true, views: ['this-mac'], themes: ['dark'], sizes: [[1000, 700]] })
  expect('forced' in parseRunArgs(['run', '--out', OUT])).toBe(false)
  expect(() => parseRunArgs(['run', '--attach', '4410', '--viewer-port', '4411', '--db', '/tmp/x/inbox.db', '--out', OUT, '--forced']))
    .toThrow("--forced runs in the tool's own Chrome, so it takes no --attach")
})
it("keeps a forced run's output apart", () => {
  const combo = expandCase(loadCase(join(REPO, 'scripts', 'look-proof', 'cases', 'home-today.json')), { views: ['this-mac'], themes: ['dark'], sizes: [[1000, 700]] })[0]!
  expect(forcedTwin(combo)).toEqual({ ...combo, id: 'home-today-this-mac-dark-1000x700-forced', forced: true })
  expect(outDirOf(parseRunArgs(['run', '--out', OUT, '--forced']))).toBe(join(resolve(OUT), 'forced'))
  expect(outDirOf(parseRunArgs(['run', '--out', OUT]))).toBe(resolve(OUT))
})
it('keeps only overlap and clip in a forced run', () => {
  expect(clipAndOverlap(['overlap', 'clip', 'contrast', 'colours', 'cvd'])).toEqual(['overlap', 'clip'])
  expect(clipAndOverlap(['contrast'])).toEqual([])
})
it('emulates forced colours only in a forced run, and otherwise the scheme for a page case alone', async () => {
  const calls: unknown[][] = []
  const page = { scheme: async (...a: unknown[]) => void calls.push(a) } as unknown as Page
  const app = { theme: 'dark', case: {} }, file = { theme: 'light', case: { page: 'electron/remote-offline.html' } }
  for (const c of [app, file, { ...app, forced: true }, { ...file, forced: true }]) await emulateMedia(page, c as never)
  expect(calls).toEqual([['light'], ['dark', { forced: true }], ['light', { forced: true }]])
})
```

In `describe('STEPS')`, "a forced measure runs only overlap and clip": ctx `{ page, refs: {}, hovering: null, combo }`, `fakePage` answering `countOf` 1 and `collectTexts`, `collectControls`, `collectClips` `[]`; the step `{ do: 'measure', scope: 'body', checks: ['overlap', 'clip', 'contrast'] }` gives `Object.keys(r.failures).sort()` equal to `['clip', 'overlap']` under `combo: { forced: true, case: {} }`, and containing `'contrast'` under `combo: { case: {} }`.

- [ ] **Step 2: See them fail.** Run: `npx vitest run test/look-proof-cli.test.ts > "$TMPDIR/look-forced-t4.txt" 2>&1; tail -30 "$TMPDIR/look-forced-t4.txt"`. Expected: the new tests fail; the others pass.

- [ ] **Step 3: Implement** as in Interfaces.

- [ ] **Step 4: See them pass**, same command, then `npm run typecheck`.

- [ ] **Step 5: Commit** the three tool files and the test: `look: the proof tool takes pictures with forced colours emulated`.

### Task 5: the README part, the pictures and the one full run

Carries out the issue's pictures and the piece's proof.

**Files:**
- Modify: `scripts/look-proof/README.md` (new "## Forced colours" after "## What only a person can check"; one item in that list; "## The two commands"; "## What it keeps where")
- Test: `test/look-proof-live.test.ts`, "the README states how many lines each case has in TODAY" (unchanged)

**Interfaces:**
- Consumes: Tasks 1 to 4. Produces: the README part, pictures (never committed), the pull request text.

- [ ] **Step 1: Write "## Forced colours"**: what `--forced` does (output in `<out>/forced/`, ids ending `-forced`); that only overlap and clip run, because the system picks every colour, so contrast, marks, colours and cvd would judge the user's theme, not the app's palette; that it adds nothing to `TODAY`; that it cannot see a real Windows theme, other palettes or the hub strip's switch; that a later piece which removes a border reruns the finder (Task 2 Step 1's rule, written out) and extends `LOST`. "## The two commands" gains `--forced`; "## What it keeps where" gains `forced/`. "## What only a person can check" gains, its count word raised by one: "Forced colours on a real Windows theme: on a Windows build, turn on a contrast theme and look at a card, the Keys sheet, a menu, the launch dialog, the hub strip's switch and a plan's step marks. The tool emulates one palette in Chrome."

- [ ] **Step 2: Check and commit.** Run: `npx vitest run test/look-proof-live.test.ts > "$TMPDIR/look-forced-t5.txt" 2>&1; tail -8 "$TMPDIR/look-forced-t5.txt"`. Expected: fast tests pass, live ones skipped. Commit: `look: the README says what a forced-colours run covers and what stays by eye`.

- [ ] **Step 3: Take look/1 in again.** Run: `git fetch origin && git merge origin/look/1`. Expected: no conflict, or one resolved keeping both sides; the finder prints the same lists (else extend `LOST` and the block, in their own commit).

- [ ] **Step 4: Take the pictures.** `OUT="$TMPDIR/look-forced-pictures"`; report its path. Row by row, run the normal twin, then the same with `--forced`, each in the background and waited on: `node scripts/look-proof/proof.mjs run [--forced] --case scripts/look-proof/cases/<case>.json --view <view> --theme <theme> --size <size> --out "$OUT/<case>" > "$TMPDIR/look-forced-<case>[-forced].txt" 2>&1 & echo $! > "$TMPDIR/look-forced-run.pid"`.

| case | view | theme | size | families it shows | twin's clip, overlap or moved lines today |
|---|---|---|---|---|---|
| home-today | this-mac | dark | 1440x900 | surface: the open queue card, Details | some, in every combination |
| look-plans | this-mac | light | 1000x700 | surface: an expanded plan, step detail, Plan flow | some, in every combination |
| look-dialogs | this-mac | dark | 1000x700 | surface: Review queue, Handoffs; menu: both narrow menus | the Review queue's reply box, in every combination |
| look-sheets | this-mac | light | 1000x700 | surface: Settings, guide sheet, search results; held: Keys | none |
| look-agents | this-mac | dark | 1000x700 | surface: the session panel's insets | none |
| look-cards | this-mac | light | 1000x700 | surface: agent cards, a card's JSON | none |
| look-offline | other-mac | dark | 1440x900 | offline: Retry | none |

`look-find`, `look-calm` and `look-empty` reach no family these miss. Check each row against its case's steps on the day; swap a row that shows no family for its other theme or size, and say so.

- [ ] **Step 5: Look at every picture.** Open each `$OUT/<case>/forced/*.png` with the Read tool and say, family by family, whether its edge is plain to see, naming the picture, and that nothing moved against the twin.

- [ ] **Step 6: Compare the lines.** A scratch `$TMPDIR/look-forced-compare.ts` reads a row's two `report.json` files with `findingsOf`, `statesOf`, `heldOf` (`test/look-proof-findings.ts`) and `stepsFor` (`scripts/look-proof/cases.mjs`), as `proveCase` does, keeps lines matching `/: (?:clip|overlap) |^moved /`, and prints those only in the forced run and only in the twin. The twin stands for `TODAY`; the full run proves it equal. Then:
  - a forced-only line on an element this block styles: fix the rule so nothing moves, in its own commit; run the row again;
  - any other forced-only line (the Settings switch's 18 by 18 checkbox, or an element that paints nothing): stop and report; never record it;
  - a missed press (the Find tab in the narrow strip) or the reply box's 2 px clip (`textarea.reply-input`) missing once: run the row once more, name it in the pull request text, change nothing.

- [ ] **Step 7: The one full run, in the background.** Run: `npm run test:look-proof > "$TMPDIR/look-forced-full.txt" 2>&1 & echo $! > "$TMPDIR/look-forced-full.pid"`; wait on the pid (`sleep 60` between checks). Expected: 112 combinations find exactly what `TODAY` holds that day; the total is Task 1 Step 1's plus one, "emulates forced colours as a real theme does". If one combination fails only for a missed press or a missing reply-box clip line (as in Step 6), run that case once more alone in the background (`proof.mjs run --case <file> --view <view> --theme <theme> --size <size> --out "$TMPDIR/look-forced-again"`, waited on by pid), name it in the pull request text, and change nothing; anything else stops the work. Then Task 3 Step 5's command with `test/look-proof-cdp.test.ts test/look-proof-cli.test.ts` added, into `"$TMPDIR/look-forced-wide.txt"`, and `npm run typecheck`.

- [ ] **Step 8: Write the pull request text:** the rule of scope; what was measured; each family's selectors, count and rule; the exclusions with their reasons; "Known before the new look" (below); the three guards changed on purpose; every test added, by name; where the pictures are (`$OUT`, not committed) and what each shows; what ran; left out on purpose: an edge measure and a forced pass in every full run (the issue asks for one method and pictures, and the measurement showed half the candidate families need no rule); what stays by eye; issues 830 and 818.

"Known before the new look", for a follow-up issue, each with its grep over `git show origin/main:public/style.css`:
- no edge on main: `.dashboard .dashboard-card`, `.closed-banner`; no side edges: `#boards .board[data-form="full"]`;
- chosen, current or pressed shown by a fill or inset shadow (`.nrow.selected`, `.ma-card[aria-current]`, `.opt-pill.rec`): `grep -nE 'aria-selected="true"\]|aria-pressed="true"\]|aria-current|\.selected\b|\.active\b|:checked|data-active' | grep -E 'background|box-shadow|border'` (20 lines today);
- shown by a border colour alone: `.header-toggle.active`, `.keyboard-tools button[aria-pressed="true"]`, `[data-go-prefix] button`, `body.sidebar-collapsed #agentSelect`, `.search-box:focus`, `.mission-node:focus-within`, the narrow `#tabs .tab[aria-selected="true"]`, `.search-result[aria-selected="true"]`;
- the pane resizer's focus bar (a `::after` fill);
- counts and pills with a fill only: `grep -nE '^\s*[^{]*(count|badge|chip|tag)\b[^{]*\{[^}]*background' | grep -v 'border:\s*1px solid'` (27 lines today);
- marks drawn by a fill: `.plan-seg`, `.pl-bar > i`, `.sc-bar`, `.pdot`, `.rail-dot`, the ribbon's bars and track.

## What this pull request needs from the others

Every other look piece in `look/1` first; the docs piece after, raising any by-eye count it quotes by one; the coordinator files "Known before the new look" as a follow-up issue.

## Rulings made in this plan (the coordinator or the owner can change any)

1. Ruling: one method, a 1 px outline at offset -1 px; a kept transparent border gets none - an outline takes no space, and Chrome paints a transparent border - cost if wrong: 1 px of fill covered at the rim. (our call)
2. Ruling: edges `!important`, lists in `:where()` with no pseudo-element, focus left out by `:not(:focus-visible)` - `.keyboard-panel:focus` has equal weight; a forgiving list drops `::after` silently - cost if wrong: a later important rule wins. (our call)
3. Ruling: CanvasText for surfaces, ButtonBorder for the switch and Retry, Highlight for focus (https://developer.mozilla.org/en-US/docs/Web/CSS/system-color) - a real theme draws controls and selection with them - cost if wrong: one word per rule. (our call)
4. Ruling: `forced-color-adjust: none` on `.step-mark` and `.brand-mark` - five step states merge in one system colour; the logo's black glyph vanishes on a dark Canvas - cost if wrong: both keep the app's colours in a user's theme. (our call)
5. Ruling: the narrow menus' rule sits in a nested `@container compact-masthead (min-width: 0px)` - no second forced block, no nested `@media` - cost if wrong: the rule reaches the wide sidebar if the container moves; Task 3 pins it. (our call)
6. Ruling: `.board` and `.dashboard-card` excluded; the hub strip's switch by eye - neither had side edges on main; no case reaches the hub view - cost if wrong: two surfaces stay edgeless. (our call)
7. Ruling: lists are test constants from an uncommitted finder; no edge measure or forced pass; the full run keeps 112 combinations - the issue asks for one method and pictures - cost if wrong: a later piece removes an edge unseen. (the decisions say)
8. Ruling: a forced run measures clip and overlap only - the system picks every colour - cost if wrong: a forced contrast problem shows only in pictures. (our call)

Findings not taken:
- "Fold 'What this pull request needs from the others' into 'Where this sits'": it keeps its heading, cut to one sentence, because the plan format ends with it.
- "Under about 3,500 words": every cut the finding named is made, and the prose is about 3,200 words; `wc -w` still gives about 5,000 because it counts each selector, command and test assertion, which are the checked facts a builder cannot find alone.

## Self-review notes

- Spec coverage: the protocol check is Task 1; "cover every surface" Tasks 2 and 3; "one method" Task 3; "pictures" Tasks 4 and 5.
- Names match across tasks: `LOST`, `EXCLUDED`, `MARKS`, `forced`, `narrow`, `heads`, `whereList`, `OUTLINE`, `clipAndOverlap`, `forcedTwin`, `outDirOf`, `emulateMedia`.
- Moving counts (the finder's 40 lines, 55 stylesheet readers, the live total, `TODAY`) are today's values, never asserted.
