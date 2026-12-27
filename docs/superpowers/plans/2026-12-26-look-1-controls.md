# Look release 1: controls (fields, buttons, answer tiles and two fixes) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

Workers do not run the `unslop-code` skill; the coordinator runs it once over the branch before the pull request. Every commit subject starts with `look:` and carries no issue number. The pull request text names issue 818.

**Goal:** One pull request, `look/1-controls` into `look/1`, that gives every field the recessed fill and 3:1 edge, makes the main buttons 44 px ink pills and every other button a quiet pill or quiet words with no visible outline, deletes `--app-outline`, draws answer tiles and key caps in the design's materials (answer caps always shown on an ask), makes every sidebar count visible, and fixes the reply box clip and the rows that move, so that `home-today` ends with every `TODAY` list empty.

**Architecture:** Steps 19 (`look/1-fields`, Tasks 1 to 3), 20 (`look/1-buttons`, Tasks 4 to 7), 21 (`look/1-tiles`, Tasks 8 to 12) and 22 (`look/1-fixes`, Tasks 13 and 14) of the release 1 build decisions, in one pull request, each step with its own proof task. Styles are CSS values in `public/style.css`, pinned as text through `test/look-css.ts` in a new `test/look-controls.test.ts`; two script changes live in `public/app.js` (`optionPillHtml`, `resizeReplyEditor`). Line numbers are those of branch `look/1-corners`; find every edit by its selector, never by its line number alone.

**Tech Stack:** plain CSS custom properties, ES modules in `public/`, JSON, Vitest 4 with jsdom (`npx vitest run <file>`), `tsc --noEmit` (`npm run typecheck`), the proof tool in `scripts/look-proof/` (Node 24, headless Chrome).

**Spec:** `docs/superpowers/specs/2026-12-23-one-at-a-time-design.md`, section 5 (Look) and section 9; exact values come from sections 1.2, 3.2 to 3.5, 6 and 7 of the look specification the design points to (`spec.md`, which `look/1-docs` copies to `design/one-at-a-time/spec.md`). Global Constraints copies every value a builder needs.

Rulings carried out: K3, K7, K43 (the uses this pull request owns), S14 (counts), S23 to S29, S33, S34, S40 (controls only), S41, S42, P13, P17, P18, P20, P21, and the coordinator's C2, C8, C9, C11, C16, C17 and C18.

## Global Constraints

From the design, section 5, verbatim: "Each card has one bright element: the 44 px main pill, or on an ask the recommended answer, whose key cap is white in dark and near-black in light. Fields keep a recessed fill and a 3:1 edge." "Raised surfaces: secondary text steps up to ink2 on hover; a destructive button's hover changes its edge, not its fill." Section 9: "In light, plain answers turn grey with an edge on hover (release 1)". Section 3: "Contrast: text 4.5 to 1, marks 3 to 1, both themes".

From the look specification: 3.2, no hairline on quiet buttons, the top search, light count pills or light answer tiles; fields keep a 3:1 edge; "A waiting plan step's block: inset ... with a 1 px --line ring". 1.2, the top search has no hairline in dark and the 4.5% ring in light. 3.4, the key caps (Task 9); the hint key is "not inside a button or the Undo line"; with a cap the answer tile grows 4 px. 3.5, the main pill is 44 px, padding 0 22, weight 600; small buttons keep their size; Settings' Connect is 40 px with padding 0 20; quiet pills #2A2A2A (hover #303030) in dark and #DEDEDE (hover #D6D6D6) in light; quiet text buttons hover to #2A2A2A / #F2F2F2 with ink words; the field beside a tall pill is 44 px at radius 22, other fields 40 px at radius 20. 3.3, inside a card the scope switch's track is the inset fill and the chosen part #3C3C3C.

Token values on `look/1-corners` (light / dark), all already in `public/style.css`; no colour literal enters a rule:

| Token | Light | Dark |
|---|---|---|
| `--app-surface` / `--app-bg` / `--app-inset` | #ffffff / #efefef / #f2f2f2 | #1a1a1a / #0a0a0a / #2a2a2a |
| `--app-field` / `--app-field-edge` / `--app-edge` | #f6f6f6 / #8a8a8a / #858585 | #0e0e0f / #666669 / #77777a |
| `--app-border` | #e4e4e4 | #2a2a2a |
| `--app-text` / `--app-muted` / `--app-text-soft` | #1b1b1b / #525252 / #676767 | #f1f1f1 / #b4b4b4 / #989898 |
| `--app-primary` / `--app-on-primary` | #1b1b1b / #ffffff | #f1f1f1 / #181818 |
| `--app-quiet` / `--app-quiet-hover` | #dedede / #d6d6d6 | #2a2a2a / #303030 |
| `--app-tile` / `-hover` / `-edge` | #f2f2f2 / #ebebeb / #c4c4c4 | #2a2a2a / #303030 / #444444 |
| `--app-tile-rec` / `-hover` / `-edge` | #ffffff / #fafafa / #c2c2c2 | #3a3a3a / #404040 / #4a4a4a |
| `--app-tile-rec-shadow` | `0 0 0 1px rgba(0,0,0,.07), 0 6px 16px -8px rgba(0,0,0,.22)` | `inset 0 1px 0 rgba(255,255,255,.06)` |
| `--app-step-answer` / `-hover` | #e8e8e8 / #e2e2e2 | #303033 / #363639 |
| `--app-step-answer-rec` / `-hover` | #ffffff / #fafafa | #414144 / #454548 |
| `--app-count` / `--app-rail-current` / `--app-rail-hover` | #ffffff / #ffffff / #f6f6f6 | #2d2d2d / #2a2a2a / #2d2d2d |
| `--app-switch-chosen-card` | #ffffff | #3c3c3c |
| `--app-key` | gradient #ffffff to #efefef | rgba(255,255,255,.20) to .06 |
| `--app-key-rec`, `--app-key-rec-ink` | #4a4a4a to #141414, ink #ffffff | #ffffff to #dcdcdc, ink #141414 |
| `--app-hint`, `--app-hint-ink` | #ffffff to #f2f2f2, ink #525252 | rgba(255,255,255,.14) to .06, ink #d0d0d0 |
| `--app-card-ring` | `inset 0 0 0 1px rgba(0,0,0,.045)` | `none` |
| `--app-danger` | #a91610 | #f55f5e |

Sizes: `--radius-field` 20, `--radius-reply` 22, `--radius-key` 11, `--radius-hint` 7, `--radius-tile` 18, `--radius-pill` 999. Spacing: `--sp-1` 4, `--sp-2` 8, `--sp-3` 12, `--sp-4` 16, `--sp-5` 24, `--sp-6` 32, `--sp-6px` 6, `--sp-22px` 22. Type: `--fs-small` 12, `--fs-meta` 13, `--fs-lead` 15, `--fs-title` 17.

From the release 1 build decisions and the coordinator (binding; the builder does not have those files):

- K3: the pull request that removes a leaving name's last use deletes the token, its CSS line, its `design/look-tokens.json` entry and its `LEAVING` entry. K7: `look/1-buttons` deletes `--app-outline`; the landing set keeps its frozen `cellOutline` copy.
- K43: this pull request repoints 13 of the 15 `--app-border-strong` uses (Tasks 1, 5, 6, 9); `.rail-dot.all` (691) and the plan segment (3944) stay for `look/1-slots` and `look/1-plan-marks`.
- S14: per-project sidebar counts and the other tab counts are grey count pills (`--app-count`, ink2); the asks counts are flat pink-mark pills.
- C2: S26 is changed. On an ask, each answer tile always shows its key cap, in plain or recommended material, whether or not Show keys is on. Every other shortcut tile and hint key keeps today's rule (drawn only while keys are shown).
- C8: forced colours is issue 830, after this pull request; nothing here touches the `@media (forced-colors: active)` block (1844). C16: Home's "recommended" word stays at meta 13, never smaller; step 21 makes it plain ink2 words; if it is cut, the tile gets the room.
- C17: the top search and Find's field are pills; step 19 leaves their corner.
- P13: no pull request adds a line to `TODAY`; a finding it causes is fixed in it, in the step that caused it. C11: a `TODAY` line may change its ratio or size in place when the same element still fails for the same cause and a later step owns it; the count does not grow and the pull request text lists each one. C9: kept dims (answered rows, disabled controls, the Later, pinned, snoozed and stale folds, staged rows, the stale plan group head, the stale source chip) stay in `TODAY` until the proof tool's last step. C18: the last proof task also runs every case no earlier proof task of this pull request ran.
- P17: when selectors are added or moved, `node scripts/look-proof/proof.mjs surfaces --write` runs and `test/look-proof-surfaces.test.ts` passes. The green ruling: a commit that changes which rules read a pink, green or red token runs `LOOK_ALLOW_WRITE=1 npx vitest run test/look-green.test.ts -t "allow tables"` in the same commit.
- No `@media` or `@container` block is added (the guard in `test/shell.test.ts`). No corner, type, colour or spacing name is added. No colour literal enters `public/`.
- Every control keeps a 1 px border (transparent where the design draws none), so no box moves when an edge goes and forced colours has an edge to draw.
- The block from `/* UX pass, slice 1: the ask */` (3795) to the end of the file may not name `.sp-ask` (`test/dom/ux-ask.test.ts:26` and `:56`). Every new rule that names `.sp-ask` goes before that comment, and every task that adds one runs `test/dom/ux-ask.test.ts`.

## Review Focus

1. **A control on an inset ground vanishes in dark.** The quiet fill and the plain tile equal the inset (#2a2a2a), and the field edge is 2.51 to 1 on it. Test: Task 5 `fills a quiet pill on an inset with the card`, Task 1's `.sp-resume` rows and Task 11 `takes the step greys on every inset`.
2. **A main pill turns grey on hover**, because a generic hover outranks its rest rule. Test: Task 4 `keeps the primary fill on hover`.
3. **A destructive button turns ink on hover or at rest**, because a later shared or scoped rule wins. Test: Task 6 `keeps red words on a destructive button's hover and changes only its edge` and `leaves a confirming button red on Home's card`.
4. **A key cap drawn at the wrong size or in the wrong material**: a pseudo-element ignores `* { box-sizing: border-box }`, and C2's caps must reach the session panel's asks too. Test: Task 9 `draws the answer cap at 34 px, border box, no padding` and `gives the session panel's caps the answer material`.
5. **A sidebar count with no visible pill** (#ffffff on a #ffffff tile in light, #2d2d2d on a #2d2d2d hover in dark). Test: Task 10 `gives every sidebar count a fill its ground does not have`.

---

## File Structure

- `public/style.css`: fields (Tasks 1, 2), buttons (Tasks 4 to 6), tiles and caps (Tasks 8, 9, 11), counts and segments (Task 10), the glyph (Task 13); the two `--app-outline` token lines go (Task 5).
- `public/app.js`: `optionPillHtml` loses the star (Task 8); `resizeReplyEditor` counts the border (Task 13).
- `test/look-css.ts`: `splitSelectors` is exported (Task 1).
- `test/look-controls.test.ts`: new (Task 1), extended by Tasks 2 to 13.
- Existing pins changed: `test/look-depth.test.ts` (Tasks 1, 2, 5, 6, 9), `test/look-tokens.test.ts`, `test/look-shape.test.ts`, `test/look-corners.test.ts`, `test/guide-sheet-css.test.ts`, `test/dom/agent-setup-screens.test.ts` (Task 5), `test/dom/ux-ask.test.ts` (Tasks 4, 9), `test/look-ink.test.ts` (Tasks 8, 10), `test/dom/agents-asks.test.ts`, `test/dom/agents-home.test.ts` (Task 8), `test/look-shape.test.ts` `SMALL_TYPE` (Task 10), `test/dom/multiline-responses.test.ts` (Task 13), `test/look-proof-cases.test.ts` (Tasks 7, 12).
- `design/look-tokens.json`: the app set's `cellOutline` entry (Task 5).
- `scripts/look-proof/cases/home-today.json`, `look-sheets.json`, `look-plans.json`: hover and keys-shown steps (Tasks 7, 12); `test/look-proof-live.test.ts`, `scripts/look-proof/README.md`, `design/one-at-a-time/tests-by-surface.md`: the proof tasks, only as each run shows.

---

### Task 1: Fields: fill, edge, height and corner

Carries out step 19, T19.1: S23 and K43 (the two inputs); rulings 3, 16 and 17 below.

**Files:**
- Modify `public/style.css`, the field rules below, found by selector.
- Modify `test/look-css.ts:155` (`function splitSelectors` becomes `export function splitSelectors`).
- Modify `test/look-depth.test.ts:110` (`BORDER_STRONG_LEFT = 15` becomes 13).
- Create `test/look-controls.test.ts`.

The fields. Several have more than one rule with the same selector, or sit in a group; the test reads them through `declOf` (Interfaces), so the value that wins is what is pinned. Edit each rule listed; a rule not listed keeps its body.

| Field (test selector) | Rules to edit | Min-height | Edge | Corner |
|---|---|---|---|---|
| `.msg-input` | 312 | 56 (multi-line, kept) | field edge | field |
| `.launch-field input` | 341 (group with `.launch-field select, .launch-prompt`) | 40 | field edge | field |
| `.reply-input` | 530 (corner; its `min-height: 34px` goes), 1732 (fill, edge, `min-height: 44px`) | 44 | field edge | reply |
| `#agentSelect` | 668 (corner), 1365 group `#agentSelect, .search-box` (fill, edge, corner), 1372 (`min-height: 40px`) | 40 | field edge | field |
| `body.sidebar-collapsed #agentSelect` | 1298 | 40 (was 38) | (inherits) | field |
| `.rail-filter` | 685 (corner), 1205 (fill, edge, corner, height) | 40 | field edge | field |
| `.queue-sort select` | 922 (corner), 1567 (fill, edge, height) | 40 | field edge | field |
| `.link-rule select` | 1763 (group with `.link-add-type input`) | 40 | field edge | field |
| `.settings-row select` | 1847 | 40 | field edge | field |
| `.remote-guest #remote-guest-account` | 1880 | 40 | field edge | field |
| `.remote-name-row input` | 1890 | 40 | field edge | field |
| `.sp-resume-input` | 2221 | 52 (multi-line, kept) | `--app-edge` | field |
| `.sp-resume-budget-field input` | 2227 | 40 | `--app-edge` | field |
| `.ms-input` | 2500 (group with `.ms-select`) | 40 | field edge | field |
| `.connect-field input` | 3720 | 40 | field edge | field |
| `.dashboard-range` | 2049 | 40 (was 32) | field edge | field |

Each takes `background: var(--app-field)` and its edge (`border: 1px solid ...`, or `border-color` beside a shorthand); paddings do not change. `.nrow-card-compose .reply-input` (1655) is deleted. `.search-box` (650, 1365, 1373) is the top search's input, drawn borderless by `.floating-search .search-box` (1514): its corners take `--radius-field` and nobody sees a change (ruling 17). Left as is (ruling 16): the collapsed filtered select (1310), the narrow masthead's `.sidebar-shell #agentSelect { min-height: 32px; ... }` (3454), and the switch `.settings-switch-row > input[type="checkbox"]` (1838).

What a person sees: fill #f6f6f6 / #0e0e0f; edge #8a8a8a / #666669, 3.45 / 3.04 to 1 on the card, 3.00 / 3.46 on the page, 3.19 / 3.37 against its own fill; text ink 15.94 / 17.08; placeholder ink3 5.23 / 6.69. The resume fields sit on the `.sp-resume` inset (2219): `--app-edge` there is 3.30 / 3.22, where the field edge would be 2.51 in dark (ruling 3). Focus rings and disabled opacity (C9) stay. The reply field's class is also on the "why" line (`.reply-context-input`, app.js 13483), now 44 px at 22, and on Find's note editor (13575), which keeps its 64 px (4016) at 22. Guest: a guest keeps the reply field, the tiles, Send, Clarify, Decline and "I've done my part"; only the composer, Snooze, Pin, Resolve, Dismiss, Acknowledge and Undo are hidden (`GUEST_HIDDEN` in `public/guest-view.js`; `test/dom/guest-controls.test.ts:103`, `:158`). The other Mac's view is the same. The composer (18 px, no hairline after Task 2) holds its 20 px field 8 px down and 12 px in: the field is rounder than its box, and no corner touches (the corners plan's ruling 17).

Fit at 1000x700 (P13): a select or input at `--sp-1` padding and 13 px text is about 26 to 30 px today, so 40 px adds 10 to 14 px; at `--sp-2` padding, 2 to 6 px. The reply field (34 to 44) sits beside 44 px buttons in Home's open card (scrolls), the deck card and Plans' row panel, so its row does not grow. `.queue-sort select` grows the queue's grid head by about 14 px while the filter tools are open; `.dashboard-range` grows the activity card's flex head by 8 px; `.rail-filter` sits in the scrolling project list (narrow: the project menu popover, which scrolls); the launch dialog, Settings' rows (min-height 48 at 8 px padding), the set-up cards and the session panel scroll or have room. No field sits in a fixed-height box; Tasks 3 and 14 check.

**Interfaces:**
- Consumes: `readRepo`, `stripComments`, `topLevel`, `blocks`, `collapse`, `rule`, `allRules`, `splitSelectors` from `test/look-css.ts`.
- Produces in `test/look-controls.test.ts`: `const raw = readRepo('public/style.css')` (comments kept, for finding the ask slice's comment), `const SLICE = raw.indexOf('/* UX pass, slice 1: the ask */')`, `const css = stripComments(raw)` (comments blanked to spaces, so offsets match `raw`), `const flat = topLevel(css)`, and `function declOf(selector: string, property: string): string`: walk `blocks(flat)` in order; for each block whose head, split with `splitSelectors`, contains `selector` exactly, read its declarations; return the value of the last `property` declaration (for `border-color`, a `border` shorthand also counts, as its `transparent` or last `var(...)` part); '' when none. Later tasks use `declOf` for every check of a selector that has more than one rule or sits in a group. `const FIELDS: readonly (readonly [selector: string, height: string, edge: string, corner: string])[]`, the table above.

- [ ] **Step 1: Write the failing tests.** In `test/look-controls.test.ts`:

```ts
describe('fields (S23, K43)', () => {
  it.each(FIELDS)('%s is a field: field fill, 3:1 edge, its height and corner', (selector, height, edge, corner) => {
    expect(declOf(selector, 'background')).toBe('var(--app-field)')
    expect(declOf(selector, 'border-color')).toBe(edge)
    expect(declOf(selector, 'border-radius')).toBe(corner)
    expect(declOf(selector, 'min-height')).toBe(height)
  })
  it('keeps no field on the control corner or the strong border', () => {
    const fieldish = /\b(?:input|select|textarea)\b|\.msg-input|\.reply-input|\.search-box|#agentSelect|\.dashboard-range|\.rail-filter/
    const skip = /type="(?:checkbox|radio)"|::?(?:placeholder|focus)/
    for (const r of allRules(css).filter((r) => fieldish.test(r.selector) && !skip.test(r.selector))) {
      expect(r.body, r.selector).not.toMatch(/var\(--radius-control\)|var\(--app-border-strong\)/)
    }
  })
  it('draws the reply field on the field fill on Home too, and leaves the collapsed filter mark alone', () => {
    expect(rule(flat, '.nrow-card-compose .reply-input')).toBe('')
    expect(rule(flat, 'body.sidebar-collapsed #agentSelect:not(:has(option[value=""]:checked))')).toBe('border-color: var(--app-edge);\n  background: var(--app-inset);')
  })
})
```

`FIELDS` rows use `'var(--radius-field)'`, `'40px'` and `'var(--app-field-edge)'` except: `.msg-input` `'56px'`; `.sp-resume-input` `'52px'`, `'var(--app-edge)'`; `.sp-resume-budget-field input` `'var(--app-edge)'`; `.reply-input` `'44px'`, `'var(--radius-reply)'`. `body.sidebar-collapsed #agentSelect` sets no fill or edge of its own (it takes `#agentSelect`'s), so it is not a `FIELDS` row: add `it('sizes the collapsed select as a field', ...)` with `expect(declOf('body.sidebar-collapsed #agentSelect', 'border-radius')).toBe('var(--radius-field)')` and `expect(declOf('body.sidebar-collapsed #agentSelect', 'min-height')).toBe('40px')`. In `test/look-depth.test.ts`, `BORDER_STRONG_LEFT` becomes 13.

- [ ] **Step 2: Run** `npx vitest run test/look-controls.test.ts test/look-depth.test.ts --maxWorkers=2 > "$TMPDIR/ctl-t1.txt" 2>&1`. Expected: FAIL on every `FIELDS` row, the sweep, the reply-field test and `keeps N border-strong uses`; the 1310 check passes already.
- [ ] **Step 3: Implement** the table in `public/style.css` and the export in `test/look-css.ts`.
- [ ] **Step 4: Run** Step 2's command, then `npx vitest run test/theme.test.ts test/editorial-shell.test.ts test/look-corners.test.ts test/look-ink.test.ts test/dom/multiline-responses.test.ts test/dom/ux-ask.test.ts test/dom/settings-remote.test.ts test/find-style.test.ts test/look-green.test.ts --maxWorkers=2 > "$TMPDIR/ctl-t1-more.txt" 2>&1`. Expected: PASS (`test/editorial-shell.test.ts:181` pins the collapsed select's `option` rule, unchanged; `test/dom/multiline-responses.test.ts:117` reads `maxHeight` 160, unchanged).
- [ ] **Step 5: Commit** `look: fields take the field fill, the 3:1 edge, 40 px and the field corner`.

---

### Task 2: The boxes around fields: the composer, the top search, Find, the session ask's field

Carries out step 19, T19.1: S23 (the top search and Find keep the pill corner), S40 (the composer and the top search lose their hairline); ruling 3 below.

**Files:**
- Modify `public/style.css`: `.msg-composer` (309), `.floating-search` (1377 to 1390), `.find-field` (4052), and a new rule directly after `.sp-ask .reply-row, .sp-ask .reply-context-row, .sp-ask .disposition-menu` (2262), before the slice comment.
- Modify `test/look-depth.test.ts:143` (the `rests %s with no shadow` table becomes `['.project-disclosure-toggle', '.key-hint']`).
- Test: `test/look-controls.test.ts`.

What changes, per theme:

- The composer (`.msg-composer`): `border: 1px solid transparent`, the card fill kept. It sits on the session panel's message inset (2219) as a card-fill box; its field draws itself, 3.45 / 3.04 on the card. In dark it must not become an inset (the field edge is 2.51 on #2a2a2a). A guest never sees it (`GUEST_HIDDEN`).
- The top search (`.floating-search`): `border-color: transparent`, `background: var(--app-surface)`, `box-shadow: var(--app-card-ring)` (light: a 4.5% ring; dark: none). Its 38 px height and pill corner stay (release 2 owns the 380 by 36 top bar). Text ink 17.22 / 15.41; placeholder ink3 5.66 / 6.03.
- Find's field (`.find-field`): `background: var(--app-field)`, `border: 1px solid var(--app-field-edge)`; 64 px and the pill corner stay. Its query input keeps `background: none`.
- The session ask's fields: `.sp-ask .reply-input { border-color: var(--app-edge); }` covers its reply field and its "why" line. The ask is an inset (2244): dark `--app-edge` is 3.22 on #2a2a2a and 4.32 against the field fill; light 3.30 on #f2f2f2.

Fit: no height or padding changes in this task.

**Interfaces:**
- Consumes: Task 1's file, `declOf`.
- Produces: nothing new for later tasks.

- [ ] **Step 1: Write the failing tests.**

```ts
describe('the boxes around fields (S23, S40)', () => {
  it('draws the composer with no hairline on the card fill', () => {
    expect(rule(flat, '.msg-composer')).toMatch(/border: 1px solid transparent;[^}]*background: var\(--app-surface\);/)
  })
  it('draws the top search as a card-fill pill with the light ring and no hairline', () => {
    const body = rule(flat, '.floating-search')
    for (const d of ['border: 1px solid transparent;', 'border-radius: var(--radius-pill);', 'background: var(--app-surface);', 'box-shadow: var(--app-card-ring);']) expect(body).toContain(d)
  })
  it('draws Find as a 64 px field pill', () => {
    expect(rule(flat, '.find-field')).toMatch(/height: var\(--find-field\);[^}]*border: 1px solid var\(--app-field-edge\);[^}]*border-radius: var\(--radius-pill\);[^}]*background: var\(--app-field\);/)
  })
  it('edges a field that sits on an inset with the edge colour, before the ask slice', () => {
    expect(rule(flat, '.sp-ask .reply-input')).toBe('border-color: var(--app-edge);')
    expect(css.indexOf('.sp-ask .reply-input {')).toBeLessThan(SLICE)
  })
})
```

- [ ] **Step 2: Run** `npx vitest run test/look-controls.test.ts test/look-depth.test.ts --maxWorkers=2 > "$TMPDIR/ctl-t2.txt" 2>&1`. Expected: FAIL on the four new tests only.
- [ ] **Step 3: Implement** the four changes.
- [ ] **Step 4: Run** Step 2's command, then `npx vitest run test/editorial-shell.test.ts test/shell.test.ts test/find-style.test.ts test/look-corners.test.ts test/look-ink.test.ts test/dom/ux-ask.test.ts --maxWorkers=2 > "$TMPDIR/ctl-t2-more.txt" 2>&1`. Expected: PASS.
- [ ] **Step 5: Commit** `look: the composer and the top search lose their hairline, Find is a field`.

---

### Task 3: Step 19's proof run

Carries out step 19's proof; P13, P17, P18, P20, C11.

**Files:** Modify `test/look-proof-live.test.ts` and `scripts/look-proof/README.md` only if the run shows a line gone; `design/one-at-a-time/tests-by-surface.md` from Step 6. A file changed by a fix goes in the commit of the task that owns its rule.

**Interfaces:**
- Consumes: `CASES`; `TODAY` keyed `<case>-<view>-<theme>-<WxH>` (views `this-mac`, `other-mac`, `guest`; themes `dark`, `light`; sizes `1440x900`, `1000x700`), built per case by `...listsOf('<case>', (view) => ...)` from named constants and `inStates(states, ...findings)`, guarded by `todayOf`; live tests `proves <case> in <view>`; README parts ending ``Lines in `TODAY`: <n>.``
- Produces: those lists and parts, with lines out and none added.

Cases: `home-today` and `look-sheets`.

Kinds of finding this step owns: none, by the release 1 build decisions. One may leave early: REPLY_CLIP. With S23's 44 px minimum the one-line reply field has client height 42 and scroll height 42, so it passes. The `home-today` lines built from `REPLY` (`div.nrow-card-compose > div.row-answer > div.reply-row > textarea.reply-input`, in `HOME_CARD_CLIPPED` and `CARD_CLIPPED`) may therefore leave here; the other REPLY lines (look-plans, look-dialogs) leave in Tasks 12 and 14.

Rules (every proof task): one proof command at a time. The tool takes the first free port from 4400 to 4499; never stop, free or connect to a port yourself, and leave 4420 and 4421 alone. Live runs take `--reporter=default`; a `-t` run of 0 tests fails. `rebuilt: true` is not a finding. A combination that fails only because one press did not land runs again once and is named in the pull request text; the press rule, a case and `TODAY` never change to get past it. A received line `TODAY` lacks is a finding this step caused (P13): fix it in the task that owns the rule (here likely a 40 px field in a fixed box: give the box room, never shrink the field). A line whose ratio moves changes in place (C11) and is listed in the pull request text.

- [ ] **Step 1: Check the cases.** `grep -nE "'(home-today|look-sheets)'" test/look-proof-live.test.ts` shows each in `CASES` and in one `listsOf` line. If one is missing, stop and report it.
- [ ] **Step 2: Picture the cases.** `node scripts/look-proof/proof.mjs run --out "$TMPDIR/look-proof-out" --case scripts/look-proof/cases/<case>.json > "$TMPDIR/ctl-p19-<case>.txt" 2>&1`, one case per run, in the background; when it exits, read its last lines only. Check in both themes and both sizes: every field shows its edge; the composer and the top search show no hairline; the dashboard's range select is a field.
- [ ] **Step 3: Live run, per case.** `AGENT_INBOX_LOOK_PROOF=1 npx vitest run test/look-proof-live.test.ts -t "<case>" --reporter=default > "$TMPDIR/ctl-p19-live-<case>.txt" 2>&1`. Expected: PASS, three `proves <case> in <view>`.
- [ ] **Step 4: Record only lines the run shows gone**, where their constant or `inStates(...)` call builds them; delete a constant no list uses any more; rewrite each changed README part with what left, why, and the new count.
- [ ] **Step 5: Run** `npx vitest run test/look-proof-live.test.ts > "$TMPDIR/ctl-p19-fast.txt" 2>&1`. Expected: PASS.
- [ ] **Step 6: Surfaces.** `node scripts/look-proof/proof.mjs surfaces --write`, then `npx vitest run test/look-proof-surfaces.test.ts > "$TMPDIR/ctl-p19-surf.txt" 2>&1`. Expected: PASS.
- [ ] **Step 7: Commit** `look: step 19's proof run`, only if a file changed.

---

### Task 4: Main pills

Carries out step 20, T20.1: S24 (the main pill and the small ink buttons); ruling 6 below.

**Files:**
- Modify `public/style.css`, the rules below.
- Modify `test/dom/ux-ask.test.ts:271` (`background:\s*var\(--app-text\)` becomes `background:\s*var\(--app-primary\)`).
- Test: `test/look-controls.test.ts`.

Each main pill's rest rule takes `min-height: 44px; padding: 0 var(--sp-22px); font-weight: 600; border-radius: var(--radius-pill); border-color: var(--app-primary); background: var(--app-primary); color: var(--app-on-primary);`, and its hover rule exactly `border-color: var(--app-primary); background: var(--app-primary); color: var(--app-on-primary);` (ruling 6). A hover rule adds one pseudo-class to its rest selector, so it outranks every generic hover of the group the button also belongs to (for example `.updates-actions button:hover` at 0,2,1 against `.updates-actions .updates-download:hover` at 0,3,0); place each directly after its rest rule.

`MAIN_PILLS` (rest selector and hover selector, exactly as written):

| Rest | Hover | Where |
|---|---|---|
| `.launch-action.primary, .launch-dialog button.primary` (332) | `.launch-action.primary:hover, .launch-dialog button.primary:hover` (new) | the launch dialog's Start; the session panel's "Resume and send" |
| `.reply-row > .handled-btn:not(.undo-btn)` (3814) | `.reply-row > .handled-btn:not(.undo-btn):hover` (3815) | "I've done my part" |
| `.remote-settings .remote-guest-actions .remote-primary` (1886) | the same with `:hover` (new) | Settings, a guest's join |
| `.updates-actions .updates-review, .updates-actions .updates-download, .updates-actions .updates-install, .updates-actions .updates-restart` (1935 to 1938) | `.updates-actions .updates-review:not(.updates-secondary):hover, .updates-actions .updates-download:hover, .updates-actions .updates-install:hover, .updates-actions .updates-restart:hover` (1940 to 1943) | Settings, Updates |
| `.note-editor-actions button:first-child` (4019) | the same with `:hover` (new) | Find's note editor Save (36 to 44) |

Fit: the launch dialog, Settings, Find and the session panel scroll; the resume block grows about 16 px; "I've done my part" is 44 already and its reply row wraps.

`test/electron-updates.test.ts:864` pins the literal text `'.updates-actions button {\n  min-height: 44px;'`: `min-height: 44px;` stays the first declaration of that rule (Task 5 edits its other lines).

Settings' Connect (`.relay-settings button.connect-primary` 3070, `.connect-settings button.connect-primary` 3744) is the same material at `min-height: 40px; padding: 0 calc(var(--sp-4) + var(--sp-1));` (spec 3.5's 0 20; no spacing name is added), each with a `:hover` rule of the same body as above.

Small ink buttons keep their size and corner and take `border-color: var(--app-primary); background: var(--app-primary); color: var(--app-on-primary);`: `.triage-btn` (1569; its hover 1570 takes the hover body above), `.ah-new` (2347), `.agents-actions .agents-update-btn` (575), `#boards .answer-btn` (3982; `test/dom/css-cascade.test.ts:65-69` pins its pill corner and `1px var(--sp-2)` padding, which stay). The `.answer-btn` base (944, transparent with an `--app-edge` edge) is only ever built inside `#boards` (app.js 11693), where 3982 wins; it is not edited.

Per theme: fill #1b1b1b / #f1f1f1, words #ffffff / #181818, 17.22 / 15.72 to 1, the same on hover. Pressed and busy: the press states (`button[data-press]`) stay as `test/press-style.test.ts` pins them. Disabled: today's opacity (C9). Guest: a guest sees "I've done my part" (only its Undo is hidden), Settings' pills and the note editor. Narrow: no narrow rule sets their size.

**Interfaces:**
- Consumes: Task 1's file.
- Produces: `const MAIN_PILLS: readonly (readonly [rest: string, hover: string])[]` (the five rows above plus the two Connect rows) and `const SMALL_INK: readonly string[]` (the four) in `test/look-controls.test.ts`.

- [ ] **Step 1: Write the failing tests.**

```ts
describe('main pills (S24)', () => {
  it.each(MAIN_PILLS.slice(0, 5))('%s is a 44 px ink pill', (rest) => {
    const body = rule(flat, rest)
    for (const d of ['min-height: 44px;', 'padding: 0 var(--sp-22px);', 'font-weight: 600;', 'border-radius: var(--radius-pill);', 'background: var(--app-primary);', 'color: var(--app-on-primary);']) expect(body).toContain(d)
  })
  it.each(MAIN_PILLS)('%s keeps the primary fill on hover', (_rest, hover) => {
    expect(rule(flat, hover)).toBe('border-color: var(--app-primary); background: var(--app-primary); color: var(--app-on-primary);')
  })
  it.each(['.relay-settings button.connect-primary', '.connect-settings button.connect-primary'])('%s is the 40 px Connect pill', (selector) => {
    expect(rule(flat, selector)).toMatch(/min-height: 40px;[^}]*padding: 0 calc\(var\(--sp-4\) \+ var\(--sp-1\)\);/)
  })
  it.each(SMALL_INK)('%s keeps its size and takes the primary fill', (selector) => {
    expect(declOf(selector, 'background')).toBe('var(--app-primary)')
    expect(declOf(selector, 'color')).toBe('var(--app-on-primary)')
    expect(declOf(selector, 'min-height')).not.toBe('44px')
  })
  it('gives no ink button a muted hover fill', () => {
    expect(allRules(css).filter((r) => /:hover/.test(r.selector) && /background: var\(--app-muted\)/.test(r.body)).map((r) => r.selector)).toEqual([])
  })
})
```

In `test/dom/ux-ask.test.ts:271`, the expectation becomes `.toMatch(/background:\s*var\(--app-primary\)/)`.

- [ ] **Step 2: Run** `npx vitest run test/look-controls.test.ts test/dom/ux-ask.test.ts --maxWorkers=2 > "$TMPDIR/ctl-t4.txt" 2>&1`. Expected: FAIL on the new tests and `ux-ask` 271 only.
- [ ] **Step 3: Implement** the rules. Where a selector's rule today holds `border-color: var(--app-text); background: var(--app-text)`, that rule is the one edited.
- [ ] **Step 4: Run** Step 2's command, then `npx vitest run test/look-shape.test.ts test/electron-updates.test.ts test/dom/css-cascade.test.ts test/press-style.test.ts test/dom/settings-connect.test.ts test/look-ink.test.ts --maxWorkers=2 > "$TMPDIR/ctl-t4-more.txt" 2>&1`. Expected: PASS (`test/look-shape.test.ts`'s primary test bans only an accent fill with on-primary words).
- [ ] **Step 5: Commit** `look: the main buttons are 44 px ink pills that keep their fill on hover`.

---

### Task 5: Quiet pills and quiet text buttons; `--app-outline` goes

Carries out step 20, T20.1: S24 (quiet buttons), S25, K7, K3, K43 (the guide's buttons and the keyboard buttons' hover); rulings 2, 3 and 18 below.

**Files:**
- Modify `public/style.css`: every rule that reads `var(--app-outline)` (48 on `look/1-corners`; `grep -n "var(--app-outline)" public/style.css`; `.dashboard-range` left in Task 1, so 47 here), the hover rules listed below, the token lines `--app-outline: #a5a5a5;` (179) and `--app-outline: #888888;` (289), and one new inset rule with its hover partner directly before the comment `/* UX pass, slice 1: the ask */` (3795).
- Modify `design/look-tokens.json:115` (the app set's `cellOutline` entry goes, and the comma after `borderStrong` at 114). The landing set's `cellOutline` and `--cp-border-strong` stay (K7).
- Modify `test/look-tokens.test.ts:146` (`'tokens.cellOutline': 'look/1-buttons'` goes) and `:152` (`cellOutline` in `LEAVING_VALUES` goes); `:398` (the landing copy) stays.
- Modify `test/look-shape.test.ts:168-174` (S25), `test/guide-sheet-css.test.ts:80-82`, `test/dom/agent-setup-screens.test.ts:196-197`, `test/look-corners.test.ts:72-75`, `test/look-depth.test.ts:110` (13 becomes 10).
- Test: `test/look-controls.test.ts`.

The 47 readers, by kind (ruling 2: a button that stands as an action of its own is a quiet pill, whatever its fill today; a filter or view word in a header bar is quiet text):

- **Quiet pill** (`QUIET_PILLS`, the test selector in quotes; edit every rule `declOf` gathers for it): `.msg-actions button` (305), `.launch-action` (329), `.lb-nav button` (388), `.relay-open` (424), `.mission-node-open` (458), `.mission-detail-board` (501), `.disposition-btn` (524), `.reply-row button` (531 and the group at 1724), `.copy-btn` (568, 1724), `.secondary-btn` (576), `.actions button` (596, 1724), `.closed-reopen` (725), `.undo-btn` (784, 1724), `.nrow-card-close` (1656, and the narrow block's rule at 3668), `.link-add-open` (1774), `.remote-settings button:not(.copy-btn)` (1784), `.shared-settings button` (1806), `.remote-settings .remote-name-field button.remote-name-save:not(.copy-btn)` (1895), `.updates-actions button` (1917) and `.updates-actions .updates-review.updates-secondary` (1947), `.dash-focus-close` (2231), `.dash-focus-go` (2270; also the session panel's approval options `.sp-option` and Show Mac `.mac-approval-show`, built as `dash-focus-go` buttons by `focusButton`, app.js 3361), `.ms-btn` (2393, group with `.ma-refresh`), `.map-refresh` (2463), `.mar-more` (2540), `.chats-copy` (2569), `.keyboard-panel button` (2853, group with `.keyboard-tools button`), `.relay-settings button` (3060), `.connect-settings button` (3734), `.note-editor-actions button` (4018), `.find-slot > button` (4127), `.mac-approval-show` (4214); and, not outline readers, the guide's round buttons `.guide-button` (3088) and `.guide-close` (3100), whose `--app-border-strong` edge goes too, `.archive-stalled` (3995, `--app-border` edge today) and the narrow block's `.closed-project-reopen` (3269). Each: `border-color: transparent` (or `border: 1px solid transparent`), `background: var(--app-quiet)`, `color: var(--app-text)`, corner `--radius-pill` (the guide's stay `50%`). Sizes and paddings do not change.
- **Modifiers that take the fill of `.ms-btn`**: `.ms-primary` (2480) and `.ms-add-agent` (2516) become `border-color: transparent;` (and `.ms-add-agent` keeps `color: var(--app-text)`); they are not in `QUIET_PILLS`.
- **The answer tile's edge**: `.opt-pill` (508, 1723) reads the token; here its edge becomes `transparent` and nothing else; Task 8 gives it its fill.
- **Quiet text** (`QUIET_TEXT`): `.header-toggle` (918), `.relay-btn` (925 and the group at 1554; the later `.relay-btn { margin-left: 0; }` at 1568 sets neither), `.queue-tools-toggle` (1545; the later rule at 3897 already says `border-color: transparent`), `.triage-hold-show` (1553), and `.show-more` (636, 1754: its dashed edge and `--app-border` go; ink2 words stay). Each: `border-color: transparent`, `background: transparent`. `.triage-btn`'s own rule (1569) keeps its ink (Task 4). `.header-toggle.active` stays ink words on the inset (`test/look-ink.test.ts:129`). Their hovers are Task 6's.
- **The chip hover** `.card-links .src-chip:hover` (1679): `border-color: var(--app-edge)` (a chip keeps an edge, `test/dom/hub-file-chip-css.test.ts:35-48`).
- **The code block's Copy** (`.structured-code-copy`, 855, the depth plan's hand-on; `--app-edge` edge on the card fill today): `border: 1px solid transparent; border-radius: var(--radius-pill);`, the card fill kept, because the code block is an inset (819); a new rule directly after `:is(.relay-card, .mission-node) .structured-code` (1984), where the block itself takes the card fill, gives it `background: var(--app-quiet);`. Its hover (867) takes `--app-quiet-hover`.

The hovers of quiet pills that have one today take `border-color: transparent; background: var(--app-quiet-hover); color: var(--app-text);`: `.relay-open:hover` (425), `.mission-node-open:hover` (459), `.mission-detail-board:hover` (502), the button selectors of the soft hover group (1654; Task 8 takes its two tile selectors out), the shared hover group (1730; Task 8 takes `.opt-pill:hover` out), `.updates-actions button:hover` (1929), `.updates-actions .updates-review.updates-secondary:hover` (1952), `.keyboard-tools button:hover, .keyboard-panel button:hover` (2866), `.guide-button:hover` (3089), `.guide-close:hover` (3101), `.disposition-btn:hover` (525, background only), `.show-more:hover` (649: `opacity: .9` and its edge go; `color: var(--app-text)`), and the narrow `.closed-project-reopen:hover, .closed-project-reopen:focus-visible` (3281). Quiet pills with no hover rule today get none (ruling 18). The pressed Show keys button (`.keyboard-tools button[aria-pressed="true"]`, 2868) keeps its ink edge, the one mark of its state.

On an inset ground (ruling 3) a quiet pill takes the card fill, because in dark the quiet fill equals the inset. The inset rule's selector, one line, exactly: `.relay-card .relay-open, .mission-node .mission-node-open, .sp-ask .reply-row button:not(.handled-btn), .sp-ask-actions button, :is(.sp-appr, .mac-approval) .dash-focus-go:not(.rec), .sp-actions .launch-action, :is(.rs-confirm, .rs-made, .connect-confirm) button:not(.connect-primary), .ms-review .ms-card :is(.ms-btn, .ms-primary)`, body `background: var(--app-surface);`. Its hover partner: the same list with `:hover` on each selector, except `.sp-actions .launch-action:not(.danger):hover` and `:is(.rs-confirm, .rs-made, .connect-confirm) button:not(.connect-primary, .connect-danger):hover`, body `background: var(--app-quiet-hover);` (destructive buttons keep the card fill on hover, Task 6). The insets, from `grep -n "background: var(--app-inset)" public/style.css`: `.relay-card, .mission-node, .mission-root-card` (1981), `.sp-actions` (2180), `.sp-appr` (2190), `.sp-resume` (2219; it holds the fields of Task 1 and a main pill), `.sp-ask` (2244), `.ms-review .ms-card` (2519), `.rs-confirm, .rs-made` (3082), `.connect-confirm` (3753), `.mac-approval` (4211). `.sp-option.rec` keeps its ink edge on the inset (`test/look-ink.test.ts:129`).

Per theme: quiet pill ink 12.80 / 12.71, hover 11.85 / 11.69, ink2 words 5.81 / 6.92; the quiet fill is 1.35 / 1.21 to 1 from the card (a fill step, not a mark); on an inset the card-fill pill reads 17.22 / 15.41. Focus, disabled (C9; `MSG_SEND` moves in place under C11) and press states stay. A guest sees the same pills, never `.archive-stalled` or `.closed-project-reopen`. The narrow block's `.nrow-card-close` and `.closed-project-reopen` take the same pill.

S25: `test/look-shape.test.ts`'s test becomes `it('a secondary button draws no visible outline, and no rule reads the outline token', ...)`: for `.secondary-btn`, `.opt-pill`, `.copy-btn` and `.updates-actions button`, the first rule matches `/border(?:-color)?:[^;]*transparent/`; and `expect(css).not.toMatch(/--app-outline\b/)`. `test/guide-sheet-css.test.ts:81` becomes `/\.secondary-btn\s*\{[^}]*border:\s*1px solid transparent;[^}]*background:\s*var\(--app-quiet\);/`. `test/dom/agent-setup-screens.test.ts:197` becomes `/\.ms-add-agent \{ border-color: transparent; color: var\(--app-text\); \}/` and its comment says the fill is `.ms-btn`'s. `test/look-corners.test.ts:73-74`: the `.opt-pill` body becomes `'border-color: transparent; border-radius: var(--radius-tile); background: var(--app-surface); color: var(--app-text);'` (Task 8 changes it again); the group's body becomes `'border-color: transparent;\n  border-radius: var(--radius-pill);\n  background: var(--app-quiet);\n  color: var(--app-text);'`.

**Interfaces:**
- Consumes: Tasks 1 and 4 (`declOf`, `MAIN_PILLS`).
- Produces: `const QUIET_PILLS: readonly string[]`, `const QUIET_TEXT: readonly string[]` and `const INSET_QUIET: string` (the inset rule's selector) in `test/look-controls.test.ts`; `--app-outline` read nowhere.

- [ ] **Step 1: Write the failing tests.**

```ts
describe('quiet buttons, and the outline token gone (S24, S25, K7)', () => {
  it('reads --app-outline nowhere in the app, and the token is gone', () => {
    expect(css).not.toMatch(/--app-outline\b/)
    expect(readLookFile().tokens).not.toHaveProperty('cellOutline')
  })
  it.each(QUIET_PILLS)('%s is a quiet pill with no visible edge', (selector) => {
    expect(declOf(selector, 'border-color')).toBe('transparent')
    expect(declOf(selector, 'background')).toBe('var(--app-quiet)')
  })
  it.each(QUIET_TEXT)('%s is a quiet text button', (selector) => {
    expect(declOf(selector, 'border-color')).toBe('transparent')
    expect(declOf(selector, 'background')).toBe('transparent')
  })
  it('lets .ms-btn carry the fill of its two modifiers', () => {
    expect(rule(flat, '.ms-primary')).toBe('border-color: transparent;')
    expect(rule(flat, '.ms-add-agent')).toBe('border-color: transparent; color: var(--app-text);')
  })
  it('fills a quiet pill on an inset with the card, before the ask slice, and steps it on hover', () => {
    expect(rule(flat, INSET_QUIET)).toBe('background: var(--app-surface);')
    expect(css.indexOf(`${INSET_QUIET} {`)).toBeLessThan(SLICE)
    expect(allRules(css).find((r) => r.selector.startsWith('.relay-card .relay-open:hover'))?.body).toBe('background: var(--app-quiet-hover);')
  })
  it('draws the code block\'s Copy as a pill on the card fill, quiet where the block itself is the card fill', () => {
    expect(declOf('.structured-code-copy', 'border-color')).toBe('transparent')
    expect(declOf('.structured-code-copy', 'background')).toBe('var(--app-surface)')
    expect(rule(flat, ':is(.relay-card, .mission-node) .structured-code-copy')).toBe('background: var(--app-quiet);')
  })
})
```

`readLookFile` joins the import. The existing pins change as written above; `BORDER_STRONG_LEFT` becomes 10.

- [ ] **Step 2: Run** `npx vitest run test/look-controls.test.ts test/look-shape.test.ts test/look-tokens.test.ts test/look-corners.test.ts test/look-depth.test.ts test/guide-sheet-css.test.ts test/dom/agent-setup-screens.test.ts test/dom/ux-ask.test.ts --maxWorkers=2 > "$TMPDIR/ctl-t5.txt" 2>&1`. Expected: FAIL on the new tests and the changed pins only.
- [ ] **Step 3: Implement** the kinds, the hovers, the inset rule and its partner, and the deletions. `docs/` and `DESIGN.md` are not touched (`look/1-docs` owns `DESIGN.md:42`).
- [ ] **Step 4: Run** Step 2's command (`test/dom/ux-ask.test.ts:56` proves the inset rule sits before the slice), then `npx vitest run test/theme.test.ts test/look-landing.test.ts test/look-stray.test.ts test/look-ink.test.ts test/look-green.test.ts test/editorial-shell.test.ts test/dom/settings-remote.test.ts test/dom/hub-file-chip-css.test.ts test/dom/css-cascade.test.ts test/electron-updates.test.ts test/press-style.test.ts test/dom/guest-controls.test.ts --maxWorkers=2 > "$TMPDIR/ctl-t5-more.txt" 2>&1`, then `npm run typecheck > "$TMPDIR/ctl-t5-tsc.txt" 2>&1`. Expected: PASS (`test/dom/settings-remote.test.ts:1540-1544` reads `^1px solid` and weight 400 on `.remote-name-save`, which hold; `test/theme.test.ts:318-325` reads only rules that use the token, now none).
- [ ] **Step 5: Commit** `look: quiet buttons lose their outline and the outline token goes`.

---

### Task 6: Hover edges, destructive buttons, Home's card actions and the empty Send

Carries out step 20, T20.2: S28, K43 (the hover edges); rulings 5, 7 and 15 below.

**Files:**
- Modify `public/style.css`: the hover rules `.sidebar-collapse:hover` (1096), `.project-disclosure-toggle:hover` (1125), `.queue-tools-toggle:hover, .queue-tools-toggle[aria-expanded="true"]` (1546), `.header-toggle:hover, .relay-btn:hover` (1564), `.card-links .src-chip.hub-file-plain:hover` (1703), `.plans-view-toggle:hover, .plans-view-toggle[aria-expanded="true"]` (3912); the destructive rules `.disposition-btn.decline` (526), `.actions button.confirm` (597), `.sp-actions .launch-action.danger` (2182), `.relay-settings button.connect-danger` (3071), `.connect-settings button.connect-danger` (3745), `.archive-stalled.confirm` (3996); Home's card actions (3817 to 3819); the empty Send (3861); one new hover rule directly after the shared hover group (1730).
- Modify `test/look-depth.test.ts:110` (10 becomes 4).
- Regenerate the red allow tables (Step 4).
- Test: `test/look-controls.test.ts`.

What changes:

- Hover edges (K43): the quiet text hovers (1546, 1564, 3912) and `.project-disclosure-toggle:hover` become `background: var(--app-inset); color: var(--app-text);` with no edge (hover inset 15.39 / 12.71 with ink words); `.sidebar-collapse:hover` keeps `--app-rail-hover` and loses its edge; the plain file chip's hover takes `border-color: var(--app-edge)` (the plain chip stays dashed).
- Destructive (S28): each of the six rest rules is `border-color: transparent; color: var(--app-danger);` on its quiet pill. The new hover rule, on one line, is exactly `.disposition-btn.decline:hover, .actions button.confirm:hover, .sp-actions .launch-action.danger:hover, .relay-settings button.connect-danger:hover, .connect-settings button.connect-danger:hover, .archive-stalled.confirm:hover { border-color: var(--app-danger); color: var(--app-danger); }`: it sets no fill, so a destructive pill keeps the quiet fill on the card and the card fill on an inset (Task 5's hover partner leaves them out). Red words: light 5.56 on the quiet fill, 7.48 on the card; dark 4.57 on the quiet fill, 5.54 on the card. Dark red on the quiet hover (#303030) would be 4.20, so no destructive hover takes it.
- Home's card actions (3817 to 3819, in the ask slice): 3817 becomes `:is(.lb-card > .card, .nrow-card-compose) > .actions button:not(.confirm)` (quiet text, ink2 words; today it also greys a confirming Dismiss); 3818 (`...:has(> .disposition-menu) button`, a hand-off's Acknowledge beside its menu) becomes a quiet pill, `border-color: transparent; background: var(--app-quiet); color: var(--app-text);`; 3819 becomes `:is(.lb-card > .card, .nrow-card-compose) > .actions button:not(.confirm):hover { border-color: transparent; background: var(--app-inset); color: var(--app-text); }`. A confirming button there is then red at rest and on hover by 597 and the new hover rule.
- The empty Send (3861, `:is(.card, .lb-row-card, .row-panel, .nrow-card-compose) .reply-row > .reply-input:placeholder-shown ~ button:not(.handled-btn)`): `opacity: .6` becomes `color: var(--app-muted);` (ink2 on the quiet fill: 5.81 / 6.92). Opacity .6 on the quiet fill gives 3.81 in light, a new finding.

**Interfaces:**
- Consumes: Task 5's `QUIET_PILLS`.
- Produces: `const DESTRUCTIVE: readonly string[]` (the six rest selectors) and `const DESTRUCTIVE_HOVER: string` (the new rule's selector) in `test/look-controls.test.ts`.

- [ ] **Step 1: Write the failing tests.**

```ts
describe('hovers, destructive buttons and the empty Send (S28, K43)', () => {
  it.each(DESTRUCTIVE)('keeps red words on a destructive button\'s hover and changes only its edge: %s', (selector) => {
    expect(rule(flat, selector)).toBe('border-color: transparent; color: var(--app-danger);')
    expect(DESTRUCTIVE_HOVER.split(', ')).toContain(`${selector}:hover`)
  })
  it('draws the destructive hover after the shared hover group', () => {
    expect(rule(flat, DESTRUCTIVE_HOVER)).toBe('border-color: var(--app-danger); color: var(--app-danger);')
    expect(flat.indexOf(`${DESTRUCTIVE_HOVER} {`)).toBeGreaterThan(flat.indexOf('.reply-row button:hover, .compare-toggle:hover'))
  })
  it('leaves a confirming button red on Home\'s card', () => {
    expect(rule(flat, ':is(.lb-card > .card, .nrow-card-compose) > .actions button:not(.confirm)')).toBe('border-color: transparent; background: transparent; color: var(--app-muted);')
    expect(rule(flat, ':is(.lb-card > .card, .nrow-card-compose) > .actions button:not(.confirm):hover')).toBe('border-color: transparent; background: var(--app-inset); color: var(--app-text);')
  })
  it.each(['.queue-tools-toggle:hover, .queue-tools-toggle[aria-expanded="true"]', '.header-toggle:hover, .relay-btn:hover', '.plans-view-toggle:hover, .plans-view-toggle[aria-expanded="true"]', '.project-disclosure-toggle:hover'])('%s hovers to the inset with ink words and no edge', (selector) => {
    expect(rule(flat, selector)).toBe('background: var(--app-inset); color: var(--app-text);')
  })
  it('dims the empty Send by ink2 words, not opacity', () => {
    expect(rule(flat, ':is(.card, .lb-row-card, .row-panel, .nrow-card-compose) .reply-row > .reply-input:placeholder-shown ~ button:not(.handled-btn)')).toBe('color: var(--app-muted);')
  })
})
```

`BORDER_STRONG_LEFT` becomes 4.

- [ ] **Step 2: Run** `npx vitest run test/look-controls.test.ts test/look-depth.test.ts --maxWorkers=2 > "$TMPDIR/ctl-t6.txt" 2>&1`. Expected: FAIL on the new tests and `keeps N border-strong uses` only.
- [ ] **Step 3: Implement** the changes.
- [ ] **Step 4: Regenerate and run.** `LOOK_ALLOW_WRITE=1 npx vitest run test/look-green.test.ts -t "allow tables" > "$TMPDIR/ctl-t6-allow.txt" 2>&1`, then `git diff --stat scripts/look-proof/cases`, then Step 2's command and `npx vitest run test/look-green.test.ts test/look-ink.test.ts test/dom/hub-file-chip-css.test.ts test/dom/ux-ask.test.ts test/dom/action-dispositions.test.ts --maxWorkers=2 > "$TMPDIR/ctl-t6-more.txt" 2>&1`. Expected: PASS; the diff names only allow tables whose red readers moved.
- [ ] **Step 5: Commit** `look: hovers change fills, destructive buttons keep red words` with the regenerated tables.

---

### Task 7: Step 20's proof run, with hover steps

Carries out step 20's proof; P13, P20, P21, C11; ruling 8 below.

**Files:** Modify `scripts/look-proof/cases/home-today.json`, `scripts/look-proof/cases/look-sheets.json` and their pins in `test/look-proof-cases.test.ts` (Step 1); `test/look-proof-live.test.ts`, `scripts/look-proof/README.md` and `design/one-at-a-time/tests-by-surface.md` only as the run shows.

**Interfaces:** as Task 3.

Case changes (a case change never removes a check; every new state measures `contrast` only, as the hover states do; every new step runs in all three views, because a guest keeps the tiles, the reply field, Send and the More menu with Decline):

- `home-today`, after the existing `"more"` measure and before the press that closes More: `{"do": "hover", "selector": "#needsYouList .nrow.nrow-row .nrow-card .disposition-btn.decline"}`, `{"do": "picture", "name": "decline-hover"}`, `{"do": "measure", "scope": "#needsYouList .nrow.nrow-row .nrow-card details.disposition-menu", "checks": ["contrast"]}`. After the existing `"hover"` measure: `{"do": "hover", "selector": "#needsYouList .nrow.nrow-row .nrow-card .reply-row > button[data-press-control=\"send\"]"}`, `{"do": "picture", "name": "send-hover"}`, `{"do": "measure", "scope": "#needsYouList .nrow.nrow-row .nrow-card .reply-row", "checks": ["contrast"]}`.
- `look-sheets`, after the `"settings"` measure: `{"do": "hover", "selector": "#setup [data-guide]"}`, `{"do": "picture", "name": "guide-hover"}`, `{"do": "measure", "scope": "#setup [data-guide]", "checks": ["contrast"]}`; after the `"keys"` measure: `{"do": "hover", "selector": "#keyboardHintsFromHelp"}`, `{"do": "picture", "name": "keys-hover"}`, `{"do": "measure", "scope": "#keyboardbox", "checks": ["contrast"]}`.

`test/look-proof-cases.test.ts` pins these lists exactly; change them to:
- `:838-845` (home-today after `answered`): `'press', 'press', 'see', 'picture details', 'measure', 'press', 'count', 'press', 'key', 'see', 'picture more', 'measure', 'hover', 'picture decline-hover', 'measure', 'press', 'count', 'hover', 'picture hover', 'measure', 'hover', 'picture send-hover', 'measure'`.
- `:870-875`: the hovers are the Decline, plain answer and Send hovers above, in that order, and `steps.at(-1)` is the Send measure. Rename the test `hovers Decline, a plain answer and Send, and measures their contrast`.
- `:1187-1205`: the presses are unchanged; the pictures become `['settings', 'guide-hover', 'guide', 'keys', 'keys-hover', 'search']`.
- `:1207-1215`: the scopes become `['#setup, #topbar .page-heading, #gear', '#setup [data-guide]', '#guideSheet', '#keyboardbox', '#keyboardbox', '#search, #searchResults']`.

A new state that receives a line an existing state of the same case already lists for the same element and cause (a line an earlier step still owns) is not a new finding: stop and report it to the coordinator with the line, rather than adding it.

Cases: `home-today` and `look-sheets`. Kinds this step owns: none. Expected to leave: nothing; expected to move in place (C11): none in these cases. Every new state's id is the case's combination id with its own state name in the line, so a line it would receive is named by its state.

- [ ] **Step 1: Edit the two cases and their pins**, then `npx vitest run test/look-proof-cases.test.ts > "$TMPDIR/ctl-p20-cases.txt" 2>&1`. Expected: PASS.
- [ ] **Step 2: Picture the cases**, as Task 3 Step 2, files `"$TMPDIR/ctl-p20-<case>.txt"`. Check: the quiet pills in both themes, Decline's red edge on hover, Send's hover fill, the guide button's hover.
- [ ] **Step 3: Live run, per case**, as Task 3 Step 3. Expected: PASS.
- [ ] **Step 4: Record only lines the run shows gone**, as Task 3 Step 4.
- [ ] **Step 5: Run** `npx vitest run test/look-proof-live.test.ts > "$TMPDIR/ctl-p20-fast.txt" 2>&1`, then `npx vitest run test/look-green.test.ts -t "allow tables" > "$TMPDIR/ctl-p20-allow.txt" 2>&1`. Expected: PASS.
- [ ] **Step 6: Surfaces**, as Task 3 Step 6.
- [ ] **Step 7: Commit** `look: step 20's proof run, with hover steps`.

---

### Task 8: Answer tiles and the recommended word

Carries out step 21: S26 (tiles), S40 (light answer tiles lose their hairline), S41 with C16; rulings 9 and 15 below.

**Files:**
- Modify `public/style.css`: `.opt-pill` (508, 1723), `.opt-pill:hover` (509, deleted; the new hover rules `.opt-pill:not(.rec):hover` and `.opt-pill.rec:hover` go directly after 1731), `.opt-pill.rec` (510, 1731), `.rec-tag` (511), `.nrow-card-compose .opt-pill` (1651), `.nrow-card-compose .opt-pill.rec` (1652, deleted), the soft hover group (1654: `.nrow-card-compose .opt-pill:not(.rec):hover` and `:is(.lb-card, .lb-row-card, .row-panel) .opt-pill:not(.rec):hover` leave it), the shared hover group (1730: `.opt-pill:hover` leaves it), `:is(.lb-card, .lb-row-card, .row-panel) .opt-pill` (3869) and `... .opt-pill.rec` (3870), both deleted, `:is(.nrow-card-compose, .lb-card, .lb-row-card, .row-panel) .opt-pill.rec .rec-tag` (3871), `.sp-ask .rec-star` (2255, deleted).
- Modify `public/app.js:13339-13346` (`optionPillHtml` and its comment).
- Modify `test/look-corners.test.ts:73`, `test/look-ink.test.ts:206-208`, `test/dom/agents-asks.test.ts:134`, `test/dom/agents-home.test.ts:161`.
- Test: `test/look-controls.test.ts`.

The tiles, each in one rule (`.opt-pill` at 1723 and `.opt-pill.rec` at 1731); the earlier and scoped rules lose their fill, ink edge and word colour declarations so nothing reads two values; 508 keeps the 1 px transparent border Task 5 gave it (the S25 pin reads the first rule):

| State | Plain tile (`.opt-pill`) | Recommended tile (`.opt-pill.rec`) |
|---|---|---|
| Rest | `--app-tile`, `border-color: transparent` | `--app-tile-rec`, `border-color: transparent`, `box-shadow: var(--app-tile-rec-shadow)` |
| Hover | `--app-tile-hover`, `border-color: var(--app-tile-edge)` | `--app-tile-rec-hover`, `border-color: var(--app-tile-rec-edge)` |
| Words | `--app-text`, 600 (1651's weight moves to the base) | `--app-text`, 600 |

Per theme: plain #f2f2f2 / #2a2a2a with ink 15.39 / 12.71; hover #ebebeb / #303030 with ink 14.45 / 11.69, edge #c4c4c4 / #444444; recommended #ffffff / #3a3a3a with ink 17.22 / 10.07, hover #fafafa / #404040 with ink 16.50 / 9.18. In light the recommended tile is white on the white card, drawn by its 7% ring and drop shadow; in dark it is one grey step above the plain tile (the cost S26 names). Tiles on an inset (the session panel's asks) and in a waiting plan step take the step greys in Task 11.

The recommended word (S41, C16): `.rec-tag` is `font-size: var(--fs-meta); color: var(--app-muted); margin-left: var(--sp-1);` with no `text-transform` and no `letter-spacing`; `:is(.nrow-card-compose, .lb-card, .lb-row-card, .row-panel) .opt-pill.rec .rec-tag` becomes `color: var(--app-muted);` (ink2 on #ffffff / #3a3a3a: 7.81 / 5.49; on the hover #fafafa / #404040: 7.49 / 5.00). It stays ink2 on a hovered tile (ruling 15). The star goes (spec 3.4, "no star, no badge"): `optionPillHtml(option, surface)` returns, for a recommended option on the compact surface, `` `${esc(option.label)}<span class="rec-tag visually-hidden">recommended</span>` ``; its comment says the word stays for assistive technology. If the 13 px word is cut in a tile, the tile gets the room (C16).

Pressed and busy: the press states stay (`button[data-press="sent"]` draws an ink edge on the card fill; `test/press-style.test.ts` pins it). Focused: today's focus rule. Guest: a guest keeps the answer tiles (`test/dom/guest-controls.test.ts:103`) and sees the same. Narrow: the 1279 px block's `.nrow-card-compose .opt-pill` (3701) keeps its width and 44 px. Fit: no height or padding changes in this task.

**Interfaces:**
- Consumes: Task 5's transparent tile edge and the button group without `.opt-pill`.
- Produces: `optionPillHtml(option: { label: string; recommended?: boolean }, surface?: unknown): string` with no star; `.opt-pill` and `.opt-pill.rec` as the tile rules Task 11 overrides.

- [ ] **Step 1: Write the failing tests.**

```ts
describe('answer tiles (S26, S41)', () => {
  it('draws the plain tile and the recommended tile with no hairline at rest', () => {
    expect(rule(flat, '.opt-pill')).toBe('border-color: transparent; border-radius: var(--radius-tile); background: var(--app-tile); color: var(--app-text); font-weight: 600;')
    expect(rule(flat, '.opt-pill.rec')).toBe('border-color: transparent; background: var(--app-tile-rec); box-shadow: var(--app-tile-rec-shadow); color: var(--app-text); font-weight: 600;')
  })
  it('turns a tile one grey step up with its edge on hover', () => {
    expect(rule(flat, '.opt-pill:not(.rec):hover')).toBe('border-color: var(--app-tile-edge); background: var(--app-tile-hover);')
    expect(rule(flat, '.opt-pill.rec:hover')).toBe('border-color: var(--app-tile-rec-edge); background: var(--app-tile-rec-hover);')
  })
  it('fills no answer tile with ink, the inset or the card any more', () => {
    for (const r of allRules(css).filter((r) => /\.opt-pill/.test(r.selector) && !/data-press/.test(r.selector))) {
      expect(r.body, r.selector).not.toMatch(/background: var\(--app-(?:text|inset|surface)\)/)
    }
  })
  it('writes the recommended word as plain ink2 meta', () => {
    expect(rule(flat, '.rec-tag')).toBe('font-size: var(--fs-meta); color: var(--app-muted); margin-left: var(--sp-1);')
  })
})
```

In `test/look-corners.test.ts:73`, the expected `.opt-pill` body becomes the first body above. In `test/look-ink.test.ts:207`, `toBe('color: inherit;')` becomes `toBe('color: var(--app-muted);')` and the test at 206 is renamed `keeps the recommended word ink2 on the recommended tile`. In `test/dom/agents-asks.test.ts:134`, the line becomes `expect(block(choice)?.querySelector('.opt-pill .rec-star')).toBeNull()` and `expect(block(choice)?.querySelector('.opt-pill .rec-tag.visually-hidden')?.textContent).toBe('recommended')`. In `test/dom/agents-home.test.ts:161`, `'★Approverecommended'` becomes `'Approverecommended'`.

- [ ] **Step 2: Run** `npx vitest run test/look-controls.test.ts test/look-corners.test.ts test/look-ink.test.ts test/dom/agents-asks.test.ts test/dom/agents-home.test.ts --maxWorkers=2 > "$TMPDIR/ctl-t8.txt" 2>&1`. Expected: FAIL on the new tests and the four changed pins only.
- [ ] **Step 3: Implement** the tile rules, the word and `optionPillHtml`.
- [ ] **Step 4: Run** Step 2's command, then `npx vitest run test/look-type.test.ts test/look-shape.test.ts test/dom/ux-ask.test.ts test/dom/ux-plans.test.ts test/editorial-shell.test.ts test/press-style.test.ts test/dom/guest-controls.test.ts --maxWorkers=2 > "$TMPDIR/ctl-t8-more.txt" 2>&1`. Expected: PASS (`test/look-type.test.ts:26` reads `.rec-tag` at meta; `test/dom/ux-plans.test.ts:1496-1498` read the grid rules, unchanged).
- [ ] **Step 5: Commit** `look: answer tiles take the tile greys, and the star goes`.

---

### Task 9: Key caps: answer caps always on an ask, hint caps

Carries out step 21: S26 (cap material) as changed by C2, S27, K43 (the keyboard caps); rulings 10 and 19 below.

**Files:**
- Modify `public/style.css`: `[data-shortcut]::after, .keyboard-panel kbd` (2822), `.key-hint` (2924), `.floating-search-key` (1515), `.lb-shortcuts kbd` (386), `:root:not(.keys-shown) [data-shortcut]::after` (3852); three new rules directly after `.opt-pill[data-shortcut]::after` (2847): the answer cap's size, its material, and the recommended material; one new rule for the cap inside an ink button.
- Modify `test/dom/ux-ask.test.ts:537` and `test/look-depth.test.ts:110` (4 becomes 2) and `:143`.
- Test: `test/look-controls.test.ts`.

What changes:

- Hint caps (S27): the four hint rules take `background: var(--app-hint); box-shadow: var(--app-hint-shadow); color: var(--app-hint-ink); border-color: transparent;`, weight 500 at `--fs-small` (in each rule's `font` shorthand, the family as today), and keep `--radius-hint`. `.key-hint` (the `F` overlay badges, placed over controls by `public/key-hints.js:328-331`) takes `background: var(--app-hint), var(--app-inset);` instead, an opaque base under the translucent dark hint: over an ink pill or a recommended tile the bare dark hint would read about 1.39; over the inset it reads 5.93. `.key-hint` gets the hint shadow and leaves `test/look-depth.test.ts:143`'s no-shadow table, leaving `['.project-disclosure-toggle']`. `.key-hint.is-dim` stays.
- The answer cap's size (spec 3.4): `ANSWER_CAP_SIZE = ':is(.card, .lb-row-card, .row-panel, .nrow-card-compose) .opt-pill[data-shortcut]::after'` with `box-sizing: border-box; width: 34px; height: 34px; padding: 0; border: 1px solid transparent; border-radius: var(--radius-key); font-size: var(--fs-title); font-weight: 700; grid-row: 1 / span 2; align-self: center;`. A pseudo-element is not reached by `* { box-sizing: border-box }` (291), and the base cap rule (2822) gives it `padding: 1px var(--sp-1)`, a 1 px edge and a 2 px bottom edge, so without these four declarations the cap renders about 44 by 39. The digit is 17 (`--fs-title`), never a literal size. The tile grows 4 px: `:is(.card, .lb-row-card, .row-panel, .nrow-card-compose) .opt-pill[data-shortcut]` takes `min-height: 48px; padding-block: var(--sp-6px);` (6 + 34 + 6 + 2 px of edge = 48).
- The answer cap's material, on every ask including the session panel's (whose tiles get digits when its ask is the keyboard's action scope, `keyboardActionScope`, app.js 13981): `ANSWER_CAP = ':is(.card, .lb-row-card, .row-panel, .nrow-card-compose, .sp-ask) .opt-pill[data-shortcut]::after'` with `background: var(--app-key); box-shadow: var(--app-key-shadow); color: var(--app-text);`, and the same selector with `.opt-pill.rec[` with `background: var(--app-key-rec); box-shadow: var(--app-key-rec-shadow); color: var(--app-key-rec-ink);`. The session panel's caps keep the hint size, because its tiles are compact chips at 13 px (ruling 19). These rules name `.sp-ask`, so they sit at 2847, before the ask slice.
- C2: the hide rule becomes `:root:not(.keys-shown) [data-shortcut]:not(.opt-pill)::after { display: none; }`. Caps exist only on the first four tiles of the action scope (`public/keyboard-ui.js`, `getActionScope`), so a list of asks shows none.
- A hint cap inside an ink button (`.triage-btn[data-shortcut]::after`, the one ink button that carries a cap): `background: var(--app-hint), var(--app-inset);`. Spec 3.4 keeps hint caps out of buttons; this is the one exception today's markup has (ruling 10).

Contrast at the weakest stop (P4, P21): plain answer cap light 14.99, dark 6.60 on a plain tile and 5.72 on a step hover; recommended cap 8.86 / 13.43; hint cap light 6.98, dark 5.93 over the quiet fill or inset and 5.48 on the quiet hover.

Fit: four 48 px tiles add 16 px to Home's open card and the deck card (both scroll) and Plans' row panel. The sent tick (3035, 37.5 px from the right padding) stays 3.5 px clear of the cap. A guest sees the caps. Narrow: the 48 px rule outranks 3701's 44.

**Interfaces:**
- Consumes: Task 8's tiles.
- Produces: `const ANSWER_CAP_SIZE` and `const ANSWER_CAP` (above) in `test/look-controls.test.ts`.

- [ ] **Step 1: Write the failing tests.**

```ts
describe('key caps (S26 changed by C2, S27)', () => {
  it('shows the answer caps always and every other cap only while keys are shown', () => {
    expect(rule(flat, ':root:not(.keys-shown) [data-shortcut]:not(.opt-pill)::after')).toBe('display: none;')
    expect(rule(flat, ':root:not(.keys-shown) [data-shortcut]::after')).toBe('')
  })
  it('draws the answer cap at 34 px, border box, no padding, radius 11, digit 17 / 700', () => {
    expect(rule(flat, ANSWER_CAP_SIZE)).toBe('box-sizing: border-box; width: 34px; height: 34px; padding: 0; border: 1px solid transparent; border-radius: var(--radius-key); font-size: var(--fs-title); font-weight: 700; grid-row: 1 / span 2; align-self: center;')
  })
  it('gives the session panel\'s caps the answer material, plain and recommended', () => {
    expect(rule(flat, ANSWER_CAP)).toBe('background: var(--app-key); box-shadow: var(--app-key-shadow); color: var(--app-text);')
    expect(rule(flat, ANSWER_CAP.replace('.opt-pill[', '.opt-pill.rec['))).toBe('background: var(--app-key-rec); box-shadow: var(--app-key-rec-shadow); color: var(--app-key-rec-ink);')
    expect(css.indexOf(`${ANSWER_CAP} {`)).toBeLessThan(SLICE)
  })
  it('grows a tile with a cap by 4 px', () => {
    expect(rule(flat, ':is(.card, .lb-row-card, .row-panel, .nrow-card-compose) .opt-pill[data-shortcut]')).toBe('min-height: 48px; padding-block: var(--sp-6px);')
  })
  it.each(['[data-shortcut]::after, .keyboard-panel kbd', '.key-hint', '.floating-search-key', '.lb-shortcuts kbd'])('%s takes the hint material at 12 / 500', (selector) => {
    const body = rule(flat, selector)
    expect(body).toMatch(/background: var\(--app-hint\)(?:, var\(--app-inset\))?;/)
    expect(body).toContain('color: var(--app-hint-ink);')
    expect(body).toMatch(/font: 500 var\(--fs-small\)|font-size: var\(--fs-small\);[^}]*font-weight: 500;/)
  })
  it('lays a hint cap over an ink button or a recommended tile on the inset', () => {
    expect(rule(flat, '.key-hint')).toContain('background: var(--app-hint), var(--app-inset);')
    expect(rule(flat, '.triage-btn[data-shortcut]::after')).toBe('background: var(--app-hint), var(--app-inset);')
  })
})
```

In `test/dom/ux-ask.test.ts:537`, the selector becomes `':root:not(.keys-shown) [data-shortcut]:not(.opt-pill)::after'`; the test's title says the answer caps show at rest and every other cap only while Show keys is on. `test/look-depth.test.ts`: `BORDER_STRONG_LEFT` becomes 2 and `.key-hint` leaves the no-shadow table.

- [ ] **Step 2: Run** `npx vitest run test/look-controls.test.ts test/look-depth.test.ts test/dom/ux-ask.test.ts --maxWorkers=2 > "$TMPDIR/ctl-t9.txt" 2>&1`. Expected: FAIL on the new tests and the changed pins only.
- [ ] **Step 3: Implement** the changes.
- [ ] **Step 4: Run** Step 2's command, then `npx vitest run test/look-shape.test.ts test/look-corners.test.ts test/dom/ux-ask-keys.test.ts test/dom/keyboard-first.test.ts test/key-hints.test.ts test/dom/ux-plans.test.ts test/press-style.test.ts --maxWorkers=2 > "$TMPDIR/ctl-t9-more.txt" 2>&1`. Expected: PASS (`SMALL_TYPE` already lists the four hint rules at `--fs-small`; the corners table at `test/look-corners.test.ts:108` reads the hint corner on them).
- [ ] **Step 5: Commit** `look: answer key caps always show on an ask, and hint caps take the hint material`.

---

### Task 10: Counts, every sidebar count visible, and Settings' segmented control

Carries out step 21: S14 (the asks counts as count pills at 12, from the type plan), the coordinator's final-gate item (the sidebar count must show on a current tile and on any other), S29, and the corners plan's `.settings-segmented` corner; rulings 11 and 12 below.

**Files:**
- Modify `public/style.css`: `.queue-count` (1543), `.sp-approval-count` (2188), `.sp-asks-count` (2242), `.plan-section-count` (3919); three new rules (below); `.settings-segmented` (1849), `.settings-segment + .settings-segment` (1851), `.settings-segment:hover span` (1854), `.settings-segment input:checked + span` (1855).
- Modify `test/look-shape.test.ts:83-96` (`SMALL_TYPE` gains four rows), `test/look-ink.test.ts:129` (`.settings-segment input:checked + span` leaves the inset table).
- Test: `test/look-controls.test.ts`.

What changes:

- The asks counts (`.queue-count`, `.sp-approval-count`, `.sp-asks-count`, `.plan-section-count`) take `font-size: var(--fs-small)` and join `SMALL_TYPE` as `'count pill'`. Their pink fill and words stay (`test/look-ink.test.ts:80`). `.queue-count` drops from 14 to 12 in the queue head, whose height is set by its 17 px title; `.sp-approval-count` and `.sp-asks-count` inherit 13 today, so they shrink 1 px.
- Every sidebar count's ground. The grey count (#ffffff / #2d2d2d) is visible on the page fill, but the project list `#rail` (1181) and the current tile are white in light, the narrow menu's toggle (1108) is the card fill, and a hovered tile is #2d2d2d in dark. Three new rules give the count the page fill there: `.tab:is(:hover, [aria-selected="true"]) .tab-count { background: var(--app-bg); }` before `.tab[data-tab="dashboard"] .tab-count` (1180), so the Home badge keeps its pink; `#rail .rail-badge:not(.escalated) { background: var(--app-bg); }` after `.rail-badge.escalated` (1217), which also covers the closed fold (722), the narrow menu (3498) and the collapsed corner counts (1263); `.project-disclosure-toggle .project-disclosure-count { background: var(--app-bg); }` after 1140. The base rules keep `--app-count` (`test/look-depth.test.ts:82`, `test/look-ink.test.ts:92`). Result: light 1.15 to 1 at rest and current, 1.07 on hover; dark 1.17 to 1.38; ink2 words 6.80 / 9.55.
- Settings' segmented control (S29): `.settings-segmented` takes `border: 1px solid transparent; background: var(--app-inset);` and keeps its 12 px corner (ruling 12); `.settings-segment + .settings-segment` takes `border-left-color: transparent`; the chosen part becomes exactly `background: var(--app-switch-chosen-card); color: var(--app-text); box-shadow: var(--app-switch-chosen-shadow);` (#ffffff / #3c3c3c, ink 17.22 / 9.77); the hover `background: var(--app-quiet-hover)`. Disabled stays (C9).

Fit: no box grows. Guest and the other Mac's view: the same sidebar and counts.

**Interfaces:**
- Consumes: `SMALL_TYPE` in `test/look-shape.test.ts`.
- Produces: `SMALL_TYPE` with 16 rows.

- [ ] **Step 1: Write the failing tests.**

```ts
describe('counts and the segmented control (S14, S29)', () => {
  it.each(['.queue-count', '.sp-approval-count', '.sp-asks-count', '.plan-section-count'])('%s is a 12 px count pill', (selector) => {
    expect(rule(flat, selector)).toContain('font-size: var(--fs-small);')
  })
  it.each(['.tab:is(:hover, [aria-selected="true"]) .tab-count', '#rail .rail-badge:not(.escalated)', '.project-disclosure-toggle .project-disclosure-count'])('gives every sidebar count a fill its ground does not have: %s', (selector) => {
    expect(rule(flat, selector)).toBe('background: var(--app-bg);')
  })
  it('keeps the Home badge pink over the current tile', () => {
    expect(flat.indexOf('.tab:is(:hover, [aria-selected="true"]) .tab-count {')).toBeLessThan(flat.indexOf('.tab[data-tab="dashboard"] .tab-count {'))
  })
  it('draws the segmented control as the in-card scope switch', () => {
    expect(rule(flat, '.settings-segmented')).toMatch(/border: 1px solid transparent;[^}]*background: var\(--app-inset\);/)
    expect(rule(flat, '.settings-segment input:checked + span')).toBe('background: var(--app-switch-chosen-card); color: var(--app-text); box-shadow: var(--app-switch-chosen-shadow);')
  })
})
```

`SMALL_TYPE` gains `'.queue-count': 'count pill'`, `'.sp-approval-count': 'count pill'`, `'.sp-asks-count': 'count pill'`, `'.plan-section-count': 'count pill'`. The `look-ink` table at 129 becomes `['.settings-tab[aria-selected="true"]', '.header-toggle.active', '.sp-option.rec']`.

- [ ] **Step 2: Run** `npx vitest run test/look-controls.test.ts test/look-shape.test.ts test/look-ink.test.ts --maxWorkers=2 > "$TMPDIR/ctl-t10.txt" 2>&1`. Expected: FAIL on the new tests and the `SMALL_TYPE` gate only.
- [ ] **Step 3: Implement** the changes.
- [ ] **Step 4: Run** Step 2's command, then `npx vitest run test/look-depth.test.ts test/look-type.test.ts test/look-corners.test.ts test/editorial-shell.test.ts test/shell.test.ts test/dom/ux-home.test.ts --maxWorkers=2 > "$TMPDIR/ctl-t10-more.txt" 2>&1`. Expected: PASS (`test/shell.test.ts:454` reads that `.closed-fold .rail-badge {` exists, unchanged).
- [ ] **Step 5: Commit** `look: counts are 12 px pills, every sidebar count shows, segments are the scope switch`.

---

### Task 11: Answers in a waiting plan step and on an inset

Carries out step 21: S42; rulings 3 and 13 below.

**Files:**
- Modify `public/style.css`: new rules directly before the comment `/* UX pass, slice 1: the ask */` (3795), because they name `.sp-ask`.
- Test: `test/look-controls.test.ts`.

What changes: the three surfaces that show a plan step's answers as full tiles (`:is(.nrow-card-compose, .lb-row-card, .row-panel)`, built by `public/app.js` 6080 to 6096 as `options row-options`) draw the answers block `STEP = ':is(.nrow-card-compose, .lb-row-card, .row-panel) .options.row-options'` as `padding: var(--sp-2); border-radius: var(--radius-tile); background: var(--app-inset); box-shadow: inset 0 0 0 1px var(--app-border);`. The tiles in that block and the tiles of the session panel's asks (`.sp-ask`, already an inset) take the step greys, in rules whose scope is `ON_INSET = ':is(.sp-ask, :is(.nrow-card-compose, .lb-row-card, .row-panel) .options.row-options)'`: plain `--app-step-answer`, hover `--app-step-answer-hover`; recommended `--app-step-answer-rec` (keeping `--app-tile-rec-shadow`), hover `--app-step-answer-rec-hover`; the hover edges stay Task 8's. Their specificity (0,4,0 and up) beats Task 8's tile rules and hovers. The block holds only the answers: the reply field (in `.row-answer`, outside `.options`) stays on the card fill at 3:1 (ruling 13).

Per theme: block #f2f2f2 / #2a2a2a, ring #e4e4e4 / #2a2a2a; plain #e8e8e8 / #303033, ink 14.06 / 11.65; hover 13.30 / 10.66; recommended #ffffff / #414144, 17.22 / 9.01, hover 16.50 / 8.46; the ink2 word 7.81 / 4.91, 4.61 on the dark hover.

Fit: the block's 8 px padding grows Home's card, the deck card and Plans' row panel by 16 px and narrows the tiles by 16 px; words wrap (`overflow-wrap: anywhere`), and the proof run checks Plans at 1000x700. A guest sees the same.

**Interfaces:**
- Consumes: Tasks 8 and 9.
- Produces: `const STEP` and `const ON_INSET` (above).

- [ ] **Step 1: Write the failing tests.**

```ts
describe('answers in a waiting plan step and on an inset (S42)', () => {
  it('rings only the answers of a waiting step, never the reply field', () => {
    expect(rule(flat, STEP)).toBe('padding: var(--sp-2); border-radius: var(--radius-tile); background: var(--app-inset); box-shadow: inset 0 0 0 1px var(--app-border);')
    expect(allRules(css).some((r) => /\.row-answer\b/.test(r.selector) && /background: var\(--app-inset\)/.test(r.body))).toBe(false)
  })
  it('takes the step greys on every inset, plain and recommended, with their hovers', () => {
    expect(rule(flat, `${ON_INSET} .opt-pill`)).toBe('background: var(--app-step-answer);')
    expect(rule(flat, `${ON_INSET} .opt-pill:not(.rec):hover`)).toBe('background: var(--app-step-answer-hover);')
    expect(rule(flat, `${ON_INSET} .opt-pill.rec`)).toBe('background: var(--app-step-answer-rec);')
    expect(rule(flat, `${ON_INSET} .opt-pill.rec:hover`)).toBe('background: var(--app-step-answer-rec-hover);')
    expect(css.indexOf(`${ON_INSET} .opt-pill {`)).toBeLessThan(SLICE)
  })
})
```

- [ ] **Step 2: Run** `npx vitest run test/look-controls.test.ts > "$TMPDIR/ctl-t11.txt" 2>&1`. Expected: FAIL on the two new tests only.
- [ ] **Step 3: Implement** the rules.
- [ ] **Step 4: Run** Step 2's command, then `npx vitest run test/dom/ux-plans.test.ts test/dom/ux-ask.test.ts test/look-corners.test.ts test/look-ink.test.ts test/dom/agents-asks.test.ts --maxWorkers=2 > "$TMPDIR/ctl-t11-more.txt" 2>&1`. Expected: PASS.
- [ ] **Step 5: Commit** `look: a waiting plan step's answers and the session panel's asks take the step greys`.

---

### Task 12: Step 21's proof run, with hover and keys-shown steps

Carries out step 21's proof; P13, P20, P21, C2, C11; ruling 8 below.

**Files:** Modify `scripts/look-proof/cases/home-today.json`, `scripts/look-proof/cases/look-plans.json` and their pins in `test/look-proof-cases.test.ts` (Step 1); `test/look-proof-live.test.ts`, `scripts/look-proof/README.md`, `design/one-at-a-time/tests-by-surface.md` only as the run shows.

**Interfaces:** as Task 3.

Case changes (contrast only for every new state, scoped to the card or panel that holds the tiles; every step runs in all three views: a guest keeps the tiles, and look-plans' answer steps already run for a guest; `#keyboardHints` is in the top bar's keyboard tools in every view):

- `home-today`, after Task 7's `send-hover` measure: `{"do": "hover", "selector": "#needsYouList .nrow.nrow-row .nrow-card .opt-pill.rec"}`, `{"do": "picture", "name": "rec-hover"}`, `{"do": "measure", "scope": "#needsYouList .nrow.nrow-row .nrow-card", "checks": ["contrast"]}`, `{"do": "see", "selector": "#needsYouList .nrow.nrow-row .nrow-card .opt-pill.rec[data-shortcut]"}` (C2: the cap is there with keys hidden), `{"do": "press", "selector": "#keyboardHints"}`, `{"do": "see", "selector": "html.keys-shown"}`, `{"do": "picture", "name": "keys-shown"}`, `{"do": "measure", "scope": "#needsYouList .nrow.nrow-row .nrow-card", "checks": ["contrast"]}`, `{"do": "press", "selector": "#keyboardHints"}`, `{"do": "count", "selector": "html.keys-shown", "equals": 0}`.
- `look-plans`, after the `"answer-hover"` measure: `{"do": "hover", "selector": "#boards tr.board-row.needs-answer.open + tr.row-panel-row:not([hidden]) .opt-pill.rec"}`, `{"do": "picture", "name": "rec-hover"}`, `{"do": "measure", "scope": "#boards tr.board-row.needs-answer.open + tr.row-panel-row:not([hidden])", "checks": ["contrast"]}`, then the same five keys-shown steps with picture `"keys-shown"` and that scope.

`test/look-proof-cases.test.ts` changes: home-today's sequence at `:838-845` gains `'hover', 'picture rec-hover', 'measure', 'see', 'press', 'see', 'picture keys-shown', 'measure', 'press', 'count'` at its end; `:853-858`'s see and count list gains the three new checks at its end (`see` of the rec tile's cap, `see` of `html.keys-shown`, `count` of `html.keys-shown` 0); `:870-875`'s hovers gain the recommended tile's, and `steps.at(-1)` is the `count` of `html.keys-shown`. look-plans' pictures at `:998` become `['plans', 'step', 'answers', 'answer-hover', 'rec-hover', 'keys-shown', 'archived', 'flow']`, and the loop after it skips `'rec-hover'` as it skips `'answer-hover'` (a hover, not a `see`, comes before it).

If a `see` of the cap fails in a combination, the cap is not drawn: that is a finding of Task 9, not a step to drop.

Cases: `home-today` and `look-plans`. Kinds this step owns: none. Expected to leave: look-plans' REPLY lines (`PLANS_EVERY`, the `textarea.reply-input` clip in `step`, `answers` and `archived`) if the 44 px field passes there as on Home; otherwise they leave in Task 14 after S33. Expected to move in place (C11): none. A new state that receives a line an existing state already lists (same element, same cause, a later step's owner): stop and report it, as in Task 7.

- [ ] **Step 1: Edit the two cases and their pins**, then `npx vitest run test/look-proof-cases.test.ts > "$TMPDIR/ctl-p21-cases.txt" 2>&1`. Expected: PASS.
- [ ] **Step 2: Picture the cases**, as Task 3 Step 2, files `"$TMPDIR/ctl-p21-<case>.txt"`. Check in both themes: the answer caps with keys hidden; the recommended cap white in dark and near-black in light; the step block and its greys on Plans and on Home's board row card; the hint caps beside Send with keys shown.
- [ ] **Step 3: Live run, per case**, as Task 3 Step 3. Expected: PASS.
- [ ] **Step 4: Record only lines the run shows gone**, as Task 3 Step 4.
- [ ] **Step 5: Run** `npx vitest run test/look-proof-live.test.ts > "$TMPDIR/ctl-p21-fast.txt" 2>&1`. Expected: PASS.
- [ ] **Step 6: Surfaces**, as Task 3 Step 6.
- [ ] **Step 7: Commit** `look: step 21's proof run, with hover and keys-shown steps`.

---

### Task 13: The reply field's height and the rows that move

Carries out step 22: S33 (T22.1, finding 6) and S34 (T22.2, finding 7); ruling 14 below.

**Files:**
- Modify `public/app.js:5768-5773` (`resizeReplyEditor`).
- Modify `public/style.css`: `.nrow-glyph` (1604 to 1611), if Step 5's diagnosis confirms the cause.
- Test: `test/dom/multiline-responses.test.ts`, `test/look-controls.test.ts`.

S33: `resizeReplyEditor(editor: HTMLTextAreaElement): void` reads, after the `height = 'auto'` reset, `border = Math.max(0, editor.offsetHeight - editor.clientHeight)` and `wanted = editor.scrollHeight + border`; when `scrollHeight > 0` it sets `editor.style.height` to `min(wanted, REPLY_EDITOR_MAX_HEIGHT)` px; `overflowY` is `'auto'` when `wanted > REPLY_EDITOR_MAX_HEIGHT`, else `'hidden'`. `REPLY_EDITOR_MAX_HEIGHT` stays 160. The seven callers (5785, 5890, 6256, 9388, 13465, 13493, 13584) do not change.

S34, the likely cause: `.nrow-glyph` (1604, `font: inherit; font-size: var(--fs-meta)`) takes the body's 1.5 line, so with its padding and border it is 23.5 px against the title's 19.6 px line. The glyph (the board row's "Plan" button, app.js 9741) shows only while its row is hovered, focused, selected or open (3842), so the "Order seeds" row above the fence and tomatoes rows changes height by about 3.9 px and moves them. `line-height: 1` gives 17 px; it must come after `font: inherit`, or the shorthand resets it. The decisions ask for a diagnosis first, with a local, uncommitted case.

**Interfaces:**
- Consumes: Task 1's 44 px reply field.
- Produces: nothing for later tasks.

- [ ] **Step 1: Write the failing tests.** In `test/dom/multiline-responses.test.ts`, after `grows response editors to a fixed cap and scrolls beyond it`:

```ts
  it.each([
    [42, '44px', 'hidden'],
    [159, '160px', 'auto'],
  ])('counts the editor\'s 2 px of border when it sizes it (S33): scroll height %i', async (scroll, height, overflow) => {
    const d = open()
    const id = insertItem(d, { ...AGENT, kind: 'question', title: 'Name the bed' })
    await bootApp(d)
    attachStylesheet()
    click(row(id))
    await settle()
    const editor = answerInput(id)!
    Object.defineProperty(editor, 'scrollHeight', { value: scroll, configurable: true })
    Object.defineProperty(editor, 'offsetHeight', { value: 44, configurable: true })
    Object.defineProperty(editor, 'clientHeight', { value: 42, configurable: true })
    type(editor, 'garden')
    expect(editor.style.height).toBe(height)
    expect(editor.style.overflowY).toBe(overflow)
  })
```

In `test/look-controls.test.ts`: `it('keeps the Plan glyph inside the title line (S34)', () => expect(rule(flat, '.nrow-glyph')).toMatch(/font: inherit;[^}]*line-height: 1;/))`.

- [ ] **Step 2: Run** `npx vitest run test/dom/multiline-responses.test.ts test/look-controls.test.ts --maxWorkers=2 > "$TMPDIR/ctl-t13.txt" 2>&1`. Expected: FAIL on the three new tests only (the S33 rows get `'42px'`, then `'159px'` and `'hidden'`).
- [ ] **Step 3: Implement** S33 in `resizeReplyEditor`.
- [ ] **Step 4: Run** `npx vitest run test/dom/multiline-responses.test.ts > "$TMPDIR/ctl-t13-s33.txt" 2>&1`. Expected: PASS, the existing cap test included (jsdom gives 0 for both heights, so its border is 0).
- [ ] **Step 5: Diagnose S34.** Copy `scripts/look-proof/cases/home-today.json` to `"$TMPDIR/ctl-moves.json"` (never into the repository), keep only its `seed`, `views: ["this-mac"]` and the `still` step, and add `"#needsYouList .nrow.nrow-row"` to the `still` step's `selectors` (only `still` records boxes; `measure` does not). Run `node scripts/look-proof/proof.mjs run --out "$TMPDIR/ctl-moves-out" --case "$TMPDIR/ctl-moves.json" > "$TMPDIR/ctl-moves.txt" 2>&1` and read which box changes height and by how much. If the board row changes by about 4 px, the glyph is the cause: go on. If not, and the fix is layout CSS or under about 20 lines of `public/app.js`, fix it here with a pin in `test/look-controls.test.ts` in place of the glyph test; otherwise stop, revert the glyph test, and report: S34 then splits into its own pull request straight after this one, and the `MOVED` lines stay for it.
- [ ] **Step 6: Implement** `line-height: 1;` as the last declaration of the `.nrow-glyph` rule at 1604 (or the fix Step 5 found).
- [ ] **Step 7: Run** Step 2's command, then `npx vitest run test/look-type.test.ts test/dom/ux-ask.test.ts test/dom/issue-34.test.ts --maxWorkers=2 > "$TMPDIR/ctl-t13-more.txt" 2>&1`. Expected: PASS (`test/look-type.test.ts:26` reads `.nrow-glyph` at meta, unchanged).
- [ ] **Step 8: Commit** `look: the reply field counts its border, and the Plan glyph keeps the row still`.

---

### Task 14: Step 22's proof run, and every case (C18)

Carries out step 22's proof and C18; P13, P17, P18, P20, C9, C11.

**Files:** `test/look-proof-live.test.ts`, `scripts/look-proof/README.md`, `design/one-at-a-time/tests-by-surface.md`, only as the run shows.

**Interfaces:** as Task 3.

Cases: all ten, each once: `home-today` (step 22's case), and, by C18, `look-find`, `look-agents`, `look-cards`, `look-dialogs`, `look-calm`, `look-empty`, `look-offline`, which no earlier task ran, plus `look-plans` and `look-sheets` again, because Tasks 8 to 13 changed surfaces in them after their runs (tiles and caps on Plans; the counts and segments in Settings; the reply field's script).

Kinds this pull request owns (the release 1 build decisions give none to steps 19, 20 or 21), and where each leaves:

| Kind | Where | Leaves |
|---|---|---|
| REPLY_CLIP (finding 6): `textarea.reply-input` 36 in 34 | home-today (`REPLY` in `HOME_CARD_CLIPPED`, `CARD_CLIPPED`), look-plans (`PLANS_EVERY`), look-dialogs (`REVIEW`'s deck reply, `HOME_WIDE`'s `ASK_REPLY`) | home-today's in Task 3 if the 44 px field alone passed, else here; look-plans' in Task 12 or here; look-dialogs' here |
| ROWS_MOVE (finding 7): `moved` fence and tomatoes rows | home-today (`MOVED`, 2 per combination) | here, unless S34 split (Task 13 Step 5) |

After this task every `home-today` list is empty, and honestly so: `home-today` holds no C9 kept dim. A `home-today` line left that an earlier pull request owned: stop and report it. The C9 kept dims stay in look-agents (`ASK_META`, `MSG_SEND`) and look-dialogs (`DECK_PREV`, `FILTERS`, `ASK_META`). Expected to move in place (C11), each listed in the pull request text: `MSG_SEND` (Send's ground becomes the quiet fill), `DECK_PREV` (`.lb-nav button` becomes a quiet pill), and the closed fold's count if a line for it is still there.

Rules: as Task 3; for `look-offline` also run `-t "offline page"`. Likely causes of a new line: a quiet pill on an inset that Task 5 missed, a 48 px tile in a fixed box, a cap's pseudo-element sample. Fix it in the task that owns the rule.

- [ ] **Step 1: Check the cases.** `grep -nE "'(home-today|look-plans|look-find|look-agents|look-cards|look-sheets|look-dialogs|look-calm|look-empty|look-offline)'" test/look-proof-live.test.ts` shows each in `CASES` and one `listsOf` line; `grep -nE '^### (home-today|look-plans|look-find|look-agents|look-cards|look-sheets|look-dialogs|look-calm|look-empty|look-offline)$' scripts/look-proof/README.md` prints ten lines.
- [ ] **Step 2: Picture the cases**, one at a time, as Task 3 Step 2, files `"$TMPDIR/ctl-p22-<case>.txt"`. Check the by-eye list at the end of this plan.
- [ ] **Step 3: Live run, per case**, as Task 3 Step 3, files `"$TMPDIR/ctl-p22-live-<case>.txt"`. Expected: PASS.
- [ ] **Step 4: Record only lines the run shows gone**; delete constants no list uses (`REPLY`, `MOVED`, `HOME_HELD` if unused); rewrite each changed README part. Expected: `home-today` ``Lines in `TODAY`: 0.``
- [ ] **Step 5: Run** `npx vitest run test/look-proof-live.test.ts > "$TMPDIR/ctl-p22-fast.txt" 2>&1`, then `npx vitest run test/look-green.test.ts -t "allow tables" > "$TMPDIR/ctl-p22-allow.txt" 2>&1`. Expected: PASS.
- [ ] **Step 6: Surfaces**, as Task 3 Step 6.
- [ ] **Step 7: Commit** `look: step 22's proof run, and every case`.

Before review, the pull request text holds: what a person sees (each task's per-theme lines); the output of every test file Tasks 1 to 13 name; each case's live result; every line removed and why; every line changed in place under C11; any combination run again under the press rule; S34's diagnosis; and the by-eye list. It names issue 818.

---

## Controls that lose a visible edge (for issue 830, forced colours)

Every one keeps a 1 px border, transparent, which forced colours repaints; nothing here touches the forced-colours block. What draws each shape outside forced colours:

- Quiet pills (Task 5's `QUIET_PILLS`, the `.ms-btn` modifiers, Home's Acknowledge beside its menu, the code block's Copy): the quiet fill, one step from the card (light #dedede on #ffffff, dark #2a2a2a on #1a1a1a); on an inset, the card fill.
- Destructive pills: the same fill at rest; the red edge only on hover.
- Quiet text (`.header-toggle`, `.relay-btn`, `.queue-tools-toggle`, `.triage-hold-show`, `.show-more`, Home's card actions), the plans view toggle and the sidebar collapse: nothing at rest; the inset or rail fill on hover.
- Answer tiles, plain and recommended (Tasks 8 and 11): the tile or step fill; in light the recommended tile is drawn only by its ring and shadow, which forced colours removes.
- The guide's round buttons: the quiet fill.
- The composer and the top search: the card fill; the top search's light ring is a shadow.
- Settings' segmented control: the inset track and the chosen part's fill and shadow; its dividers go.
- Answer and hint key caps: gradient fills and shadows only.
- Count pills: a fill step only (light 1.07 to 1.15).

## What this pull request needs from the others

From the pull requests before it, merged into `look/1` (their plans in `docs/superpowers/plans/`), and where each hand-over lands:

- Depth: the field look for `.floating-search`, `.find-field`, `.msg-composer` (Task 2) and `.dashboard-range` (Task 1); hover and state fills (Tasks 5, 6, 10); `--app-outline` gone (Task 5); tiles, key caps, `.key-hint` and counts (Tasks 8 to 10); the code block's Copy, edged "until the buttons step", becomes a pill (Task 5), which also answers the coordinator's note that it sat on the same fill as a Handoffs card or Plan flow node.
- Ink: the chosen states' final material (Task 10; `.header-toggle.active`, `.settings-tab[aria-selected="true"]` and `.sp-option.rec` stay ink words on the inset); the top search and Find's edge (Task 2).
- Green: the Home tab's pink badge is drawn already (1180); Task 6 regenerates the red allow tables.
- Type: counts at 12 in `SMALL_TYPE` (Task 10); S27 (Task 9); `.rec-tag` ink2 at 13 (Task 8); the glyph's 23.5 px box (Task 13).
- Corners: fields at 20 and 22 (Task 1); the top search and Find's pill corner left alone (Task 2); buttons at the pill corner (Tasks 4, 5); `.opt-pill` at 18 kept; the cap's own 34 px, 11 rule (Task 9); hint keys at 7 kept; `.settings-segmented` at 12 (ruling 12); `.dashboard-range` at 20 (Task 1).
- The coordinator: the sidebar count visible on a current tile and any other, in both themes (Task 10); every `home-today` line an earlier step owned gone, so Task 14 can end at 0; rulings 2, 3, 6, 10, 12, 13, 15, 16, 18 and 19 confirmed.

What this pull request hands on: to `look/1-slots` and `look/1-plan-marks`, two `--app-border-strong` uses (691, 3944; `BORDER_STRONG_LEFT = 2`); to the plan picture step, the waiting step's block (Task 11); to issue 830, the list above; to `look/1-docs`, `DESIGN.md:42` names `--app-outline` (gone); to release 9 (Show keys), answer caps always show (C2); to release 2, quiet pills with no hover (ruling 18).

## Rulings made in this plan (the coordinator or the owner can change any)

1. Ruling: fourteen tasks, one proof task per step, the last running all ten cases - C18; no rule's property is edited in two tasks - cost if wrong: one more review. (our call)
2. Ruling: a button that stands as an action of its own is a quiet pill, whatever its fill today (the guide's buttons, `.copy-btn`, `.disposition-btn` are transparent today); a filter or view word in a header bar is quiet text - spec 3.5 names both kinds but lists neither - cost if wrong: a few head buttons read as words until hovered. (our call)
3. Ruling: on an inset, a quiet pill takes the card fill, an answer tile the step greys, a field `--app-edge` - in dark the quiet fill and the plain tile equal the inset and the field edge is 2.51 on it; in light the plain tile equals the inset; the step greys are the design's answers-in-an-inset material - cost if wrong: a few controls one step off the design in session asks, relay cards, confirm boxes and the review card. (our call)
4. Ruling: the top search keeps 38 px and takes the card fill with the light ring - release 2 owns the 380 by 36 top bar; spec 1.2 and 3.2 give it no hairline - cost if wrong: one pin. (the design says)
5. Ruling: a destructive hover changes only its edge and sets no fill - S28, design 5; dark red on the quiet hover is 4.20 - no cost. (the design says)
6. Ruling: a main pill keeps its fill and words on hover, in its own hover rule - the design names no hover fill for the one bright element, and a generic hover would turn it grey with white words - cost if wrong: no fill change on hover. (our call)
7. Ruling: the empty Send is ink2 words, not 60% opacity - .6 on the quiet fill reads 3.81 in light, a new finding (P13) - cost if wrong: it looks less dim. (our call)
8. Ruling: the new hover and keys-shown states run in all three views and measure contrast only, scoped to the card, menu or panel they change - P6, P20; a whole-page measure would repeat lines other states own - cost if wrong: a fault outside the scope waits for the pictures. (our call)
9. Ruling: answer tiles keep one fill rule each (1723, 1731) and lose every scoped fill (1651, 1652, 3869, 3870) - one material on Home, the deck and Plans - cost if wrong: none seen. (the decisions say)
10. Ruling: a hint cap inside an ink button, and an `F` badge, lay the hint over the inset - the dark hint is translucent, about 1.39 over #f1f1f1 - cost if wrong: a cap a shade darker. (our call)
11. Ruling: a sidebar count whose ground is not the page takes the page fill - the grey count equals the white project list and current tile in light and the hovered tile in dark; the page fill differs from all; light hover is 1.07 and the figures carry it - cost if wrong: one grey step. (our call)
12. Ruling: the segmented control keeps its 12 px corner - spec 3.3 gives no corner for it - cost if wrong: one corner. (our call)
13. Ruling: the waiting step's block is the answers (`.options.row-options`), not the whole answer area - the reply field's dark edge fails on the inset - cost if wrong: the field sits outside the mockup's block. (our call; narrows S42)
14. Ruling: S33 reads the border as `offsetHeight - clientHeight`, never below 0, after the reset - the decisions' formula; jsdom gives 0, so the old test holds - no cost. (the decisions say)
15. Ruling: on hover, secondary words step up to ink2, not ink; the ink2 recommended word does not change - design 5 says ink2 where S28 says ink; the design wins - cost if wrong: one hover rule. (the design says; differs from S28)
16. Ruling: three field rules keep their own look: the collapsed sidebar's filtered select (1310, the one sign a filter is on), the narrow masthead's 32 px select (3454, beside the 32 px project toggle), and the range select becomes a full field - a signal and a fixed row outrank one look - cost if wrong: one select a shade off, one 8 px short. (our call)
17. Ruling: `.search-box`'s corners (650, 1365, 1373) take `--radius-field` though nobody sees them - so the sweep needs no exemption - no cost. (our call)
18. Ruling: quiet pills with a hover today take the quiet hover; those with none get none - a new generic hover would reach the main pills in their groups; release 2 re-lays these surfaces - cost if wrong: some pills show no hover (by eye). (our call)
19. Ruling: the session panel's always-shown caps (C2) take the answer material at the hint size - its tiles are 13 px chips; a 34 px cap would double them - cost if wrong: smaller caps there than on Home. (our call)

### Findings not taken

- A review asked that `.answer-btn`'s base rule (944) become a quiet pill: it is only ever built inside `#boards` (app.js 11693), where `#boards .answer-btn` (3982) draws it as a small ink button (Task 4); editing 944 would change nothing a person sees.
- A review suggested a count-on-hover token: no colour name may be added; the page fill differs from every ground (ruling 11).
- A review suggested adding `.sp-ask` to the 34 px answer cap: the session panel's tiles are compact chips, so its caps take the answer material at the hint size (ruling 19); C2's "tiles carry answer caps only" holds by material.

## Self-review notes

- Coverage: S23 (Tasks 1, 2), S24 (4, 5), S25 and K7 (5), S28 and the K43 hovers (6), S26 with C2, S27, S41 (8, 9), S14, the sidebar counts and S29 (10), S42 (11), S33 and S34 (13); one proof task per step (3, 7, 12, 14), the last running all ten cases (C18). K43: 2 uses in Task 1, 3 in Task 5, 6 in Task 6, 2 in Task 9; 15 becomes 2.
- Every pin the decisions name was read on `look/1-corners`; each one this plan changes is named in the task that breaks it, and each one it keeps is in that task's Step 4 run. `test/dom/ux-ask.test.ts` runs in every task that adds a rule naming `.sp-ask`.
- `declOf` reads every rule and group with the selector, so a later same-selector rule (`.relay-btn` 1568, `.queue-tools-toggle` 3897, `.reply-input` 1732, `.queue-sort select` 1567, `.triage-btn` 1569) cannot hide a value.
- Every run names a file on `look/1-corners` or `test/look-controls.test.ts`; each test said to fail is new or a changed pin.
- No `@media` or `@container` block, no new name, no colour literal.

## For the pictures at the final gate (by eye)

- Fields in both themes: fill and edge; the 44 px reply field and "why" line; Find's 64 px pill; the composer around its field; the top search; the narrow 32 px select; the collapsed filter mark.
- Main pills at rest and on hover (Home's task card, launch, Resume, guest join, Updates, note editor); the 40 px Connect; small ink buttons at their size.
- Quiet pills on the card and on insets; pills with no hover (ruling 18); quiet text at rest and on hover; destructive red edges on hover; a confirming Dismiss red on Home's card; the runtimes Remove words; the code block's Copy in a Handoffs card.
- Tiles: the light recommended tile (white on white); the dark one-step tile; the light plain hover edge (design 9); the ink2 word; no star; the session panel's step greys.
- Answer caps with keys hidden (C2); the 48 px tile; the sent tick clear of the cap; the panel's smaller caps; hint caps with keys shown; `F` badges over an ink pill in dark.
- Every sidebar count at rest, hovered and current, in both themes and the narrow menu; the pink counts; the segmented control.
- A waiting step's answer block on Plans and Home, the reply field outside it; the Plan glyph; the fence and tomatoes rows staying still.
