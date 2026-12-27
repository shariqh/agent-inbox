# Look release 1: corners (the corner scale applied). Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

Workers do not run the `unslop-code` skill; the coordinator runs it once over the branch before the pull request. Every commit subject starts with `look:` and carries no issue number. The pull request text names issue 818.

**Goal:** One pull request, `look/1-corners` into `look/1`, that gives every rounded surface the corner of the scale its kind takes (cards, panels and lists 26, insets and answer tiles 18, menus 16, tips 10, hint keys 7, rows and controls 12, the top search and Find's field as pills), deletes `--radius-card` and `--radius-window`, and leaves `TODAY` with no line added.

**Architecture:** Step 18 (`look/1-corners`, T18.1) of the release 1 build decisions, in one pull request with its own proof run (the coordinator's ruling C1). Corners are CSS values in `public/style.css`, pinned as text through `test/look-css.ts` in a new `test/look-corners.test.ts`; the gate that every corner reads a scale name stays in `test/look-shape.test.ts`. Tasks 1 to 4 repoint by kind of surface, Task 5 deletes the two names once nothing reads them, Task 6 is the proof run. No script, page or layout value changes.

**Tech Stack:** plain CSS custom properties, JSON, Vitest 4 with jsdom (`npx vitest run <file>`), `tsc --noEmit` (`npm run typecheck`), the proof tool in `scripts/look-proof/` (Node 24, headless Chrome).

**Spec:** `docs/superpowers/specs/2026-12-23-one-at-a-time-design.md`, section 5 (Look: Corners, and "Cards sit one step above a near-black page ... insets a second step"). Exact values come from section 3.1 of the look specification the design points to (`spec.md`, which `look/1-docs` copies to `design/one-at-a-time/spec.md`); Global Constraints copies them. Where the design and the release 1 build decisions differ, the design wins and a ruling says so.

Rulings carried out: K3, K20, K21, K22, S23, S26, S27 (corners only), O7, P13, P17, P18, P20, C1, C11. Line numbers are those of branch `look/1-type`. The depth, ink, green and type proof tasks and the measure correction merge into `look/1` before this branch is cut; they edit only `test/look-proof-live.test.ts`, the README and the proof tool, so the stylesheet lines hold, but find every edit by the selector quoted beside it, never by its line number alone.

## Global Constraints

From the design, section 5, verbatim:

- "**Corners**: card, panel, list, launcher and Keys sheet 26; inset, answer tile and launcher tile 18; menu and hover card 16; result row 14; control, row, queue row, rail button and strip item 12; answer key 11; logo and tip 10; hint key 7; timeline pill 6 (7 on Agents); plan-bar segment 3; pill 999 (the reply field 22 beside a tall pill); the guide sheet is square."
- "Cards sit one step above a near-black page with no hairline or shadow (light cards keep a 4.5% ring); insets a second step." "Floating things take one deep soft shadow with a rim." "Other sizes (... the top search 380 by 36, toggles 40 by 24, other fields 40 px at radius 20 ...) come from the mockup's CSS."

From the look specification, section 3.1 (round 6 value first, today's second): "Card, panel, list, stat strip, Agents timeline card | 26 | 20"; "Launcher, Keys sheet, large pop-ups | 26 | 18"; "Inset, option (answer tile), launcher tile | 18 | 14"; "Control, row, queue row, rail button, strip item, quiet menu row | 12 | 10"; "Menu; tip; timeline hover card | 16; 10; 16"; "Hint key (`kbd`) | 7 | 6"; "Tall pill, top search, file chip, kind pill, count | 999".

The corner scale (the release 1 build decisions, names table; CSS `--radius-<key>`, JSON `corners.<key>` in `design/look-tokens.json`):

| Key | px | Used by |
|---|---|---|
| `panel` | 26 | card, panel, list, launcher, Keys sheet, large pop-ups and dialogs |
| `tile` | 18 | inset, answer tile, launcher tile |
| `menu` | 16 | menu, hover card, archived-projects popover |
| `result` | 14 | launcher result row (release 4) |
| `control` | 12 | control, row, queue row, rail button, strip item, quiet menu row, a Settings toggle's track |
| `key` | 11 | answer key cap (step 21) |
| `small` | 10 | logo, tip, the strip switch's track, result icon tile |
| `hint` | 7 | hint key, the strip switch's chosen part, an Agents timeline pill |
| `lane` | 6 | timeline pill (release 5) |
| `seg` | 3 | plan-bar segment (step 26) |
| `field` | 20 | a 40 px field (step 19) |
| `reply` | 22 | a 44 px field beside a tall pill (step 19) |
| `pill` | 999 | pills, counts, top search, file chips, the ribbon's quiet bars |
| leaving `card` | 12 | deleted by this pull request (Task 5) |
| leaving `window` | 16 | deleted by this pull request (Task 5) |

`50%` stays for discs, dots and a toggle's knob; `0` for the guide sheet and for joins.

From the release 1 build decisions (binding; the builder does not have that file):

- K20: the scale above. K21: `--radius-card` (12) and `--radius-window` (16) leave; this pull request repoints each use by what the surface is, then deletes both. On `look/1-type`, `grep -c 'var(--radius-card)' public/style.css` prints 41 and `grep -c 'var(--radius-window)' public/style.css` prints 0 (the depth pull request removed the window uses; `test/look-depth.test.ts` "uses no window corner any more" pins it).
- K22: the guide sheet is square (radius 0), set by depth; it stays.
- K3: the pull request that removes a leaving name's last use deletes the token, its CSS line, its `design/look-tokens.json` entry and its `LEAVING` entry in `test/look-tokens.test.ts`.
- O7: this pull request does not edit `DESIGN.md`; `look/1-docs` merges after it.
- P13: no pull request adds a line to `TODAY`; a finding it causes is fixed in it, in the task that caused it. C11: a `TODAY` line may change its ratio or size in place when the same element still fails for the same cause and a later step owns it; the count does not grow and the pull request text lists each one. P17: when selectors are added or moved, `node scripts/look-proof/proof.mjs surfaces --write`. P18: reports, `pids.json` and pictures are never committed. P20: each step's proof runs its named cases.
- Later steps own whole controls: step 19 fields (40 px at radius 20, the reply field 44 px at 22), step 20 main and quiet buttons (quiet buttons become pills), step 21 answer tiles' material, key caps' material, counts and the segmented control, step 24 discs and the ribbon's bars, step 26 plan bars and segments (radius 3).
- No `@media` or `@container` block is added (the guard in `test/shell.test.ts` allows one width block, one reduced-motion block and one forced-colours block, and several tests read the end of the stylesheet). No corner, type or spacing name is added or renamed. Spacing is fixed: `--sp-1` 4, `--sp-2` 8, `--sp-3` 12, `--sp-4` 16, `--sp-5` 24, `--sp-6` 32, and `--sp-6px`, `--sp-10px`, `--sp-14px`, `--sp-18px`, `--sp-22px`. This pull request changes no padding, size or margin (ruling 3).

## Review Focus

1. **A deleted name still read somewhere**: `var(--radius-card)` left in a stylesheet, page or script resolves to nothing and the box silently turns square. Tests: Task 5 `reads --radius-card and --radius-window nowhere, and both tokens are gone`, and the gate in `test/look-shape.test.ts`, whose test `a radius or size name the token file does not hold is caught, the two leaving corners among them` Task 5 extends.
2. **A surface on the wrong corner**: a row drawn at 26, a card left at 12, an inset at 26. Tests: each task's table (`%s takes the panel corner`, `%s takes the tile corner`, `%s takes its menu, tip or pill corner`, `%s stays on the row corner`, `%s takes the hint corner`), which read every rule of the selector, not only the winning one.
3. **An earlier rule left on the old name while the winning one moved** (`.nrow` at 730 and 1579, `.calm-panel` at 910 and 1735, `.card-context` at 897 under 1714's 0, `.board` at 617 under 1739): Task 5's delete would then fail late. Tests: `cornersOf` returns the corner of every rule with that exact selector, so the tables list both values.
4. **The answer tile split loses its material**: taking `.opt-pill` out of the button group at 1725 drops its `border-color`, `background` and `color` overrides, so tiles go transparent. Test: Task 2 `keeps the answer tile's material when it leaves the button group`.
5. **A flattened layout gains a corner**: the open card inline under 1280 px, Home's dashboard cards, Plans' plan rows, Home's calm panel and the guide sheet are square on purpose. Test: Task 1 `keeps the flattened layouts and the guide sheet square`.

---

## File Structure

- `public/style.css`: 41 `var(--radius-card)` declarations repointed (Tasks 1 to 4), 20 `var(--radius-control)` declarations repointed and one new `.opt-pill` rule (Tasks 2 to 4), the two token lines 49 and 50 deleted (Task 5).
- `test/look-corners.test.ts`: new (Task 1), extended by Tasks 2 to 5.
- `design/look-tokens.json:185-187`, `test/look-tokens.test.ts:147-148` and `:348`, `test/dashboard-tokens.test.ts:61-62`, `test/look-shape.test.ts` (Task 5).
- `test/look-proof-live.test.ts`, `scripts/look-proof/README.md`, `design/one-at-a-time/tests-by-surface.md`: Task 6, only as the run shows.

Corners checked and right already, which no task touches (counts on `look/1-type`, by `node` over every `border-radius` and corner longhand of `public/style.css`: 263 declarations): `--radius-panel` 3 (`.launch-dialog`, `.lb-panel, .relay-panel, .mission-panel, .mission-detail-panel`, `.keyboard-panel`), `--radius-menu` 1 (`.closed-projects-popover`), `--radius-small` 2 (`.brand-mark`, `.hub-strip-switch`), `--radius-hint` 1 (`.hub-strip-switch button`), `--radius-pill` 56 (pills, counts, chips, the narrow Sessions indicator, `.answer-btn`), `50%` 22 (dots, discs, round guide buttons), `0` 17 (the guide sheet twice, flattened layouts, joins, square marks), and 100 of the 120 `--radius-control` declarations (controls, rows, rail buttons, tabs, the toggle track, the focus rule, and the rules later steps own, listed in "What this pull request needs from the others"). Outside the stylesheet: `electron/remote-offline.css:53` (`border-radius: 999px`, the offline page's Retry pill, set by step 6 and pinned by `test/remote-offline.test.ts:129`; that page cannot load the stylesheet, so a raw value is right there); the `rx` of two drawn icons (`public/index.html:29`, `public/source.js:395`), which are icon shapes, not surfaces. No inline style in `public/*.js` or `public/index.html` sets a corner.

Pins checked (`grep -rn -i radius test/`, each read). Unchanged and passing after this pull request: `test/look-depth.test.ts:163-192` (dialogs and the Keys sheet at panel, the guide sheet 0, the popover at menu), `test/look-green.test.ts:83` (`.reply-block, .outcome-block` on control: ruling 7), `:105`, `:115`, `test/look-ink.test.ts:49` (a dot at 50%) and `:165` (the toggle's track on control), `test/press-style.test.ts:72-84` (the press sweep 8 px in, under `overflow: clip`; no corner pinned, but an 18 px tile cuts its ends: pictures item 7), `test/look-proof-live.test.ts:781` (a fixture's own 50%), `test/editorial-shell.test.ts:154`, `test/dom/css-cascade.test.ts:58-65`, `test/icon-assets.test.ts:25`, `test/dom/all-strip.test.ts:369-404`, `test/dom/all-chips.test.ts:149`, `test/dom/hub-mode.test.ts:299`, `test/remote-offline.test.ts:129`, `test/look-landing.test.ts:88-90` (the frozen landing page keeps its own old names, K24). Changed: `test/look-tokens.test.ts`, `test/dashboard-tokens.test.ts`, `test/look-shape.test.ts` (Task 5). The decisions name `test/editorial-shell.test.ts` and `test/dom/css-cascade.test.ts` for this step; neither pins a moved corner, so both run unchanged.

---

### Task 1: cards, panels and lists at 26

Carries out step 18, T18.1 (the card uses that are cards, panels or lists); rulings K20, K21; rulings 2, 3, 4, 5 and 9 below.

**Files:**
- Modify `public/style.css`, the `border-radius` declaration only, `var(--radius-card)` to `var(--radius-panel)`, on these 18 lines: `:407` `.relay-lane`; `:440` `.mission-graph`; `:591` `#setup`; `:617` `.board`; `:685` `.item`; `:910` `.calm-panel`; `:1637` `.nrow-card` (the rule starting at 1625); `:1735` `.calm-panel`; `:1739` `.item, .board, #setup` (the rule starting at 1737); `:2041` `.dashboard-card` (rule at 2037); `:2155` `.dash-focus` (rule at 2147); `:2426` `.ma-card` (rule at 2416); `:2486` `.ms-rows`; `:2507` `.ms-review`; `:2589` `.chats-usage-block`; `:2619` `.sc`; `:3925` `#boards .board[data-form="full"]`; `:3989` `.stalled-fold`
- Create: `test/look-corners.test.ts`

**Interfaces:**
- Consumes: from `test/look-css.ts`, `readRepo(path)`, `stripComments(css)`, `allRules(source): { selector: string; body: string }[]` (selectors whitespace-collapsed), `blockBody(source, head)`, `topLevel(source)`, `rule(sheet, selector)`; `describe`, `expect`, `it` from `vitest`.
- Produces, in `test/look-corners.test.ts` (none exported): `const css = stripComments(readRepo('public/style.css'))`; `const flat = topLevel(css)`; `const narrow = blockBody(css, '@media (max-width: 1279px)')`; the strings `PANEL = 'var(--radius-panel)'`, `TILE = 'var(--radius-tile)'`, `MENU = 'var(--radius-menu)'`, `CONTROL = 'var(--radius-control)'`, `SMALL = 'var(--radius-small)'`, `HINT = 'var(--radius-hint)'`, `PILL = 'var(--radius-pill)'`; and `function cornersOf(selector: string, sheet = css): string[]`: for every rule of `allRules(sheet)` whose selector equals `selector`, in source order, the trimmed value of each `border-radius` or corner longhand (`/(?<![\w-])border(?:-[a-z]+)*-radius\s*:\s*([^;]+)/g`) in its body. Tasks 2 to 5 add their describes to this file.

What a person sees: Settings, a full plan card on Plans, the Stalled fold, the session panel, the open card on Home at 1440 px, Agent cards and their set-up lists, session cards and the usage block on the chats page round from 12 to 26. Home's dashboard cards, Plans' plan rows and Home's calm panel stay square (later rules give them 0; ruling 4). Handoffs' lanes and Plan flow's graph are transparent, so their corner shows only in what they cut.

What draws each corner (depth: cards have no edge): every surface here but the two transparent ones is `--app-surface` with `--app-card-ring` (or its own copy of it), so in dark the fill step draws the corner (#1A1A1A on #0A0A0A), in light white on #EFEFEF plus the 4.5% inset ring, which follows `border-radius`. `.calm-panel` keeps its `--app-border` edge off Home. `.relay-lane` and `.mission-graph` draw nothing (transparent fill and edge).

What a 26 px corner breaks here, rule by rule (the clearance is the distance from the nearest content corner to the curve, `26 - sqrt((26 - x)^2 + (26 - y)^2)` for content starting `x` and `y` px in):

| Box | Cuts its children | Padding against the corner | Nearest content | Clearance at 26 |
|---|---|---|---|---|
| `.nrow-card` | yes (`overflow-y: auto`, `scrollbar-gutter: stable`, rule at 1665) | 0 24 24; the sticky head's `padding-top` 24 (1666) | head text at 24, 24 | 23 px |
| `.dash-focus` | yes (`overflow: hidden`) | 0; first child `.sp-head` 12 16 8 (2172); last child the inset band `.dash-focus > .dash-focus-message, .sp-resume` 8 16 12 (2220) | text and `.msg-composer` at 16, 12 | 8.8 px; the band's fill takes the card's curve, as it took the 12 one |
| `.ma-card` | yes | 16 | 16, 16 | 11.9 px |
| `.ms-rows` | yes | 0; each `.ms-row` 12 16 (2487), dividers only on the second row on | 16, 12 | 8.8 px |
| `.sc` | yes | 12 | 12, 12 | 6.2 px |
| `.relay-lane` | yes | 0; header 12 (408); cards in `.relay-body` at 8 (413) | header text at 12, 12 | 6.2 px; cards at 18 are concentric (Task 2) |
| `.mission-graph` | yes | 8 | `.mission-root-card` at 8, 8 (18, concentric); the scrolling `.mission-paths` box's square corner at 8, 8 | 0.5 px inside, so nothing is cut |
| `#setup`, `.item`, `.ms-review`, `.calm-panel` | no | 16; 12 16 (the winning rule at 1743); 12 16; 24 16 | 12, 12 at worst | 6.2 px or more; no script builds `.item`, and `.calm-panel` is built only into `#needsYouList`, where 3900 squares it, so both are overridden rules kept for ruling 4 |
| `.chats-usage-block` | no | 8 12 | the heading at 12, 8 | 3.2 px (line box), more to the glyphs: by eye |
| `.stalled-fold`, `#boards .board[data-form="full"]` | no | 0 24 (summary at the top edge, no fill, no hover fill) | an unfilled box at 24, 0 | 0.08 px outside the curve; nothing paints there |

Heights (a box under 52 px is rounded to a stadium): the closed Stalled fold is exactly 52 px (`.stalled-fold > summary { min-height: 52px }`, 3990), so it reads as a pill until opened; a set-up list with one row is about 54 px (row padding 24 plus a 30 px line of buttons); the usage block is 59 px at least; every other box here is taller than 60. None gets more room (ruling 3); the two near 52 go to the pictures.

Narrow layouts and other views: under 1280 px the open card is inline, full width and square (`#needsYouList .nrow-card`, 3533, and 3641 in the 440 px queue), so at 1000x700 a person sees no open-card corner; at any width, while the guide sheet is open, the top-level rule starting at 3121 (`:where(body:has(#guideSheet:not([hidden]))) #needsYouList .nrow-card`, `border-radius: 0` at 3132) squares it too; the session panel, Settings and plan cards keep 26 at every width; the 900 px blocks set no corner; the guest's and the other Mac's views use the same rules.

Focus rings follow the corner: `.ma-card`'s 2 px ring at offset 2 lies outside the box, so nothing cuts it; `.sc.sel`'s ring sits 1 px inside (2620). Scroll bars: the open card's stable gutter and `.relay-body`'s bar meet the 26 curve at their ends; overlay thumbs are cut only at their ends. By eye (ruling 9).

- [ ] **Step 1: Write the failing tests.** Create `test/look-corners.test.ts` with a one-line header comment ("The corner scale as the stylesheet applies it: which corner each kind of surface takes."), the Interfaces' constants and `cornersOf`, and:

```ts
describe('cards, panels and lists at 26 (K20, K21)', () => {
  it('cornersOf reads every corner of every rule with that selector', () => {
    expect(cornersOf('.link-file > .src-chip')).toEqual(['0', '0'])
    expect(cornersOf('.guide-sheet')).toEqual(['0', '0'])
    expect(cornersOf('.no-such-rule')).toEqual([])
  })
  it.each([
    ['.relay-lane', [PANEL]], ['.mission-graph', [PANEL]], ['#setup', [PANEL]], ['.board', [PANEL]], ['.item', [PANEL]],
    ['.calm-panel', [PANEL, PANEL]], ['.nrow-card', [PANEL]], ['.item, .board, #setup', [PANEL]], ['.dashboard-card', [PANEL]],
    ['.dash-focus', [PANEL]], ['.ma-card', [PANEL]], ['.ms-rows', [PANEL]], ['.ms-review', [PANEL]], ['.chats-usage-block', [PANEL]],
    ['.sc', [PANEL]], ['#boards .board[data-form="full"]', [PANEL]], ['.stalled-fold', [PANEL]],
  ] as const)('%s takes the panel corner', (selector, want) => {
    expect(cornersOf(selector)).toEqual(want)
  })
  it('keeps the flattened layouts and the guide sheet square', () => {
    for (const selector of ['.dashboard .dashboard-card', '#boards .board', '#needsYouList > .calm-panel']) expect(rule(flat, selector), selector).toMatch(/border-radius: 0;/)
    expect(rule(narrow, '#needsYouList .nrow-card')).toMatch(/border-radius: 0;/)
    expect(rule(blockBody(narrow, '@container needs-queue (max-width: 440px)'), '#needsYouList .nrow-card')).toMatch(/border-radius: 0;/)
    expect(rule(flat, ':where(body:has(#guideSheet:not([hidden]))) #needsYouList .nrow-card')).toMatch(/border-radius: 0;/)
    expect(rule(flat, '.guide-sheet')).toMatch(/border-radius: 0;/)
  })
})
```

- [ ] **Step 2: Run** `npx vitest run test/look-corners.test.ts > "$TMPDIR/corners-t1.txt" 2>&1`. Expected: FAIL on the 17 `takes the panel corner` cases only (each receives `var(--radius-card)`); the `cornersOf` and `square` tests pass.
- [ ] **Step 3: Implement** the 18 values listed under Files. Touch no other declaration on those lines.
- [ ] **Step 4: Run** Step 2's command, then `npx vitest run test/look-shape.test.ts test/look-depth.test.ts test/look-green.test.ts test/look-ink.test.ts test/editorial-shell.test.ts test/dashboard-tokens.test.ts test/dom/css-cascade.test.ts --maxWorkers=2 > "$TMPDIR/corners-t1-more.txt" 2>&1`, then `npm run typecheck > "$TMPDIR/corners-t1-tsc.txt" 2>&1`. Expected: PASS, and exit 0. `grep -c 'var(--radius-card)' public/style.css` prints 23; `grep -c 'var(--radius-panel)' public/style.css` prints 21.
- [ ] **Step 5: Commit** `look: cards, panels and lists at the 26 px corner`.

---

### Task 2: insets and answer tiles at 18

Carries out step 18, T18.1 (the card uses that are insets, and the insets and answer tiles on the control corner); rulings K20, K21, S26 (corner only); rulings 3, 6, 7, 8, 9 and 17 below.

**Files:**
- Modify `public/style.css`, `border-radius` only, to `var(--radius-tile)`:
  - from `var(--radius-card)` (13 lines): `:311` `.msg-composer`; `:414` `.relay-card`; `:443` `.mission-root-card`; `:451` `.mission-node`; `:897` `.card-context` (dead: 1714's `border-radius: 0` wins; ruling 8); `:1787` `.remote-flag`; `:2191` `.sp-appr`; `:2205` `.sp-transcript-box`; `:2245` `.sp-ask`; `:2518` `.ms-card`; `:3083` `.rs-confirm, .rs-made`; `:3754` `.connect-confirm`; `:4212` `.mac-approval`
  - from `var(--radius-control)` (13 lines): `:345` `.launch-modes` (the launch dialog's Mode fieldset, built at `public/launch-ui.js:360` and `:569`); `:384` `.lb-row-card .lb-context`; `:428` `.relay-empty`; `:463` `.mission-result`; `:510` `.opt-pill`; `:569` `.setup-body pre`; `:582` `.agents-result.success`; `:583` `.agents-result.failure`; `:588` `.runtimes-result.success`; `:589` `.runtimes-result.failure`; `:825` `.structured-code` (rule at 821); `:2457` `.ma-json-text`; `:3112` `.guide-log`
  - the group at 1725-1730, `.opt-pill, .reply-row button, .compare-toggle, .actions button, .undo-btn, .copy-btn { ... }`: its selector loses `.opt-pill, ` (the rest keep `--radius-control`, step 20's to change), and a new one-line rule goes directly before it: `.opt-pill { border-color: var(--app-outline); border-radius: var(--radius-tile); background: var(--app-surface); color: var(--app-text); }`
- Test: `test/look-corners.test.ts`

**Interfaces:**
- Consumes: Task 1's `cornersOf`, `flat`, `TILE`, `CONTROL`, `PILL`, `rule`.
- Produces: every inset and answer tile at `--radius-tile`; the rule `.opt-pill { ... }` above with exactly that body, and the group `.reply-row button, .compare-toggle, .actions button, .undo-btn, .copy-btn` with its four declarations unchanged. Step 21 restyles `.opt-pill` without touching its corner; step 20 makes the group's buttons pills.

What a person sees: code blocks, the session panel's approvals, asks and transcript, Settings' confirm boxes and the sharing notice, Plan flow's root card, nodes and results, Handoffs' cards and empty lanes, the Review queue's context block, set-up output, the agent JSON, the guide's log, the composer, the launch dialog's Mode box and the answer tiles round from 12 to 18. One-line blocks stay at 12 (ruling 7).

What draws each corner: most boxes here are the inset fill on a card (`--app-inset`, #2A2A2A on #1A1A1A in dark, #F2F2F2 on #FFFFFF in light, a faint step: by eye). The rest: the two `.failure` results a red-mixed edge on a 7% red fill; `.remote-flag` a red edge; `.launch-modes` (`--app-border` on the dialog's fill, padding 8), `.guide-log`, `.lb-context` and `.msg-composer` an edge; `.relay-empty` and `.mission-result` a dashed edge; `.setup-body pre` ink at 6%; `.opt-pill` the `--app-outline` edge on the surface fill until step 21 gives tiles their fills.

What an 18 px corner breaks, rule by rule (clearance `18 - sqrt((18 - x)^2 + (18 - y)^2)`):

| Box | Cuts | Padding | Nearest content | Clearance at 18 |
|---|---|---|---|---|
| `.structured-code` | yes (`overflow: hidden`) | 0; toolbar `padding: 4px 4px 4px 8px` (829), `min-height: 30px` | the language label's line at 8, about 5; the Copy button's box at 4, 4 from the top-right, its own corner 12 | label 1.6 px (line box); button 3.2 px on the diagonal; its focus ring (2 px at offset 2) passes the curve by 0.8 px and is cut there (ruling 9) |
| `.sp-transcript-box`, `.ma-json-text` | yes (`overflow: auto`) | 8 | 8, 8 | 3.9 px |
| `.guide-log` | yes (auto) | 8 inside a 1 px edge | 9, 9 | 5.3 px |
| `.setup-body pre` and the four results it styles | yes (auto) | 8 12 | 12, 8 | 6.3 px |
| `.msg-composer`, `.sp-appr`, `.sp-ask`, `.mission-node` | no | 8 12 | 12, 8 | 6.3 px |
| `.relay-card`, `.remote-flag`, `.ms-card`, `.rs-confirm`, `.connect-confirm` | no | 12 | 12, 12 | 9.5 px |
| `.mac-approval`, `.mission-root-card` | no | 12 16; 16 | 16, 12 | 11.7 px or more |
| `.lb-context`, `.mission-result`, `.launch-modes` | no | 8 inside a 1 px edge | 9, 9 | 5.3 px; the Mode fieldset's `legend` breaks its top edge from about 9 px in, where the 18 curve is still 2.4 px below the top line (0.4 px at 12), so the curve visibly stops short of the legend gap (pictures item 7) |
| `.opt-pill` | no | 8 12 inside a 1 px edge | 13, 9 | 7.7 px |

Heights (an 18 px corner needs 36 px): `.opt-pill` is at least 44 px (`min-height`, 518); `.launch-modes` holds a legend and three or more mode rows; `.mission-node` has `min-height: 86px`, `.mission-result` 62, `.relay-empty` 90; `.sp-transcript-box` holding only its status line, and `.setup-body pre` holding one line, are 35.5 px, so the corner clamps to 17.75 (by eye); every other box holds two lines or more.

Nested corners (the gap between an inner box and the curve of the box around it is the same on the diagonal as on the sides only when the inner corner equals the outer corner minus the padding; `gap = 1.414 p - 0.414 (R - r)`): `.relay-lane` 26 at 8 around `.relay-card` 18, equal (8.0); `.mission-graph` 26 at 8 around `.mission-root-card` 18, equal (8.0); `.relay-card` 18 at 12 around `.relay-result` and `.relay-open` 12, looser (14.5 against 12); `.mission-node` 18 at 8 around `.mission-node-open` 12, looser (8.8 against 8); `.structured-code` 18 at 4 around `.structured-code-copy` 12, tighter (3.2 against 4); `.dash-focus` 26 at 12 around `.msg-composer` 18, looser (13.7 against 12); `.ms-review` 26 at 12 around `.ms-card` 18, looser (13.7 against 12); `#setup` 26 at 16 around the 18 insets, looser (19.3 against 16). Two pairs are as round inside as outside, or rounder: `.sp-ask` (18, padding 8 12, 2245) holds the answer tiles (`answerEl(..., { surface: 'compact' })` at `public/app.js:3526` builds `.opt-pill`), now 18 at 12 px from the sides; `.msg-composer` (18, padding 8 12, 311) holds `.msg-input` (314), 12 today and a 20 px field after step 19. Neither inner box meets a corner of its outer box (the tiles sit between the ask's title and its action row, the field between the composer's label and its delivery line), so nothing pokes out, but a person sees an inner corner as large as the outer one (ruling 17). No gap is below 0, so no inner box pokes past the curve. A looser gap is the design's own pairing (card 26 around inset 18 at card padding); none gets new padding (ruling 3); they go to the pictures.

- [ ] **Step 1: Write the failing tests.** In `test/look-corners.test.ts`:

```ts
describe('insets and answer tiles at 18 (K20, K21, S26)', () => {
  it.each([
    ['.msg-composer', [TILE]], ['.relay-card', [TILE]], ['.mission-root-card', [TILE]], ['.mission-node', [TILE]], ['.card-context', [TILE, '0']],
    ['.remote-flag', [TILE]], ['.sp-appr', [TILE]], ['.sp-transcript-box', [TILE]], ['.sp-ask', [TILE]], ['.ms-card', [TILE]],
    ['.rs-confirm, .rs-made', [TILE]], ['.connect-confirm', [TILE]], ['.mac-approval', [TILE]], ['.lb-row-card .lb-context', [TILE]],
    ['.relay-empty', [TILE]], ['.mission-result', [TILE]], ['.setup-body pre', [TILE]], ['.agents-result.success', [TILE]],
    ['.agents-result.failure', [TILE]], ['.runtimes-result.success', [TILE]], ['.runtimes-result.failure', [TILE]],
    ['.structured-code', [TILE]], ['.ma-json-text', [TILE]], ['.guide-log', [TILE]], ['.opt-pill', [TILE, TILE]], ['.launch-modes', [TILE]],
  ] as const)('%s takes the tile corner', (selector, want) => {
    expect(cornersOf(selector)).toEqual(want)
  })
  it("keeps the answer tile's material when it leaves the button group", () => {
    expect(rule(flat, '.opt-pill')).toBe('border-color: var(--app-outline); border-radius: var(--radius-tile); background: var(--app-surface); color: var(--app-text);')
    expect(rule(flat, '.reply-row button, .compare-toggle, .actions button, .undo-btn, .copy-btn')).toBe('border-color: var(--app-outline);\n  border-radius: var(--radius-control);\n  background: var(--app-surface);\n  color: var(--app-text);')
  })
  it.each([
    ['.reply-block, .outcome-block', [CONTROL]], ['.relay-result', [CONTROL]], ['.mission-outside', [CONTROL]],
    ['.lifecycle-step', [PILL, CONTROL]], ['.mar-command', [CONTROL]],
  ] as const)('%s, a one-line block, stays on the row corner', (selector, want) => {
    expect(cornersOf(selector)).toEqual(want)
  })
})
```

The group keeps its four declarations one per line, as today; only its selector line changes.

- [ ] **Step 2: Run** `npx vitest run test/look-corners.test.ts > "$TMPDIR/corners-t2.txt" 2>&1`. Expected: FAIL on the 26 `takes the tile corner` cases and the material test only; the one-line cases pass.
- [ ] **Step 3: Implement** the values and the split under Files.
- [ ] **Step 4: Run** Step 2's command, then `npx vitest run test/look-shape.test.ts test/look-depth.test.ts test/look-green.test.ts test/look-ink.test.ts test/editorial-shell.test.ts test/press-style.test.ts test/dom/ux-ask.test.ts test/dom/settings-remote.test.ts test/guide-sheet-css.test.ts --maxWorkers=2 > "$TMPDIR/corners-t2-more.txt" 2>&1`, then `npx vitest run test/look-green.test.ts -t "allow tables" > "$TMPDIR/corners-t2-allow.txt" 2>&1`. Expected: PASS, and the allow tables pass without the write mode (the split rule reads no pink, green or red token; if it fails, run `LOOK_ALLOW_WRITE=1 npx vitest run test/look-green.test.ts -t "allow tables"` and commit the tables with this task). `test/look-shape.test.ts` "a secondary button draws its edge with the outline token" still finds `.opt-pill` at 510 first, and `test/editorial-shell.test.ts:107` still matches 510. `grep -c 'var(--radius-card)' public/style.css` prints 10; `grep -c 'var(--radius-tile)' public/style.css` prints 27; `grep -c 'var(--radius-control)' public/style.css` prints 107.
- [ ] **Step 5: Commit** `look: insets and answer tiles at the 18 px corner`.

---

### Task 3: menus, tips and the two search fields

Carries out step 18, T18.1 (the floating and field surfaces on the card corner, and the tips on the control corner); rulings K20, K21, K22 (checked), S23 (corner only); rulings 9, 10, 11 and 12 below.

**Files:**
- Modify `public/style.css`, `border-radius` only:
  - to `var(--radius-menu)`: `:1411` `.search-results` (rule at 1397); `:3474` `#projectDisclosure #rail` (rule at 3457, in `@media (max-width: 1279px)`)
  - to `var(--radius-pill)`: `:1389` `.floating-search` (rule at 1379, the top search); `:4053` `.find-field`
  - to `var(--radius-small)`: `:760` `.nrow-asked::after` (rule at 751, the exact time shown over a row's age); `:2123` `.dash-ribbon-tip`; `:2880` `.keyboard-status, .selection-copy-status, .link-open-status` (rule at 2870)
- Test: `test/look-corners.test.ts`

After Task 2, every line past 1725 is one higher than the numbers here; find each edit by its selector.

**Interfaces:**
- Consumes: Task 1's `cornersOf`, `narrow`, constants.
- Produces: the two menus at `--radius-menu`, the top search and Find's field at `--radius-pill`, the three tips at `--radius-small`. Step 19 gives fields their fill, edge and height and does not touch these two corners.

What a person sees: the search results and the narrow project menu round from 12 to 16, like the archived-projects popover; the top search and Find's 64 px field become pills; the time tooltip, the ribbon's tip and the copy and link status lines round from 12 to 10. Dialogs and sheets do not change: the launch dialog, the Review queue, Handoffs, Plan flow, the step detail and the Keys sheet are already at 26 and the guide sheet square (depth, K22; `test/look-depth.test.ts:163-192`).

What draws each corner: menus and shadowed tips are `--app-surface` with `--app-float-sm` and the inset `--app-rim`, so the corner shows in both themes; `.nrow-asked::after` has a 1 px ink-at-20% edge; the two fields keep their `--app-border` edge, and the 2 px `:focus-within` ring follows the pill.

What the new corners break:
- Nested corners: `.search-results` (16, padding 4) around `.search-result` (12): equal, the rows' hover and selected fills sit exactly inside the curve; `#projectDisclosure #rail` (16, padding 4) around `#projectDisclosure #rail .rail-tab` (12): equal; the popover (16, padding 8) around `.closed-project-peek` and `.closed-project-reopen` (12): looser (9.7 against 8), today and after.
- Scroll bars: both menus scroll (`overflow-y: auto`); the bar's ends meet the 16 curve (by eye).
- Focus rings: a focused result row's ring (2 px at offset 2) reaches exactly the menu's padding edge and follows the 16 curve with it; nothing is cut.
- The top search pill: at its `min-height: 38px` the ends are half-circles of 19; the hint key inside (`.floating-search-key`, right padding 8, centred) keeps about 3 px from the curve; the inner field stays square (`.floating-search .search-box { border-radius: 0 }`, 1516). Find's field: 64 px high, so 32 px ends, padding 0 24; at 24 px in, the curve is 1 px from the top and the bottom, and the field's content is centred.
- Heights: the empty results message is 59.5 px; tips are 25.5 px (the ribbon tip), 29.5 px and 35.5 px, all over 20.
- Narrow layouts and other views: the narrow project menu exists only under 1280 px; the popover only there; the 900 px blocks set no corner; the guest's view and the other Mac's view use the same rules.
- Native dialogs and menus are drawn by the system and do not change (hand list item 5). The Mac strip (10 and 7) and the offline page's pill are step 6's and stay.

- [ ] **Step 1: Write the failing tests.** In `test/look-corners.test.ts`:

```ts
describe('menus, tips and the two search fields (K20, K21, S23)', () => {
  it.each([
    ['.search-results', [MENU]], ['#projectDisclosure #rail', [MENU]], ['.closed-projects-popover', [MENU]],
    ['.floating-search', [PILL]], ['.find-field', [PILL]], ['.floating-search .search-box', ['0']],
    ['.nrow-asked::after', [SMALL]], ['.dash-ribbon-tip', [SMALL]], ['.keyboard-status, .selection-copy-status, .link-open-status', [SMALL]],
  ] as const)('%s takes its menu, tip or pill corner', (selector, want) => {
    expect(cornersOf(selector)).toEqual(want)
  })
  it('keeps the menus in the narrow block', () => {
    expect(rule(narrow, '#projectDisclosure #rail')).toMatch(/border-radius: var\(--radius-menu\);/)
    expect(rule(narrow, '.closed-projects-popover')).toMatch(/border-radius: var\(--radius-menu\);/)
  })
  it.each(['.launch-dialog', '.lb-panel, .relay-panel, .mission-panel, .mission-detail-panel', '.keyboard-panel'])('%s stays a 26 px dialog', (selector) => {
    expect(cornersOf(selector)).toEqual([PANEL])
  })
})
```

- [ ] **Step 2: Run** `npx vitest run test/look-corners.test.ts > "$TMPDIR/corners-t3.txt" 2>&1`. Expected: FAIL on the seven moved selectors and on the narrow menu assertion only.
- [ ] **Step 3: Implement** the seven values under Files.
- [ ] **Step 4: Run** Step 2's command, then `npx vitest run test/look-shape.test.ts test/look-depth.test.ts test/look-ink.test.ts test/find-style.test.ts test/editorial-shell.test.ts test/dashboard-hours-tokens-style.test.ts test/shell.test.ts --maxWorkers=2 > "$TMPDIR/corners-t3-more.txt" 2>&1`. Expected: PASS. `grep -c 'var(--radius-card)' public/style.css` prints 6; `grep -c 'var(--radius-menu)' public/style.css` prints 3; `grep -c 'var(--radius-small)' public/style.css` prints 5.
- [ ] **Step 5: Commit** `look: menus at 16, tips at 10, and the top search and Find field as pills`.

---

### Task 4: rows and controls at 12, hint keys at 7

Carries out step 18, T18.1 (the card uses that are rows or controls, and the hint keys); rulings K20, K21, S27 (corner only); rulings 7, 13 and 14 below.

**Files:**
- Modify `public/style.css`, `border-radius` only:
  - `var(--radius-card)` to `var(--radius-control)` (6 lines): `:726` `.closed-banner`; `:730` `.nrow`; `:1319` `.sessions-indicator`; `:1579` `.nrow` (rule at 1574); `:4065` `.find-row`; `:4066` `.find-row-main`
  - `var(--radius-control)` to `var(--radius-hint)` (4 lines): `:388` `.lb-shortcuts kbd`; `:1521` `.floating-search-key` (rule at 1517); `:2833` `[data-shortcut]::after, .keyboard-panel kbd` (rule at 2823); `:2932` `.key-hint` (rule at 2925)
- Test: `test/look-corners.test.ts`

After Task 2, every line past 1725 is one higher than the numbers here (2833, 2932, 4065, 4066); find each edit by its selector.

**Interfaces:**
- Consumes: Task 1's `cornersOf` and constants.
- Produces: no rule reads `--radius-card` (the two token lines aside); hint keys at `--radius-hint`. Step 21 gives key caps their material and the answer key cap its own 34 px, radius 11 rule, and does not touch these four corners.

What a person sees: queue rows, the archived banner, the Sessions indicator and Find's rows keep their 12 px corner (it was 12 under the old name); key caps round from 12 to 7: the Keys sheet's keys, the hint keys shown with Show keys (`.key-hint`), the shortcut caps on answer tiles and buttons (`[data-shortcut]::after`, which step 21 later sizes to 34 px at 11 for answers), the ⌘K cap in the top search and the Review queue's shortcut keys.

What draws each corner: rows show their corner only in the hover fill and the selected fill; `.closed-banner` is the surface with the card ring; `.sessions-indicator` a surface with a hairline; Find's rows the surface or selected fill. Hint keys keep their `--app-border-strong` edge (2 px at the bottom) and inset fill, `.key-hint` its ink fill.

What the new corners break: nothing measurable. A 7 px corner on a 20 to 27 px key needs 14 px; the inline `.lb-shortcuts kbd` is about 19 px. Rows stay at 12, so their fills and focus rings do not move. `.closed-banner` (27.5 px, one line) stays a row (ruling 7). An open Find row keeps 12 (ruling 13).

- [ ] **Step 1: Write the failing tests.** In `test/look-corners.test.ts`:

```ts
describe('rows and controls at 12, hint keys at 7 (K20, K21, S27)', () => {
  it.each([
    ['.closed-banner', [CONTROL]], ['.nrow', [CONTROL, CONTROL]], ['.sessions-indicator', [CONTROL, PILL]],
    ['.find-row', [CONTROL]], ['.find-row-main', [CONTROL]],
  ] as const)('%s stays on the row corner', (selector, want) => {
    expect(cornersOf(selector)).toEqual(want)
  })
  it.each(['.lb-shortcuts kbd', '.floating-search-key', '[data-shortcut]::after, .keyboard-panel kbd', '.key-hint', '.hub-strip-switch button'])('%s takes the hint corner', (selector) => {
    expect(cornersOf(selector)).toEqual([HINT])
  })
})
```

- [ ] **Step 2: Run** `npx vitest run test/look-corners.test.ts > "$TMPDIR/corners-t4.txt" 2>&1`. Expected: FAIL on the five row selectors (each receives `var(--radius-card)`) and the four hint keys; `.hub-strip-switch button` passes.
- [ ] **Step 3: Implement** the ten values under Files.
- [ ] **Step 4: Run** Step 2's command, then `npx vitest run test/look-shape.test.ts test/look-depth.test.ts test/look-ink.test.ts test/key-hints.test.ts test/dom/ux-ask.test.ts test/editorial-shell.test.ts test/chats-style.test.ts test/find-style.test.ts test/dom/css-cascade.test.ts --maxWorkers=2 > "$TMPDIR/corners-t4-more.txt" 2>&1`. Expected: PASS. `grep -c 'var(--radius-card)' public/style.css` prints 0 (the token line 49 has no `var(`); `grep -c 'var(--radius-control)' public/style.css` prints 106; `grep -c 'var(--radius-hint)' public/style.css` prints 5.
- [ ] **Step 5: Commit** `look: rows stay at 12 on the control corner, and hint keys at 7`.

---

### Task 5: `--radius-card` and `--radius-window` go

Carries out step 18, T18.1 (delete both) and K3; ruling O7; ruling 16 below.

**Files:**
- Modify `public/style.css:49-50` (`--radius-card: 12px;` and `--radius-window: 16px;`, deleted)
- Modify `design/look-tokens.json:184-187`: delete `"card": 12,`, `"window": 16,` and `"leaving": {"card": "look/1-corners", "window": "look/1-corners"}`, and drop the comma after `"pill": 999` so the file stays valid JSON. The landing set's `"corners": {"control": 8, "card": 12, "window": 16, "pill": 999}` (166) stays (K24).
- Modify `test/look-tokens.test.ts:147-148` (the two `'corners.*': 'look/1-corners'` entries, deleted) and `:348` (the corner list becomes `[26, 18, 16, 14, 12, 11, 10, 7, 6, 3, 20, 22, 999]`)
- Modify `test/dashboard-tokens.test.ts:61-62` (the `'--radius-card'` and `'--radius-window'` entries, deleted; `DESIGN.md` still names them until `look/1-docs`, and the test only requires listed names there)
- Modify `test/look-shape.test.ts:55-60` (`a radius or size name the token file does not hold is caught`)
- Test: `test/look-corners.test.ts`

**Interfaces:**
- Consumes: Task 1's file; `readLookFile()` from `test/look-css.ts` (add it and `readdirSync` from `node:fs` to the imports).
- Produces: `function sheetsOf(): { path: string; text: string }[]` in `test/look-corners.test.ts`, the type plan's helper with the same body (each `.css`, `.html` and `.js` file of `public/` and `electron/`, as `{ path: '<dir>/<name>', text }`); `LEAVING` holds only `tokens.borderStrong` and `tokens.cellOutline`.

- [ ] **Step 1: Write the failing tests.** In `test/look-corners.test.ts`:

```ts
describe('the two leaving corners are gone (K3, K21)', () => {
  it('reads --radius-card and --radius-window nowhere, and both tokens are gone', () => {
    for (const { path, text } of sheetsOf()) expect(text, path).not.toMatch(/--radius-(?:card|window)\b/)
    expect(readLookFile().corners).not.toHaveProperty('card')
    expect(readLookFile().corners).not.toHaveProperty('window')
    expect(readLookFile().corners).not.toHaveProperty('leaving')
  })
})
```

In `test/look-shape.test.ts`, the test at 55 becomes `it('a radius or size name the token file does not hold is caught, the two leaving corners among them', ...)` and gains `expect(withoutRadius('var(--radius-card)')).toBe('var(--radius-card)')` and `expect(withoutRadius('var(--radius-window)')).toBe('var(--radius-window)')`. In `test/look-tokens.test.ts`, the two `LEAVING` lines and the list at 348 change as under Files; in `test/dashboard-tokens.test.ts`, the two entries go.

- [ ] **Step 2: Run** `npx vitest run test/look-corners.test.ts test/look-shape.test.ts test/look-tokens.test.ts test/dashboard-tokens.test.ts --maxWorkers=2 > "$TMPDIR/corners-t5.txt" 2>&1`. Expected: FAIL on the new test, the two `withoutRadius` assertions, `marks exactly the LEAVING names` and `uses the steps of the scales and nothing else` only.
- [ ] **Step 3: Implement** the deletions under Files. `docs/` and `DESIGN.md` are not touched (O7).
- [ ] **Step 4: Run** Step 2's command, then `npx vitest run test/look-depth.test.ts test/look-landing.test.ts test/look-stray.test.ts test/look-type.test.ts test/look-green.test.ts test/look-ink.test.ts test/editorial-shell.test.ts test/dom/css-cascade.test.ts test/icon-assets.test.ts test/dom/all-strip.test.ts test/remote-offline.test.ts test/theme.test.ts --maxWorkers=2 > "$TMPDIR/corners-t5-more.txt" 2>&1`, then `npm run typecheck > "$TMPDIR/corners-t5-tsc.txt" 2>&1`. Expected: PASS, and exit 0. `grep -rn 'radius-card\|radius-window' public electron design test/look-*.ts test/dashboard-tokens.test.ts` prints four lines only: the new test's title in `test/look-corners.test.ts`, the two new `withoutRadius` lines of `test/look-shape.test.ts` (57 and 58), and `test/look-depth.test.ts:192` ("uses no window corner any more", which still passes).
- [ ] **Step 5: Commit** `look: the card and window corner names go`.

---

### Task 6: step 18's proof run

Carries out step 18's proof; rulings P13, P17, P18, P20, C11; ruling 15 below.

**Files:** Modify `test/look-proof-live.test.ts` and `scripts/look-proof/README.md` only if the run shows a line gone; `design/one-at-a-time/tests-by-surface.md` from Step 7. A file changed by a fix goes in the commit of the task that owns its rule.

**Interfaces:**
- Consumes: `CASES`; `TODAY` keyed `<case>-<view>-<theme>-<WxH>` (views `this-mac`, `other-mac`, `guest`; themes `dark`, `light`; sizes `1440x900`, `1000x700`), built per case by `...listsOf('<case>', (view) => ...)` from named constants and `inStates(states, ...findings)`, guarded by `todayOf`; live tests `proves <case> in <view>`; README parts ending ``Lines in `TODAY`: <n>.``
- Produces: those lists and parts unchanged, or with lines out and none added.

Cases: all ten (`home-today`, `look-plans`, `look-find`, `look-agents`, `look-cards`, `look-sheets`, `look-dialogs`, `look-calm`, `look-empty`, `look-offline`), each once. The release 1 build decisions name `home-today`, `look-sheets` and `look-dialogs`; this step also changes Plan flow, the Stalled fold and plan cards (`look-plans`), Find's field and rows (`look-find`), session cards (`look-agents`) and Agent cards (`look-cards`), so every case runs (ruling 15).

Kinds of finding this step owns: none. The audit of `TODAY` on the tokens gave every kind an owner step, and none is step 18 (the close button's clip was the type size, not the corner, and left with the measure correction). So nothing is expected to leave.

Why nothing should be added: the tool does not measure a corner. A clip is judged by scroll size, which a corner never changes; overlap and stillness compare boxes, which do not move (no padding, size or margin changes, ruling 3); contrast samples text over what paints behind it, and every text here stays inside its curve (the clearances in Tasks 1 to 3). A press lands on a control's centre; a control near a card's corner still lies inside the curve.

Rules: one proof command at a time (a full run takes about 18 minutes). The tool takes the first free port from 4400 to 4499; never stop, free or connect to a port yourself, and leave 4420 and 4421 alone. Live runs take `--reporter=default`; a `-t` run of 0 tests is a failure. `rebuilt: true` is not a finding; `visually-hidden` text is not measured. A combination that fails **only** because one press did not land with a single trusted click on an ancestor of the control is run again once and named in the pull request text; the press rule, a case and `TODAY` never change to get past it. C11: a line whose ratio or size this step moves without fixing it changes in place (none is expected).

A received line that `TODAY` lacks is a finding this step caused (P13): never record it. Find the surface it names, the task that set its corner, and fix it there, in this pull request: (1) a press that stops landing on a control in a card's corner, or text sampled over the page beside a curve: the corner is wrong for that box; give it the corner of what it holds (as `.relay-lane` and `.mission-graph` take theirs), or, if the design names the corner, give the box the padding the clearance formula needs in a spacing step; (2) a clip or overlap: no corner causes one, so look for a selector a task's edit broke (a lost brace or a lost declaration in the `.opt-pill` split). Never change a case, add an exception or record the line. If one rule does not fix it, stop and report the line, the element and its numbers.

- [ ] **Step 1: Check the cases.** `grep -nE "'(home-today|look-plans|look-find|look-agents|look-cards|look-sheets|look-dialogs|look-calm|look-empty|look-offline)'" test/look-proof-live.test.ts` shows each in `CASES` and in one `listsOf` line; `grep -nE '^### (home-today|look-plans|look-find|look-agents|look-cards|look-sheets|look-dialogs|look-calm|look-empty|look-offline)$' scripts/look-proof/README.md` prints ten lines. If one is missing, stop and report it.
- [ ] **Step 2: Picture the cases.** `node scripts/look-proof/proof.mjs run --out "$TMPDIR/look-proof-out" --case scripts/look-proof/cases/<case>.json > "$TMPDIR/corners-p18-<case>.txt" 2>&1`, one case per run, in the background; when it exits, read its last lines only. Check, in both themes and both sizes, the list under "Corners for the pictures at the last gate" at the end of this plan, and that each corner reads at all: cards in dark by their fill step only, insets in light by a faint step.
- [ ] **Step 3: Live run, per case.** `AGENT_INBOX_LOOK_PROOF=1 npx vitest run test/look-proof-live.test.ts -t "<case>" --reporter=default > "$TMPDIR/corners-p18-live-<case>.txt" 2>&1`. Expected: PASS, one `proves <case> in <view>` per view the case file names (3, or 1 for `look-offline`; for it also run `-t "offline page"`). A received line `TODAY` lacks: fix it as the rule above says, then run this step again.
- [ ] **Step 4: Record only lines the run shows gone** (none expected), where their constant or `inStates(...)` call builds them; delete a constant no list uses any more; rewrite each changed README part with what left, why, and the new count. Touch no other part.
- [ ] **Step 5: Run** `npx vitest run test/look-proof-live.test.ts > "$TMPDIR/corners-p18-fast.txt" 2>&1`. Expected: PASS (`names every combination of every case, and nothing else` and `the README states how many lines each case has in TODAY`).
- [ ] **Step 6: Allow tables.** `npx vitest run test/look-green.test.ts -t "allow tables" > "$TMPDIR/corners-p18-allow.txt" 2>&1`. Expected: PASS without the write mode.
- [ ] **Step 7: Surfaces.** `node scripts/look-proof/proof.mjs surfaces --write`, `git diff --stat design/one-at-a-time/tests-by-surface.md` (the new `test/look-corners.test.ts` pins many selectors and may join their surfaces), then `npx vitest run test/look-proof-surfaces.test.ts > "$TMPDIR/corners-p18-surf.txt" 2>&1`. Expected: PASS.
- [ ] **Step 8: Commit** `look: step 18's proof run`, only if a file changed.

Before review, the pull request text holds: what a person sees (Tasks 1 to 4's paragraphs); the output of every test file Tasks 1 to 5 name; each case's live result; any line removed and why (none expected), and any changed in place under C11; any combination run again under the press rule; and, for the final gate's pictures, the list at the end of this plan. It names issue 818.

---

## What this pull request needs from the others

- From the pull requests before it, merged into `look/1`: the ten cases with `CASES`, `TODAY` and the README parts; the measure correction (C10, C14); the depth, ink, green and type proof runs, so `TODAY` is settled before Task 6; the green step's allow test with its write mode; the type step's `test/look-type.test.ts`.
- For step 19 (fields): 17 field rules stay on `--radius-control` for it to set 20 (or 22 for the reply field) with their 40 or 44 px height: `.msg-input` (314), `.launch-field input, .launch-field select, .launch-prompt` (343), `.reply-input` (532, 1733), `.search-box` (657), `#agentSelect` (670), `.queue-sort select` (924), `body.sidebar-collapsed #agentSelect` (1304), `#agentSelect, .search-box` (1369), `.link-rule select, .link-add-type input` (1768), `.settings-row select` (1848), `.remote-guest #remote-guest-account` (1881), `.remote-name-row input` (1891), `.sp-resume-input` (2222), `.sp-resume-budget-field input` (2228), `.ms-input, .ms-select` (2501), `.connect-field input` (3727). The top search and Find's field are already pills here: step 19 does not touch their corner. `.msg-composer` is now an 18 px inset around its field at 8 px (top) and 12 px (sides): a 20 px `.msg-input` would sit rounder than the box around it, so step 19 judges that pair, or moves the composer to the field's 20 there.
- For step 20 (buttons): every button rule stays on `--radius-control` (or `--radius-pill` where it is one today) for the quiet pills; the group `.reply-row button, .compare-toggle, .actions button, .undo-btn, .copy-btn` no longer holds `.opt-pill`.
- For step 21 (tiles): `.opt-pill`'s corner is 18 in both its rules (510 and the new rule before the group); the answer key cap's 34 px at radius 11 is a new rule of step 21's; the four hint key rules are already at 7; `.settings-segmented` (1850) and `.dashboard-range` (2054) keep 12 for step 21 to decide.
- For steps 24 and 26: the ribbon's bars (`.dash-ribbon-track`, `.dash-ribbon-bar`, pill) and the plan bars and segments (`.bar`, `.pl-bar`, `.sc-bar`, `.plan-bar:empty, .plan-bar.runs`, `.plan-seg`, the 560 px container's `.plan-bar` and `.plan-seg`) are untouched.
- For `look/1-docs`: `DESIGN.md:89` still names `--radius-card` and `--radius-window`, and the corner table needs the scale; this pull request is the last that removes a token name `test/dashboard-tokens.test.ts` lists (O7), so the docs pull request may merge after it.
- From the coordinator: rulings 2, 7, 10, 13 and 15, which go past or differ from the decisions, confirmed as written; and whether corners join the proof README's "What only a person can check" as a seventeenth item (it would change the `numbers sixteen things only a person can check, and says sixteen` test, which belongs to the proof tool, so this pull request leaves it).

## Rulings made in this plan (the coordinator or the owner can change any)

1. Ruling: six tasks, one per kind of corner, then the deletion and the proof run - C1; a reviewer can reject one kind and approve another - cost if wrong: one more review. (our call)
2. Ruling: each of the 41 card uses goes by what the surface is, to the names table's name for it, not only to panel, control or menu as K21 lists - the names table and design 5 give insets 18, tips 10 and the top search a pill - cost if wrong: an inset at 18 that the decisions pictured at 26 or 12, visible in the pictures. (the design says; differs from the decisions' K21 wording)
3. Ruling: this pull request changes corners only, never a padding, size or margin; every clearance and nested gap is worked out above and none cuts content - P13 makes a changed box a risk of a new `TODAY` line, and no measured content is cut at the new corners - cost if wrong: a few corners where text sits 3 to 4 px from the curve and the closed Stalled fold reads as a pill, both on the pictures list. (our call)
4. Ruling: rules a later rule overrides (`.nrow` 730, `.calm-panel` 910, `.board` 617, `.item` 685, `#setup` 591, `.dashboard-card`) take their winner's name, not deletion - deleting dead rules is outside the step, and the old name must have no reader - cost if wrong: none seen. (our call)
5. Ruling: a transparent box that only cuts (`.relay-lane`, `.mission-graph`) takes 26, concentric at its padding 8 with the 18 px boxes it holds - it draws nothing, so its curve is seen only in what it cuts - cost if wrong: none seen. (our call)
6. Ruling: `.opt-pill` (the answer tile) moves to 18 here, its corner alone, by leaving the button group at 1725 with its own rule - the step's "Sees" line says "insets and tiles at 18"; step 21 owns its fills and height and step 20 the group's buttons, so no rule's corner is edited twice - cost if wrong: one selector split for step 21 to keep. (the decisions say)
7. Ruling: a block that holds one short line stays a row at 12: `.relay-result` (27.5 px), `.mission-outside` (29.5), `.reply-block` and `.outcome-block` (29 and 37, one rule and one pin, `test/look-green.test.ts:83`), `.lifecycle-step`, `.mar-command`, `.closed-banner` (27.5) - an 18 or 26 px corner on a box under twice its height rounds it to a pill - cost if wrong: these read as rows, not insets; on the pictures list. (our call)
8. Ruling: `.card-context` at 897 takes 18 though 1714's `border-radius: 0` wins - the Details group is an inset (S40), and the old name must go - cost if wrong: none seen. (our call)
9. Ruling: scroll bars at round corners, the code block's Copy button ring (cut by 0.8 px at 18), the press sweep's ends on an answer tile, the Mode fieldset's legend gap and nested pairs whose gap is looser at the diagonal are judged in the pictures, with no `scrollbar-gutter`, padding or ring change - the tool cannot measure them and each fix would move a box - cost if wrong: a later one-line fix. (our call)
10. Ruling: the top search (`.floating-search`) and Find's field (`.find-field`) take `--radius-pill` in this pull request, their corner alone - S23 keeps both as pills, design 5 names the top search a pill, and the old name must go here; step 19 then leaves their corner - cost if wrong: Find's 64 px field reads as a large pill (by the decisions' word). (the decisions say)
11. Ruling: the two menus on the card corner (`.search-results`, the narrow `#projectDisclosure #rail`) take 16, and their rows stay quiet menu rows at 12, not the launcher's 14 - release 4 builds the launcher; at padding 4, 16 around 12 is exactly concentric - cost if wrong: rows 2 px off. (the design says)
12. Ruling: the time tooltip (`.nrow-asked::after`), the ribbon's tip and the copy and link status lines take the tip corner, 10 - design 5 "logo and tip 10"; the status lines float with the menu shadow like a tip and hold one line - cost if wrong: three corners 2 px off. (our call)
13. Ruling: Find's rows stay at 12, open or closed, though an open row takes the card fill - a corner that jumps from 12 to 26 as a row opens moves under the pointer; release 8 re-lays Find - cost if wrong: an open Find row reads as a 12 px card. (our call)
14. Ruling: the four hint key rules move to 7 here, their corner alone; the answer key cap's 11 is step 21's new rule - the step's "Sees" line says "hint keys at 7", S27 names the four selectors, and S26 gives the 34 px cap its own size and material - cost if wrong: answer caps at 7 until step 21. (the decisions say)
15. Ruling: the proof run covers all ten cases once, not only the three the decisions name - this step changes surfaces in seven cases; a full run is about 18 minutes - cost if wrong: 18 minutes. (our call; differs from P20's list for step 18)
16. Ruling: the new pins live in `test/look-corners.test.ts`; the gate in `test/look-shape.test.ts` changes only to catch the two leaving names once gone - it already allows only names the token file holds - cost if wrong: one file. (the decisions say)
17. Ruling: an inner box as round as the box around it stays at its kind's corner: the answer tiles (18) in the session panel's asks (18), and the composer (18) around its field (12 now, 20 after step 19) - the design gives inset and answer tile 18 and a field 20, neither inner box meets a corner of the outer one, and a change would be a padding (ruling 3) or a corner the design does not name - cost if wrong: two pairs that look crowded, on the pictures list, and a one-line change in step 19 or 21. (the design says)

Findings not taken: none. Every finding of the check was confirmed against `look/1-type` and fixed above; the two pins it named (`test/press-style.test.ts:72-84`, `test/look-proof-live.test.ts:781`) pin no corner this plan moves and are listed under Pins checked.

## Self-review notes

- Coverage: K21's repoint (Tasks 1 to 4, all 41 uses: 18 + 13 + 4 + 6), K3 and K21's deletion (Task 5), K20 for every other corner (Tasks 2 to 4: 20 control declarations moved, 13 + 3 + 4; the rest listed as right or owned by later steps), K22 checked (Tasks 1 and 3 pins), one proof task (6). Kinds of `TODAY` finding owned by step 18: none.
- Every "Run:" names a file present on `look/1-type` or `test/look-corners.test.ts`, which Task 1 creates. Each failing test is new or an existing pin this plan changes; `test/look-shape.test.ts`, `test/look-tokens.test.ts`, `test/dashboard-tokens.test.ts`, `test/look-depth.test.ts`, `test/look-green.test.ts`, `test/look-ink.test.ts`, `test/editorial-shell.test.ts` and `test/dom/css-cascade.test.ts` pass on `look/1-type` today (324 tests). Every expected array in Tasks 1 to 4 was checked against `look/1-type` with the `cornersOf` body above: each moved selector returns today's old name, and each kept one returns the value its test expects.
- No `@media` or `@container` block is added; no corner, type or spacing name is added; no padding, size or margin changes; no colour literal enters `public/`.

## Corners no step changes, and the corners for the pictures at the last gate

Today's corners that no step of the release changes:

- The open card on Home is square under 1280 px (inline, full width), in the 440 px queue (full screen) and at any width while the guide sheet is open (3132); Home's dashboard cards, Plans' plan rows and Home's calm panel are square at every size (depth's flattened layouts). Releases 6 and 7 re-lay them.
- One-line blocks stay rows at 12 (ruling 7); an open Find row is a 12 px card (ruling 13); today's search results' rows are 12, not the launcher's 14 (ruling 11).
- The archived popover's padding 8 around 12 px rows leaves a looser gap at its corners than the other two menus.
- The focus rule `:where(button, a, [tabindex]):focus-visible` gives a focused element with no corner of its own a 12 px corner.
- The offline page's Retry pill is a raw `999px` (the page cannot load the stylesheet); the landing page keeps the old names (frozen, K24); `DESIGN.md` names them until `look/1-docs`.

For the pictures at the last gate (a corner is judged only by eye; the tool measures none), in both themes and both sizes unless said:

1. Cards at 26 in dark, drawn only by the fill step (#1A1A1A on #0A0A0A): Settings, a full plan card, the Stalled fold, the session panel, the open card at 1440 (and square with the guide sheet open), Agent cards, session cards. In light, white on #EFEFEF with the 4.5% ring.
2. Insets at 18 in light, a faint step (#F2F2F2 on white): code blocks, approvals, asks, Plan flow's nodes, Handoffs' cards, confirm boxes.
3. The closed Stalled fold (52 px at 26 reads as a pill), a set-up list with one row (about 54 px), the usage block on the chats page (its heading about 3 px from the curve), and a one-line transcript or set-up output (35.5 px at 18).
4. Scroll bars where they meet a round corner: the open card's gutter, the search results, the narrow project menu, the archived popover, the transcript, the agent JSON, the guide's log, set-up output, Handoffs' lanes. Take one with the system's "Always show scroll bars" on.
5. A code block's Copy button with keyboard focus: its ring is cut by under 1 px at the 18 px corner.
6. Nested corners with a looser gap at the diagonal: the archived popover's rows, a Handoffs card's result and Open button, the composer in the session panel, the agent card in the Add an agent review, insets in Settings. And the two pairs as round inside as outside: the answer tiles (18) in the session panel's asks (18), and the composer's field inside the composer (18; 20 after step 19).
7. Answer tiles at 18 with their outline edge (until step 21); a pressed answer tile, whose 2 px press sweep starts 8 px in where the 18 curve is 3.0 px above the bottom edge (0.7 px at 12), so the sweep's first and last 2 px are cut; the launch dialog's Mode box, where the legend's gap in the top edge starts inside the 18 curve; and hint keys at 7 with keys shown (Keys sheet, Show keys, the ⌘K cap, the Review queue's keys).
8. The top search and Find's 64 px field as pills, with a focus ring.
9. Menus at 16 and tips at 10: the search results, the narrow project menu (1000x700), the archived popover, the time tooltip over a row's age, the ribbon's tip, a copy status line.
10. Handoffs' lanes and Plan flow's graph: transparent, so no lane corner shows; their cards sit concentric at 8.
11. The guest's view and the other Mac's view: the same corners on the surfaces each shows.
