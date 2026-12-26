# Look release 1: the tokens. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One pull request, `look/1-tokens` into `look/1`, that rewrites `design/look-tokens.json` with the new look's roles, materials and scales, re-values the two token blocks of `public/style.css`, the Electron window colour and the offline page's colours to match, moves every test that pins a token value or name, updates DESIGN.md's token table, and records the proof tool's findings again.

**Architecture:** Today's CSS variable names stay wherever a new role maps one to one onto them and take the new values in place, so every screen changes colour, text size and control corners at once while no rule outside the token blocks changes (the two `#tabs` mask lines excepted). Every new role gets a new `--app-*` name. A name on its way out stays alive, as an alias or at today's value, and is marked `leaving` in the JSON with the branch that deletes it; `test/look-tokens.test.ts` holds the same list as `LEAVING`, so no alias survives by accident. The project slots carry the light values the owner chose on 2026-12-25 from the start, each with its own disc letter token, pinned in `test/look-tokens.test.ts` and checked against the proof tool's token fixture.

**Tech Stack:** JSON, CSS custom properties, Vitest 4 (`npx vitest run <file>`), `tsc --noEmit` (`npm run typecheck`), the proof tool in `scripts/look-proof/` (Node 24, headless Chrome).

**Spec:** `docs/superpowers/specs/2026-12-23-one-at-a-time-design.md`, sections 5, 6, 7 (item 1) and 9. Exact values for shadows, key caps and the launcher come from the round-6 look specification the design points to ("spec 3.3" and so on below; step 5 copies it to `design/one-at-a-time/spec.md`). This plan copies every value a builder needs; where the design and the release 1 build decisions differ, the design wins and the rulings at the end say so.

This plan carries out **step 4 of the release 1 build decisions** (branch `look/1-tokens`, tasks T4.1 to T4.7). It runs after steps 1 to 3 (the proof tool's measures, seeds and cases) have merged into `look/1`. Code read for this plan: the default branch plus the proof tool clean-up, commit `770303e1`; line numbers are from that commit. Re-find them by the quoted text if `look/1` has moved.

## Global Constraints

From the design, verbatim:

- Section 5: "every surface, line and shadow is a neutral grey (red, green and blue within 3), with no wash, fade or glow."
- Section 6: "In `test/theme.test.ts` only attention keeps the accent; link, focus and secondary action become ink or grey. Its contrast list drops agent, plan, outcome and warning. The code-success 4.5:1 check and the fenced-code rule requiring `--app-success` go. Success is checked as a 3:1 mark on card and page. The onPrimary-over-accent check becomes #0C0C0D over the pink mark."
- Section 6: "A landing set freezes today's colours, corners, spacing and type for the website; `test/look-landing.test.ts` reads it, and `test/look-tokens.test.ts` pins the app set to this document and the landing set to the suite."
- Section 5, Project marks: "a disc in the project's hue with one letter (#0C0C0D in dark, and in light on teal, orange, blue and gold; white in light on sky, sand and stone), as the mockup draws."
- Section 5, Quiet bars: "in light at lightness .95 and 35% of its chroma (except that in light sky's band is the fixed #C3E7FF and sand's #EDDACA wherever a band is drawn, because at .95 they sat on the blue's and the orange's bands)".
- Section 3: "**Contrast**: text 4.5 to 1, marks 3 to 1, both themes, with the decorative exceptions section 9 names; colour never alone."

From the release 1 build decisions (binding here):

- Only the two token blocks of `public/style.css` change (light `:root {` lines 4-80, dark `:root[data-theme="dark"] {` lines 82-105, header comment 1-3), plus the two `#tabs` mask lines 3072-3073, which move from `var(--app-shade)` to `var(--app-text)`. The stray `.tab-count { color: var(--app-text); }` at line 81 stays (K41). No other rule changes (K2).
- CSS hex is lower case, as today; JSON hex is upper case, as today. One declaration per line; no value contains `;`. A value that is the same string in both appearances is declared once, in the light block (the dark block falls back to it). Every literal colour, gradient and shadow sits inside the two blocks (`test/look-stray.test.ts`).
- Electron: `THEME_BACKGROUND_COLORS` in `electron/main.cjs:116-119` becomes `light: '#efefef', dark: '#0a0a0a'`, lower case, same shape (K32). `HUB_STRIP_HEIGHT` and `electron/hub-view.cjs` do not change.
- `marketing/index.html`, the app icons, `public/colors.js` and every `public/*.js` file do not change (K24, K42, K30).
- DESIGN.md changes only its token table (lines 67-78) and the paragraph holding "tokens, not literal sizes" (lines 63-65); the rest waits for step 5 (K35).
- `TODAY` in `test/look-proof-live.test.ts` and the proof README's case findings are re-recorded whole, once, in Task 6 (P13). No other task touches them.

Project rules:

- Public repository: fixture names only (projects garden, kitchen, orchard; Macs laptop and studio; owner@example.com, guest@example.com). No person names, host names or local paths in code, tests, commits or the pull request text.
- Never touch the live install or the person's app data. Never launch Electron. Pictures and reports from the proof tool are never committed or attached as they are (P18).
- Workers run only the test files their task names (`npx vitest run <files>`) plus `npm run typecheck`; never the full `npm test`. No `rm` (move to the Trash), no `pkill`, `killall`, `bash -c` or `sh -c`.
- Workers do not run the `unslop-code` skill; the coordinator runs it once over the branch before the pull request. Every commit ends with the session's two attribution lines, and its subject starts with `look:` and carries no issue number (the pull request names issue 818).

## Review Focus

1. **A rule reads an `--app-*` name no token block declares.** The property is then invalid and the border, fill or text colour silently drops to its initial value; no test sees it and only pictures show it. This bites when a later PR deletes a leaving name too early, or a new name is misspelt. Test: Task 2 `every --app-* variable the stylesheet reads is declared in a token block`; for scale names, Task 5 `a radius or size name the token file does not hold is caught`.
2. **The `#tabs` mask reads a translucent colour.** Shade becomes `rgba(0,0,0,.14)` in light, so a mask from it would fade every tab to 14% at narrow widths. Test: Task 2 `the tabs mask reads ink, an opaque colour`.
3. **Grey text on a new grey step falls under 4.5 to 1.** The closest are ink3 on hover (4.53 light, 4.58 dark) and on raise (4.74 light, 4.77 dark). Test: Task 2 `keeps ink, ink2 and ink3 at 4.5 to 1 on every grey step`.
4. **The website restyles itself.** `marketing/index.html` reads the app's tokens through `test/look-landing.test.ts`; re-valuing the app set would fail it or tempt a builder to change the page. Tests: Task 1 `freezes the landing set at the earlier values` and the landing test reading only that set.
5. **A disc letter in the wrong colour.** In light, sky, sand and stone take a white letter while teal, orange, blue and gold keep #0C0C0D; a shared letter, or #0C0C0D copied onto every slot, gives 2.84, 3.79 and 3.21 on light sky, sand and stone, and a white letter in dark gives 1.29 to 3.84. No test catches it without per-slot pins, and only pictures show it. The closest slot mark is light gold on the page, 3.31. Tests: Task 3 `pins the owner's light slot colours, letters and bands`, `agrees with the proof tool's fixture on every family colour` and `keeps marks at 3 to 1 on card and page, and letters at 4.5 to 1`.

---

## How the work is sliced

| Task | Slice | Decisions carried out | About |
|---|---|---|---|
| 1 | The landing set, frozen in its own section | T4.1 (landing), T4.3 (look-landing, look-css), K24 | 90 lines |
| 2 | Neutral roles, leaving names, scrim and shade, the window colours | T4.1, T4.2, T4.4, T4.5; K1-K4, K7-K10, K31-K33, K41, E10 | 280 lines |
| 3 | Pink, green, red and the project slots | T4.1, T4.2, T4.3, T4.4; K5, K6, K11-K13, K30, K33, K34, K44, K45, P19; the owner's light values (design 5) | 200 lines |
| 4 | Materials: shadows, rims, key caps, marks | T4.1, T4.2, T4.3; K25-K28, section 2.2 | 170 lines |
| 5 | Corners, spacing and type; DESIGN.md's table | T4.1-T4.4, T4.6; K3, K14-K17, K20, K21, K23, K35, S44 | 220 lines |
| 6 | The proof run and `TODAY` recorded again | T4.7; P13, P20, section 4.2 and 4.3 | data only |

Task 1 goes first because renaming `ground` in Task 2 would otherwise break `test/look-landing.test.ts`. Each task leaves every named test file green. Tasks 2 to 5 edit the same two token blocks in different lines, so they run in order.

## File Structure

| File | What changes |
|---|---|
| `design/look-tokens.json` | `about`, `tokens`, `windowColours`, `landingPage`, `corners`, `spacing`, `type` |
| `public/style.css` | lines 1-105 (token blocks), 3072-3073 (mask) |
| `electron/main.cjs` | lines 116-119 |
| `electron/remote-offline.css` | lines 5-9 and 14-18 (values only; the restyle is step 6) |
| `DESIGN.md` | lines 61-81 |
| `test/look-css.ts` | types and one helper |
| `test/look-tokens.test.ts`, `test/look-landing.test.ts`, `test/look-shape.test.ts`, `test/theme.test.ts`, `test/dashboard-tokens.test.ts` | rewritten parts named per task |
| `test/editorial-shell.test.ts:14`, `test/electron-theme.test.ts:27` | one literal each |
| `test/look-proof-live.test.ts`, `scripts/look-proof/README.md` | `TODAY` and its README section (Task 6) |

---

### Task 1: the landing set, frozen in its own section

Carries out step 4, T4.1 (landing set) and T4.3 (`test/look-css.ts`, `test/look-landing.test.ts`); rulings K24 and K34 (the landing `about`).

**Files:**
- Modify: `design/look-tokens.json:31-58` (`landingPage`)
- Modify: `test/look-css.ts:18-26` (`LookFile`)
- Modify: `test/look-landing.test.ts:8-11, 33-42, 49-58`
- Test: `test/look-tokens.test.ts` (new `describe('the landing set')` after line 145), `test/look-landing.test.ts`

**Interfaces:**
- Produces in `test/look-css.ts`:
  - `export interface LandingPage { about: string; colours: Record<string, string>; tokens: Record<string, { light: string; dark: string }>; displayType: Record<string, string>; corners: Record<string, number>; spacing: Record<string, number>; type: Record<string, number> }`
  - `LookFile.landingPage: LandingPage`.
- Produces in the JSON: `landingPage.tokens` with exactly 15 keys, `landingPage.corners`, `landingPage.spacing`, `landingPage.type` (no `about` inside them). `landingPage.colours` and `landingPage.displayType` are unchanged; the `--cp-*` names keep pointing at today's role names, now looked up in `landingPage.tokens`.

The frozen values (light / dark), copied from today's `tokens`:

| Key | Light | Dark |
|---|---|---|
| ground | #EFEFEF | #181818 |
| surface | #FFFFFF | #282828 |
| surface2 | #F6F6F6 | #202020 |
| hairline | #DDDDDD | #383838 |
| cellOutline | #A5A5A5 | #888888 |
| ink | #1B1B1B | #F1F1F1 |
| ink2 | #525252 | #B4B4B4 |
| ink3 | #676767 | #989898 |
| accent | #A63864 | #EB84BB |
| accentSoft | `color-mix(in srgb, var(--app-accent) 10%, transparent)` | the same at 16% |
| onPrimary | #FFFFFF | #181818 |
| green | #2A7230 | #7BC67E |
| amber | #8A5300 | #F0B44C |
| shade | #000000 | #000000 |
| shadow | `0 1px 2px color-mix(in srgb, var(--app-shade) 12%, transparent)` | the same at 36% |

Scales: `corners` `{ control: 8, card: 12, window: 16, pill: 999 }`; `spacing` `{ "1": 4, "2": 8, "3": 12, "4": 16, "5": 24, "6": 32 }`; `type` `{ tag: 11, meta: 12, body: 13, lead: 15, title: 17, page: 22, lane: 28 }`.

New `landingPage.about` (exact): "marketing/index.html, the landing page. It cannot load style.css, so its own two blocks (:root and html[data-theme=\"dark\"]) carry each --cp-* colour named here, with the value of the role in tokens below; a role's var(--app-x) is the page's var(--cp-x). The landing set is a frozen copy of the look before release 1: its tokens, corners, spacing and type do not follow the app's. test/look-landing.test.ts fails when the page and this section disagree."

Before Step 1, confirm the amended design is on the branch: `grep -c "white in light on sky, sand and stone" docs/superpowers/specs/2026-12-23-one-at-a-time-design.md` prints 1 or more. If it prints 0, stop and report that design pull request 825 has not reached `look/1`.

- [ ] **Step 1: Write the failing tests.**
  - In `test/look-tokens.test.ts`, `describe('the landing set')`, test `freezes the landing set at the earlier values`:
    ```ts
    expect(look.landingPage.tokens).toEqual({
      ground: { light: '#EFEFEF', dark: '#181818' }, /* ...the 15 rows of the table above, exactly... */
    })
    expect(look.landingPage.corners).toEqual({ control: 8, card: 12, window: 16, pill: 999 })
    expect(look.landingPage.spacing).toEqual({ 1: 4, 2: 8, 3: 12, 4: 16, 5: 24, 6: 32 })
    expect(look.landingPage.type).toEqual({ tag: 11, meta: 12, body: 13, lead: 15, title: 17, page: 22, lane: 28 })
    ```
  - In `test/look-landing.test.ts`: `const landing = look.landingPage` (drop the cast at line 11 and the local interface at line 8); line 35 reads `landing.tokens[role]`; line 53 reads `landing[section]` for `corners`, `spacing`, `type`. Rename the test at line 49 to `has the landing set's corners, spacing and type steps, and the landing display sizes`.
- [ ] **Step 2: Run** `npx vitest run test/look-tokens.test.ts test/look-landing.test.ts`. Expect FAIL: `landingPage.tokens` is undefined in both files.
- [ ] **Step 3: Implement** the JSON section and the `LandingPage` type.
- [ ] **Step 4: Run** `npx vitest run test/look-tokens.test.ts test/look-landing.test.ts` and `npm run typecheck`. Expect PASS (look-tokens 13 tests, look-landing 10).
- [ ] **Step 5: Commit** `look: freeze the landing page's token set in its own section`.

### Task 2: neutral roles, leaving names, scrim and shade, the window colours

Carries out step 4, T4.1 and T4.2 (neutral part), T4.4 (`test/theme.test.ts` text and neutral checks, `test/editorial-shell.test.ts:14`), T4.5 (Electron values); rulings K1, K2, K3, K4, K7, K8, K9, K10, K31, K32, K33 (text, edges, neutral), K41, E10.

**Files:**
- Modify: `design/look-tokens.json:4-25` (`tokens`), `:26-30` (`windowColours`)
- Modify: `public/style.css:1-3` (header comment), `:39-67` and `:83-104` (colour declarations), `:3072-3073` (mask)
- Modify: `electron/main.cjs:116-119`, `electron/remote-offline.css:5-9, 14-18`
- Modify: `test/look-css.ts:11-16` (`LookToken`)
- Test: `test/look-tokens.test.ts:32-64` and `:117-145` (rewritten) plus new tests; `test/theme.test.ts:49-65, 169-211`; `test/editorial-shell.test.ts:14`; `test/electron-theme.test.ts:27`; run unchanged `test/look-stray.test.ts`, `test/remote-offline.test.ts`, `test/motion-css.test.ts`

**Interfaces:**
- Consumes: `LookFile.landingPage` (Task 1).
- Produces in `test/look-css.ts`: `LookToken` gains `leaving?: string`.
- Produces in `test/look-tokens.test.ts` (later PRs edit these):
  - `const SUITE_ROLES = ['page', 'card', 'inset', 'hairline', 'ink', 'ink2', 'ink3', 'accent', 'green', 'red', 'onPrimary']`.
  - `const ROLE_VALUES: Record<string, { light: string; dark: string; vars: string[] }>`: every row of the tables below except the leaving rows.
  - `const LEAVING: Record<string, string>`: key `'tokens.<key>'` (Task 5 adds `'<section>.<key>'`), value the branch that deletes it. After this task it holds the eleven `tokens.*` rows of the leaving table below.
  - `const ALIASES: Record<string, string>`: `{ '--app-elevated': 'var(--app-inset)', '--app-soft': 'var(--app-inset)', '--app-code-border': 'var(--app-edge)', '--app-border-strong': 'var(--app-edge)', '--app-outcome': 'var(--app-success)' }`.
  - `function leavingMarks(look: LookFile): Record<string, string>`: `tokens.<key>` mapped to its `leaving` value, for every token that has one. It reads only `tokens` here; Task 5 extends it to the scale sections.
- Produces in `test/theme.test.ts` (Task 3 extends both):
  - `const PALETTE: { light: Record<string, string>; dark: Record<string, string> }`, keyed by CSS name without `--`, values lower-case hex.
  - `const NOT_NEUTRAL: string[]`, the exact list in Step 1.
- Produces CSS names that every later step uses (the JSON key's `vars`, each prefixed `--`).

The neutral roles (JSON key, `vars`, light, dark). All carry `appOnly: true` except page, card, inset, hairline, ink, ink2, ink3 and onPrimary:

| Key | vars | Light | Dark |
|---|---|---|---|
| page | app-bg | #EFEFEF | #0A0A0A |
| card | app-surface | #FFFFFF | #1A1A1A |
| inset | app-inset | #F2F2F2 | #2A2A2A |
| fieldFill | app-field | #F6F6F6 | #0E0E0F |
| raise | app-raise | #EBEBEB | #2D2D2D |
| hover | app-hover | #E6E6E6 | #303030 |
| hairline | app-border | #E4E4E4 | #2A2A2A |
| line2 | app-line2 | #E8E8E8 | #383838 |
| edge | app-edge | #858585 | #77777A |
| fieldEdge | app-field-edge | #8A8A8A | #666669 |
| ink | app-text (Task 3 adds app-focus, app-link) | #1B1B1B | #F1F1F1 |
| ink2 | app-muted | #525252 | #B4B4B4 |
| ink3 | app-text-soft | #676767 | #989898 |
| figureUnit | app-figure-unit | #707070 | #8A8A8A |
| primary | app-primary | #1B1B1B | #F1F1F1 |
| onPrimary | app-on-primary | #FFFFFF | #181818 |
| toolClaudeCode | app-tool-cc | #1B1B1B | #F1F1F1 |
| toolCopilot | app-tool-cp | #525252 | #989898 |
| toolOpenCode | app-tool-oc | #858585 | #6E6E71 |
| tileRec | app-tile-rec | #FFFFFF | #3A3A3A |
| tileRecHover | app-tile-rec-hover | #FAFAFA | #404040 |
| tileRecEdge | app-tile-rec-edge | #C2C2C2 | #4A4A4A |
| tile | app-tile | #F2F2F2 | #2A2A2A |
| tileHover | app-tile-hover | #EBEBEB | #303030 |
| tileEdge | app-tile-edge | #C4C4C4 | #444444 |
| stepAnswer | app-step-answer | #E8E8E8 | #303033 |
| stepAnswerHover | app-step-answer-hover | #E2E2E2 | #363639 |
| stepAnswerRec | app-step-answer-rec | #FFFFFF | #414144 |
| stepAnswerRecHover | app-step-answer-rec-hover | #FAFAFA | #454548 |
| launcherPanel | app-launcher-panel | rgba(247,247,247,.80) | rgba(30,30,30,.74) |
| launcherTile | app-launcher-tile | #E8E8E8 | #262626 |
| launcherTileHover | app-launcher-tile-hover | #E2E2E2 | #2E2E2E |
| launcherChosen | app-launcher-chosen | #FFFFFF | #FFFFFF |
| launcherChosenInk | app-launcher-chosen-ink | #141414 | #141414 |
| launcherChosenSub | app-launcher-chosen-sub | #555555 | #555555 |
| launcherRow | app-launcher-row | #FFFFFF | #2C2C2C |
| resultIcon | app-result-icon | #FFFFFF | #262626 |
| countFill | app-count | #FFFFFF | #2D2D2D |
| quiet | app-quiet | #DEDEDE | #2A2A2A |
| quietHover | app-quiet-hover | #D6D6D6 | #303030 |
| scrim | app-scrim | rgba(0,0,0,.14) | rgba(0,0,0,.55) |
| shade | app-shade | rgba(0,0,0,.14) | rgba(0,0,0,.55) |

The leaving tokens (each carries `"leaving": "<branch>"`; the JSON values are the values the CSS resolves to):

| Key | vars | Light | Dark | leaving | CSS (light block; dark block) |
|---|---|---|---|---|---|
| elevated | app-elevated | #F2F2F2 | #2A2A2A | look/1-cards | `var(--app-inset)`; none |
| soft | app-soft | #F2F2F2 | #2A2A2A | look/1-cards | `var(--app-inset)`; none |
| codeBorder | app-code-border | #858585 | #77777A | look/1-cards | `var(--app-edge)`; none |
| borderStrong | app-border-strong | #858585 | #77777A | look/1-plan-marks | `var(--app-edge)`; none |
| outcome | app-outcome | #2A7230 | #7BC67E (Task 3: #4D9351, #7BC27E) | look/1-green | `var(--app-success)`; none |
| cellOutline | app-outline | #A5A5A5 | #888888 | look/1-buttons | today's two lines |
| amber | app-warning, app-plan | #8A5300 | #F0B44C | look/1-amber | today's lines; `--app-plan: var(--app-warning)` stays |
| agent | app-agent | #07766A | #38D6C0 | look/1-amber | today's two lines |
| shadow | app-shadow | `0 1px 2px rgba(0,0,0,.12)` | `0 1px 2px rgba(0,0,0,.36)` | look/1-floats | the values, both blocks |
| shadowPopover | app-shadow-popover | `0 12px 30px rgba(0,0,0,.14)` | `0 12px 30px rgba(0,0,0,.40)` | look/1-floats | the values, both blocks |
| shadowOverlay | app-shadow-overlay | `0 24px 70px rgba(0,0,0,.30)` | `0 24px 70px rgba(0,0,0,.56)` | look/1-floats | the values, both blocks |

`appOnly`: the five aliases and the three shadows and `agent` carry `appOnly: true`; `cellOutline` and `amber` keep none, as today. Left as they are in this task: `accent` (all five vars), `accentSoft`, `green` (vars `app-success` only, since `app-outcome` moves to its own key), `red`.

`windowColours`: `"electronBackground": "page"`, `"offlinePage": { "--bg": "page", "--ink": "ink", "--muted": "ink2", "--button": "quiet", "--line": "hairline" }` (K31); its `about` stays. So `electron/remote-offline.css` takes, light: `--bg: #efefef; --ink: #1b1b1b; --muted: #525252; --button: #dedede; --line: #e4e4e4;` and dark: `--bg: #0a0a0a; --ink: #f1f1f1; --muted: #b4b4b4; --button: #2a2a2a; --line: #2a2a2a;`. Nothing else in that file changes.

The stylesheet's header comment (lines 1-3) gains one sentence: "A name marked leaving in the JSON is an alias or an earlier value kept until the branch it names repoints its last use."

- [ ] **Step 1: Write the failing tests.**
  - `test/look-tokens.test.ts`:
    - Rewrite `carries every colour role in light and dark, with this app's own roles marked` (lines 32-45): every key in `SUITE_ROLES` exists with no `appOnly`; every token has truthy `light` and `dark` and non-empty `vars`; every other token whose `tokens.<key>` is not in `LEAVING` has `appOnly: true`.
    - Rewrite `pins the colour roles the suite shares to the agreed values` (lines 47-64) as `pins every colour role to the design's values`: `for (const [key, want] of Object.entries(ROLE_VALUES)) expect({ light: look.tokens[key]?.light, dark: look.tokens[key]?.dark, vars: look.tokens[key]?.vars }, key).toEqual(want)`, with `ROLE_VALUES` holding the 42 neutral rows above.
    - `marks exactly the LEAVING names, each with the branch that deletes it`: `expect(leavingMarks(look)).toEqual(LEAVING)`.
    - `writes each leaving alias as var() of the role it stands for`: for each `[name, value]` of `ALIASES`, `expect(blocks.light[name]).toBe(value)` and `expect(blocks.dark[name]).toBeUndefined()`.
    - `rewrites the three leaving shadows as rgba at today's strengths`: `expect(look.tokens.shadow).toMatchObject({ light: '0 1px 2px rgba(0,0,0,.12)', dark: '0 1px 2px rgba(0,0,0,.36)' })`, and the same for `shadowPopover` (`.14`, `.40`) and `shadowOverlay` (`.30`, `.56`) with the offsets of the table.
    - `every --app-* variable the stylesheet reads is declared in a token block` (Review Focus 1): every distinct name matched by `/var\((--app-[\w-]+)/g` over `stripComments(css)` is a key of `blocks.light` or `blocks.dark`. It passes on today's code (28 names read, all declared).
    - `the tabs mask reads ink, an opaque colour` (Review Focus 2): `css.split('linear-gradient(to right, var(--app-text) calc(100% - 28px), transparent)').length - 1` is 2, and no declaration matched by `/mask-image:[^;]*/g` contains `--app-shade` or `--app-scrim`.
    - Rename `gives Electron windows the ground colour` to `gives Electron windows the page colour` (logic unchanged), and add `maps the window colours to page, ink, ink2, quiet and hairline`: `expect(look.windowColours).toMatchObject({ electronBackground: 'page', offlinePage: { '--bg': 'page', '--ink': 'ink', '--muted': 'ink2', '--button': 'quiet', '--line': 'hairline' } })`.
  - `test/theme.test.ts`:
    - `PALETTE` (lines 49-65) becomes the CSS variable of each neutral row from page to onPrimary with this task's values in lower case: `app-bg`, `app-surface`, `app-inset`, `app-field`, `app-raise`, `app-hover`, `app-border`, `app-line2`, `app-edge`, `app-field-edge`, `app-text`, `app-muted`, `app-text-soft`, `app-figure-unit`, `app-primary`, `app-on-primary` (light `'#efefef'` and so on). No leaving name is in it. The "one accent" loop (lines 175-180) stays for this task.
    - Replace `keeps normal text at 4.5:1 and structural/interactive colors at 3:1` (lines 183-211) with three tests. `keeps ink, ink2 and ink3 at 4.5 to 1 on every grey step` (Review Focus 3): for each appearance, `app-text`, `app-muted` and `app-text-soft` on each of `app-bg`, `app-surface`, `app-inset`, `app-field`, `app-raise`, `app-hover` at least 4.5; `app-figure-unit` on `app-surface` at least 4.5; `app-on-primary` on `app-primary` at least 4.5. `keeps edges at 3 to 1`: `app-edge` on `app-surface` and on `app-bg`, `app-field-edge` on `app-field`, at least 3 (the new values give 3.69, 3.21, 3.19 light; 3.90, 4.43, 3.37 dark). `every surface, line and shadow colour is a neutral grey`: for every JSON token whose key is not in `NOT_NEUTRAL = ['accent', 'accentMark', 'accentSoft', 'green', 'greenSoft', 'outcome', 'red', 'amber', 'agent', 'slot1', 'slot2', 'slot3', 'slot4', 'slot5', 'slot6', 'slot1Band', 'slot2Band', 'slot3Band', 'slot4Band', 'slot5Band', 'slot6Band']`, every literal in its `light` and `dark` matched by `/#([0-9a-f]{6})\b|rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/gi` has `max(r, g, b) - min(r, g, b) <= 3`. Above the tests, a comment lists design section 9's known exceptions, not asserted: the light chosen launcher tile and row under 3 to 1 against the panel, a quiet bar's band, the quiet tail's hatch and the chart fills.
  - `test/editorial-shell.test.ts:14`: `'--app-bg: #0a0a0a'`.
  - `test/electron-theme.test.ts:27`: `/const THEME_BACKGROUND_COLORS = \{\s*light: '#efefef',\s*dark: '#0a0a0a',\s*\}/`.
- [ ] **Step 2: Run** `npx vitest run test/look-tokens.test.ts test/theme.test.ts test/editorial-shell.test.ts test/electron-theme.test.ts`. Expect FAIL: the role values, leaving marks, aliases, mask, palette and both literals.
- [ ] **Step 3: Implement** the JSON `tokens` and `windowColours`, the colour declarations of both blocks, the two mask lines, `electron/main.cjs:118` (`dark: '#0a0a0a',`) and the ten offline-page values. Delete nothing that a rule reads: every name in today's blocks is either in the tables above or left for Task 3.
- [ ] **Step 4: Run** `npx vitest run test/look-tokens.test.ts test/theme.test.ts test/editorial-shell.test.ts test/electron-theme.test.ts test/look-stray.test.ts test/look-landing.test.ts test/look-shape.test.ts test/motion-css.test.ts`, then `npx vitest run test/remote-offline.test.ts > "$TMPDIR/p4-offline.txt" 2>&1` (keep its summary for the PR text, E10; expect 8 passed), and `npm run typecheck`. Expect PASS.
- [ ] **Step 5: Commit** `look: the new neutral token steps, leaving names, and the window colours`.

### Task 3: pink, green, red and the project slots

Carries out step 4, T4.1 and T4.2 (hue part), T4.3 (`FAMILIES`, the proof fixture), T4.4 (`test/theme.test.ts` accent, marks and letters); rulings K5, K6 (theme drops amber and agent checks), K11, K12, K13, K30, K33, K34, K44, K45, P19, and the owner's light values of 2026-12-25 (design 5: Choice B, Project marks, Quiet bars; the coordinator's ruling C6 on the release 1 build decisions voids K29, and the owner's choice in design 5 ends M27's ban).

**Files:**
- Modify: `design/look-tokens.json` (`about`; `tokens`: `ink`, `accent`, `accentSoft`, `green`, `red`, `outcome`, new keys)
- Modify: `public/style.css` (the colour declarations of both blocks)
- Modify: `test/look-css.ts:3`, the header comment's example alias `--app-link: var(--app-accent)` becomes `--app-link: var(--app-text)`
- Test: `test/look-tokens.test.ts`, `test/theme.test.ts:169-181` and the fenced-code test at `:230-245`; run unchanged `test/look-stray.test.ts`, `test/look-shape.test.ts`; read only `test/fixtures/look-proof-tokens.json`

**Interfaces:**
- Consumes: `ROLE_VALUES`, `LEAVING`, `NOT_NEUTRAL`, `PALETTE` (Task 2).
- Consumes from the proof tool (step 1): `import { FAMILIES } from '../scripts/look-proof/measure.mjs'`, a record of family name to JSON keys; `test/fixtures/look-proof-tokens.json`, a token file in the real file's shape whose 21 tokens (the 19 `FAMILIES` keys plus `accent` and `ink`) carry the design's values, the owner's light values included.
- Produces CSS names for steps 11, 14, 23 and 24: `--app-accent-mark`, `--app-success-soft`, `--app-on-mark`, `--app-p1` to `--app-p6`, `--app-p-stone`, each with `-letter` and `-band` (for stone: `--app-p-stone-letter`, `--app-p-stone-band`).

The hue roles (all `appOnly: true` except `accent`, `green`, `red`):

| Key | vars | Light | Dark |
|---|---|---|---|
| accentMark | app-accent-mark | #D0507F | #EB84BB |
| accent | app-accent, app-attention | #A63864 | #EB84BB |
| accentSoft | app-accent-soft | #FCDFE9 | #4F253C |
| green | app-success | #4D9351 | #7BC27E |
| greenSoft | app-success-soft | #DBF3DB | #1B381C |
| red | app-danger | #A91610 | #F55F5E |
| onMark | app-on-mark | #0C0C0D | #0C0C0D |
| slot1 | app-p1 | #008F90 | #2CC5C5 |
| slot2 | app-p2 | #C56604 | #E49C59 |
| slot3 | app-p3 | #4C82C6 | #79B1F9 |
| slot4 | app-p4 | #A27E00 | #EACB6C |
| slot5 | app-p5 | #00608B | #A3E0EF |
| slot6 | app-p6 | #90643C | #F9DEC2 |
| slotStone | app-p-stone | #626262 | #828282 |
| slot1Letter, slot2Letter, slot3Letter, slot4Letter | app-p1-letter, app-p2-letter, app-p3-letter, app-p4-letter | #0C0C0D | #0C0C0D |
| slot5Letter, slot6Letter, slotStoneLetter | app-p5-letter, app-p6-letter, app-p-stone-letter | #FFFFFF | #0C0C0D |
| slot1Band, slot2Band, slot3Band | app-p1-band, app-p2-band, app-p3-band | #D4F6F6, #FFE6CE, #DCF1FF | #173837, #402D1D, #243345 |
| slot4Band, slot5Band, slot6Band, slotStoneBand | app-p4-band, app-p5-band, app-p6-band, app-p-stone-band | #FAEECE, #C3E7FF, #EDDACA, #EEEEEE | #443C24, #324245, #49423B, #232323 |

The light values of gold, sky, sand and stone, their letters and their bands are the ones the owner chose on 2026-12-25 (design 5: Choice B, Project marks, Quiet bars). The gold and stone bands follow K44's light formula (OKLCH lightness .95, 35% of the chroma, hue kept); the sky and sand bands are the design's fixed values. Every slot, letter and band is hex in both the JSON and the CSS. The CSS declares `--app-p1-letter` to `--app-p4-letter` once, in the light block, as `#0c0c0d` (the same in both themes), and `--app-p5-letter`, `--app-p6-letter` and `--app-p-stone-letter` in both blocks: `#ffffff` in the light block, `#0c0c0d` in the dark block. Letter contrast on the disc: light 4.96, 4.91, 4.95, 5.14 (dark letter on teal, orange, blue, gold) and 6.89, 5.15, 6.10 (white on sky, sand, stone); dark 9.22, 8.56, 8.82, 12.34, 13.47, 15.13, 5.09. Also: `ink.vars` becomes `['app-text', 'app-focus', 'app-link']` and the CSS writes `--app-focus: var(--app-text); --app-link: var(--app-text);`; `--app-attention: var(--app-accent)` stays; `--app-action-secondary` is deleted from the CSS and the JSON (no rule reads it); `outcome` takes #4D9351 and #7BC27E.

New top-level `about` (exact): "Agent Inbox's look: each token's colour, gradient or shadow in light and dark, plus corners, spacing, type, motion and layout. The app set follows the One at a time design (docs/superpowers/specs/2026-12-23-one-at-a-time-design.md, section 5) and leaves the Bundle suite's shared set: it keeps the light ground (page here), card, inks, onPrimary and the pink accent, while its dark surfaces and hairline, light inset and hairlines, light pink mark, green, red, and type and corner scales differ. Tokens the suite has no role for are marked appOnly. A token marked leaving is deleted by the branch it names. landingPage keeps a frozen copy of the earlier set for the website. Each token's vars lists the --app-* variables in public/style.css it drives; test/look-tokens.test.ts fails when this file and the stylesheet disagree."

- [ ] **Step 1: Write the failing tests.**
  - `test/look-tokens.test.ts`:
    - `ROLE_VALUES` gains the 28 keys of the hue table (grouped rows split into their keys), and `ink`'s `vars` become `['app-text', 'app-focus', 'app-link']`.
    - `pins the owner's light slot colours, letters and bands` (Review Focus 5): `expect(look.tokens.slot4.light).toBe('#A27E00')`, `slot5` `'#00608B'`, `slot6` `'#90643C'`, `slotStone` `'#626262'`; `slot1Letter` to `slot4Letter` have light and dark `'#0C0C0D'`; `slot5Letter`, `slot6Letter` and `slotStoneLetter` have light `'#FFFFFF'` and dark `'#0C0C0D'`; `slot4Band` light `'#FAEECE'`, `slot5Band` `'#C3E7FF'`, `slot6Band` `'#EDDACA'`, `slotStoneBand` `'#EEEEEE'`. In the CSS: `blocks.light['--app-p4']` is `'#a27e00'`, `'--app-p5'` `'#00608b'`, `'--app-p6'` `'#90643c'`, `'--app-p-stone'` `'#626262'`; `blocks.light['--app-p1-letter']` to `['--app-p4-letter']` are `'#0c0c0d'` and the dark block declares none of the four; `blocks.light['--app-p5-letter']`, `['--app-p6-letter']` and `['--app-p-stone-letter']` are `'#ffffff'` and the same three in `blocks.dark` are `'#0c0c0d'`; `blocks.light['--app-p4-band']` is `'#faeece'`, `'--app-p5-band'` `'#c3e7ff'`, `'--app-p6-band'` `'#eddaca'`, `'--app-p-stone-band'` `'#eeeeee'`.
    - `names every key the proof tool's colour families read` (P19): `for (const key of Object.values(FAMILIES).flat()) expect(look.tokens[key], key).toBeDefined()`.
    - `agrees with the proof tool's fixture on every family colour` (Review Focus 5): `const fixture = JSON.parse(readRepo('test/fixtures/look-proof-tokens.json'))`; `expect(Object.keys(fixture.tokens)).toEqual(expect.arrayContaining(Object.values(FAMILIES).flat()))`; then `for (const [key, want] of Object.entries(fixture.tokens)) expect({ light: look.tokens[key]?.light, dark: look.tokens[key]?.dark }, key).toEqual({ light: want.light, dark: want.dark })`, so all 21 fixture tokens (the 19 family keys plus `accent` and `ink`) match the real file value by value.
  - `test/theme.test.ts`:
    - `PALETTE` gains `app-accent-mark`, `app-accent`, `app-accent-soft`, `app-success`, `app-success-soft`, `app-danger`, `app-on-mark`, light and dark, lower case.
    - In `carries the suite palette in both appearances`, the "one accent" loop becomes: `app-link` and `app-focus` resolve to the value of `app-text`; `app-attention` resolves to the value of `app-accent`; and in light `app-accent-mark` differs from `app-accent`.
    - `keeps marks at 3 to 1 on card and page, and letters at 4.5 to 1` (Review Focus 5): for each appearance, `app-success` and `app-accent-mark` on `app-surface` and `app-bg` at least 3; each of `app-p1` to `app-p6` and `app-p-stone` on `app-surface` and `app-bg` at least 3 in both themes, no slot skipped (the lowest: light gold on page 3.31, light teal, orange and blue on page 3.43, 3.46, 3.44; dark stone on card 4.53); `app-on-mark` on `app-accent-mark` at least 4.5; each slot's own letter, `app-p1-letter` to `app-p6-letter` and `app-p-stone-letter`, on its slot at least 4.5 in both themes (the lowest: light orange 4.91, dark stone 5.09).
    - `keeps words at 4.5 to 1 on the soft pills, and red words on card and inset`: `app-text` on `app-accent-soft` and on `app-success-soft`; `app-danger` on `app-surface` and on `app-inset`; each at least 4.5 (the lowest is 4.57, dark red on inset).
    - The fenced-code test (lines 230-245) drops only `expect(rules).toContain('var(--app-success)')`; the other six `toContain` lines and the system-colour check stay.
- [ ] **Step 2: Run** `npx vitest run test/look-tokens.test.ts test/theme.test.ts`. Expect FAIL: the hue values, the light slot letters and bands, the `FAMILIES` keys, the fixture agreement and the link and focus aliases.
- [ ] **Step 3: Implement** the JSON keys, `about`, both blocks' hue declarations and the `test/look-css.ts:3` comment.
- [ ] **Step 4: Run** `npx vitest run test/look-tokens.test.ts test/theme.test.ts test/look-stray.test.ts test/look-shape.test.ts test/editorial-shell.test.ts` and `npm run typecheck`. Expect PASS. `look-shape`'s accent-text test still passes: no rule changed, and `--app-link` users were already on its list.
- [ ] **Step 5: Commit** `look: one pink mark, the green and red marks, and six project slots with stone`.

### Task 4: materials: shadows, rims, key caps and drawn marks

Carries out step 4, T4.1, T4.2 and T4.3 for section 2.2 of the build decisions; rulings K25, K26 (already in Task 2's `stepAnswerRecHover`), K27, K28.

**Files:**
- Modify: `design/look-tokens.json` (`tokens`, 39 new keys)
- Modify: `public/style.css` (both blocks)
- Test: `test/look-tokens.test.ts`; run unchanged `test/look-stray.test.ts`, `test/theme.test.ts`, `test/motion-css.test.ts`

**Interfaces:**
- Consumes: `ROLE_VALUES`, `LEAVING` (Tasks 2-3); the neutral check (Task 2) now also covers every literal below.
- Produces: `const MATERIAL_VALUES: Record<string, { light: string; dark: string; vars: string[] }>` in `test/look-tokens.test.ts`, and the CSS names in the `vars` column, which steps 7 to 26 read.

All keys are `appOnly: true`. "Same" means the light value is the dark value written again in the JSON, and the CSS declares it once, in the light block. Upper-case hex as written here goes into the JSON; the CSS writes it lower case.

| Key | vars | Dark | Light |
|---|---|---|---|
| float | app-float | `0 32px 80px -16px rgba(0,0,0,.85), 0 12px 28px -12px rgba(0,0,0,.6)` | `0 32px 80px -20px rgba(0,0,0,.30), 0 10px 24px -12px rgba(0,0,0,.16)` |
| floatSm | app-float-sm | `0 18px 40px -12px rgba(0,0,0,.8)` | `0 16px 36px -12px rgba(0,0,0,.26)` |
| rim | app-rim | `inset 0 1px 0 rgba(255,255,255,.08), inset 0 0 0 1px rgba(255,255,255,.06)` | `inset 0 0 0 1px rgba(0,0,0,.06)` |
| cardRing | app-card-ring | `none` | `inset 0 0 0 1px rgba(0,0,0,.045)` |
| sheetShadow | app-sheet-shadow | `inset 1px 0 0 var(--app-border), -28px 0 64px -24px rgba(0,0,0,.7)` | `inset 1px 0 0 var(--app-border), -28px 0 64px -24px rgba(0,0,0,.22)` |
| railCurrent | app-rail-current | #2A2A2A | #FFFFFF |
| railCurrentShadow | app-rail-current-shadow | `inset 0 1px 0 rgba(255,255,255,.07), 0 4px 10px -4px rgba(0,0,0,.8)` | `0 3px 8px -3px rgba(0,0,0,.22)` |
| railHover | app-rail-hover | #1A1A1A | #F6F6F6 |
| switchTrack | app-switch-track | #1A1A1A | #DEDEDE |
| switchChosen | app-switch-chosen | #2A2A2A | #FFFFFF |
| switchChosenCard | app-switch-chosen-card | #3C3C3C | #FFFFFF |
| switchChosenShadow | app-switch-chosen-shadow | `inset 0 1px 0 rgba(255,255,255,.07), 0 2px 6px -2px rgba(0,0,0,.6)` | `0 2px 6px -2px rgba(0,0,0,.22)` |
| rowSelected | app-row-selected | #2A2A2A | #FFFFFF |
| rowSelectedShadow | app-row-selected-shadow | `none` | `0 1px 2px rgba(0,0,0,.06)` |
| rowHover | app-row-hover | #1A1A1A | #F8F8F8 |
| logoShine | app-logo-shine | `linear-gradient(180deg, rgba(255,255,255,.34), rgba(255,255,255,.08) 50%, rgba(0,0,0,.06))` | same |
| logoShadow | app-logo-shadow | `inset 0 1px 0 rgba(255,255,255,.45), inset 0 -1px 0 rgba(0,0,0,.18), 0 2px 0 rgba(0,0,0,.35), 0 6px 14px -6px rgba(0,0,0,.7)` | `inset 0 1px 0 rgba(255,255,255,.45), inset 0 -1px 0 rgba(0,0,0,.14), 0 1px 0 rgba(0,0,0,.1), 0 5px 10px -5px rgba(0,0,0,.35)` |
| badgeShine | app-badge-shine | `linear-gradient(180deg, rgba(255,255,255,.38), rgba(255,255,255,0) 70%)` | same |
| badgeShadow | app-badge-shadow | `0 0 0 2px var(--app-bg), inset 0 1px 0 rgba(255,255,255,.45), 0 3px 6px 1px rgba(0,0,0,.5)` | `0 0 0 2px var(--app-bg), inset 0 1px 0 rgba(255,255,255,.45), 0 2px 4px rgba(0,0,0,.18)` |
| keyFill | app-key | `linear-gradient(180deg, rgba(255,255,255,.20) 0%, rgba(255,255,255,.09) 48%, rgba(255,255,255,.06) 100%)` | `linear-gradient(180deg, #FFFFFF 0%, #FBFBFB 50%, #EFEFEF 100%)` |
| keyShadow | app-key-shadow | `inset 0 1px 0 rgba(255,255,255,.30), inset 0 0 0 1px rgba(255,255,255,.08), inset 0 -2px 0 rgba(0,0,0,.22), 0 2px 0 rgba(0,0,0,.55), 0 6px 12px -4px rgba(0,0,0,.7)` | `inset 0 1px 0 #FFFFFF, inset 0 0 0 1px rgba(0,0,0,.10), inset 0 -2px 0 rgba(0,0,0,.06), 0 2px 0 rgba(0,0,0,.07), 0 5px 10px -4px rgba(0,0,0,.22)` |
| keyRecFill | app-key-rec | `linear-gradient(180deg, #FFFFFF 0%, #F4F4F4 46%, #DCDCDC 100%)` | `linear-gradient(180deg, #4A4A4A 0%, #262626 46%, #141414 100%)` |
| keyRecInk | app-key-rec-ink | #141414 | #FFFFFF |
| keyRecShadow | app-key-rec-shadow | `inset 0 1px 0 #FFFFFF, inset 0 -2px 0 rgba(0,0,0,.16), 0 2px 0 rgba(0,0,0,.6), 0 8px 18px -6px rgba(0,0,0,.85)` | `inset 0 1px 0 rgba(255,255,255,.28), inset 0 -2px 0 rgba(0,0,0,.3), 0 2px 0 rgba(0,0,0,.18), 0 8px 16px -6px rgba(0,0,0,.45)` |
| hintFill | app-hint | `linear-gradient(rgba(255,255,255,.14), rgba(255,255,255,.06))` | `linear-gradient(#FFFFFF, #F2F2F2)` |
| hintInk | app-hint-ink | #D0D0D0 | #525252 |
| hintShadow | app-hint-shadow | `inset 0 1px 0 rgba(255,255,255,.22), inset 0 0 0 1px rgba(255,255,255,.06), 0 1px 0 rgba(0,0,0,.7), 0 3px 6px -2px rgba(0,0,0,.6)` | `inset 0 0 0 1px rgba(0,0,0,.10), inset 0 -1px 0 rgba(0,0,0,.06), 0 1px 0 rgba(0,0,0,.06), 0 3px 5px -2px rgba(0,0,0,.16)` |
| tileRecShadow | app-tile-rec-shadow | `inset 0 1px 0 rgba(255,255,255,.06)` | `0 0 0 1px rgba(0,0,0,.07), 0 6px 16px -8px rgba(0,0,0,.22)` |
| scrimFilter | app-scrim-filter | `blur(18px) saturate(.25)` | same |
| launcherTileShadow | app-launcher-tile-shadow | `0 10px 22px -12px rgba(0,0,0,.9), inset 0 1px 0 rgba(255,255,255,.05)` | `0 8px 18px -12px rgba(0,0,0,.35)` |
| launcherChosenShadow | app-launcher-chosen-shadow | `0 18px 34px -12px rgba(0,0,0,.9), 0 4px 10px -4px rgba(0,0,0,.6)` | `0 16px 30px -12px rgba(0,0,0,.32), 0 3px 8px -3px rgba(0,0,0,.12)` |
| resultIconShadow | app-result-icon-shadow | `inset 0 1px 0 rgba(255,255,255,.07), 0 4px 10px -5px rgba(0,0,0,.8)` | `0 0 0 1px rgba(0,0,0,.05), 0 3px 8px -4px rgba(0,0,0,.25)` |
| launcherRowShadow | app-launcher-row-shadow | `0 10px 22px -12px rgba(0,0,0,.9), inset 0 1px 0 rgba(255,255,255,.07)` | `0 10px 22px -12px rgba(0,0,0,.3)` |
| hatch | app-hatch | `repeating-linear-gradient(-45deg, color-mix(in srgb, var(--app-text-soft) 40%, transparent) 0 1.5px, transparent 1.5px 5px)` | the same with `34%` |
| needsDot | app-needs-dot | `radial-gradient(circle, var(--app-surface) 1.7px, transparent 1.8px) center / 100% 100% no-repeat` | same |
| partly | app-partly | `repeating-linear-gradient(135deg, var(--app-success) 0 3px, color-mix(in srgb, var(--app-success) 22%, var(--app-surface)) 3px 6px)` | same |
| half | app-half | `linear-gradient(90deg, var(--app-success) 50%, transparent 50%)` | same |
| missingDots | app-missing-dots | `radial-gradient(circle, var(--app-danger) 1.1px, transparent 1.2px) 0 50% / 4px 4px repeat-x` | same |
| naLine | app-na-line | `linear-gradient(var(--app-edge), var(--app-edge)) center / 100% 1.5px no-repeat` | same |

(This table lists dark first, as the design's tables do; the JSON fields stay `light` then `dark`.) `quiet` and `quietHover` from the same section of the decisions are already in Task 2.

- [ ] **Step 1: Write the failing tests** in `test/look-tokens.test.ts`:
  - `pins every material to the specification`: the same comparison as `pins every colour role`, over `MATERIAL_VALUES` (the 39 rows above).
  - `pins every token`: every key of `look.tokens` is in `ROLE_VALUES` or `MATERIAL_VALUES`, or `tokens.<key>` is in `LEAVING`.
- [ ] **Step 2: Run** `npx vitest run test/look-tokens.test.ts`. Expect FAIL: 39 keys missing.
- [ ] **Step 3: Implement** the 39 JSON keys and their CSS declarations.
- [ ] **Step 4: Run** `npx vitest run test/look-tokens.test.ts test/look-stray.test.ts test/theme.test.ts test/motion-css.test.ts` and `npm run typecheck`. Expect PASS; `look-stray`'s colour-mix test passes because `hatch` and `partly` mix only variables, `transparent` and percentages, and the neutral check passes on every literal above.
- [ ] **Step 5: Commit** `look: the floating shadows, rims, key caps, shine and drawn marks as tokens`.

### Task 5: corners, spacing and type, and DESIGN.md's token table

Carries out step 4, T4.1-T4.3 (scales; `test/look-shape.test.ts` alternations with leaving names), T4.4 (`test/dashboard-tokens.test.ts` token list), T4.6 (DESIGN.md); rulings K3 (scale names), K14, K15, K16 (22 px leaves the scale), K17, K20, K21, K23, K35, S44.

**Files:**
- Modify: `design/look-tokens.json:59-84` (`corners`, `spacing`, `type`)
- Modify: `public/style.css:7-26` (type, spacing and corner declarations and their two comments)
- Modify: `DESIGN.md:61-81`
- Modify: `test/look-css.ts` (one helper)
- Test: `test/look-tokens.test.ts:16-17, 84-90, 104-109` and `LEAVING`; `test/look-shape.test.ts:22-53`; `test/dashboard-tokens.test.ts:22-37, 61`; run unchanged `test/look-landing.test.ts`, `test/motion-css.test.ts`, `test/editorial-shell.test.ts`

**Interfaces:**
- Consumes: `LEAVING`, `leavingMarks` (Task 2).
- Produces in `test/look-css.ts`: `export type Scale = Record<string, number | string | Record<string, string>>`; `export function scaleEntries(section: Scale): [string, number | string][]` (every entry except `about` and `leaving`); `LookFile.corners`, `.spacing`, `.type` typed `Scale`.
- Extends `leavingMarks` in `test/look-tokens.test.ts`: it also maps `<section>.<key>` to the branch for each entry of the `leaving` map inside `corners`, `spacing` and `type` (an entry whose value satisfies `typeof v === 'object' && v !== null`).
- Produces in `test/look-shape.test.ts`: `const RADIUS = new RegExp(...)` and `const SIZE = new RegExp(...)` built from `scaleEntries(readLookFile().corners)` and `.type` keys, so steps 15 and 18 delete a JSON key and its test entry only.
- Produces the scale names steps 6 to 26 use (below).

JSON (key: px), in this order:
- `corners`: `panel` 26, `tile` 18, `menu` 16, `result` 14, `control` 12, `key` 11, `small` 10, `hint` 7, `lane` 6, `seg` 3, `field` 20, `reply` 22, `pill` 999, `card` 12, `window` 16, and `"leaving": { "card": "look/1-corners", "window": "look/1-corners" }`. New `about`: "px; CSS --radius-<name>. Panels, cards and lists 26, insets and answer tiles 18, menus 16, result rows 14, controls and rows 12, answer keys 11, the logo and tips 10, hint keys 7, timeline pills 6, plan segments 3, fields 20 (22 beside a tall pill), pills 999. 50% stays for discs, dots and a toggle's knob; the guide sheet is square."
- `spacing`: `"1"` 4, `"2"` 8, `"3"` 12, `"4"` 16, `"5"` 24, `"6"` 32, `"6px"` 6, `"10px"` 10, `"14px"` 14, `"18px"` 18, `"22px"` 22. `about` adds: "The steps named by their size sit between the 4-pt steps."
- `type`: `count` 11, `small` 12, `meta` 13, `body` 14, `lead` 15, `title` 17, `unit` 18, `ask` 19, `field` 20, `ask-title` 26, `page` 28, `queue` 34, `plan-figure` 44, `display` 46, `tag` 11, `lane` 28, and `"leaving": { "tag": "look/1-sizes", "lane": "look/1-sizes" }`. New `about`: "px; CSS --fs-<name>. System font, one scale, nothing under 11; body is 14. A disc's drawn letter (9 px) is outside this scale."

CSS: each entry as `--radius-<key>: <n>px;`, `--sp-<key>: <n>px;`, `--fs-<key>: <n>px;` in the light block, one per line. The comment before the type lines becomes "Type: one scale on the system font, nothing under 11px; tag and lane are leaving.", the one before the spacing lines (line 15) "Spacing: the 4-pt steps, and the steps between them named by their size. Layout sizes below are not spacing steps." and the one before the corners "Corners: the One at a time scale; card and window are leaving."

`LEAVING` gains `'corners.card': 'look/1-corners'`, `'corners.window': 'look/1-corners'`, `'type.tag': 'look/1-sizes'`, `'type.lane': 'look/1-sizes'`.

`TOKENS` in `test/dashboard-tokens.test.ts` lists, with their `px` values, every `--fs-*` and `--sp-*` and `--radius-*` name above (16, 11 and 15 names) plus `'--lane-gap': '56px'`. Its DESIGN.md test (lines 47-51) is unchanged in logic. The test title at line 61 becomes `go compact under 900px: headers at --fs-page and a 40px lane gap` (its assertion is unchanged; on look/1 the compact headers are 28 until step 15, S44).

DESIGN.md, lines 61-81: keep the heading and the bold sentence "**New CSS uses these tokens, not literal sizes**" word for word. Replace "The Dashboard uses it first; other views move to it as they are reworked." with "The scale follows the One at a time design; a token marked leaving below goes once its last rule has moved." The table becomes these rows (Token, Value, Use):

| Token | Value | Use |
|---|---|---|
| `--fs-count` | 11px | counts |
| `--fs-small` | 12px | hint key caps and count pills |
| `--fs-meta` | 13px | meta lines, table headers |
| `--fs-body` | 14px | body text, table rows |
| `--fs-lead` | 15px | lead lines |
| `--fs-title` | 17px | section and top-bar titles (600), the answer key digit (700) |
| `--fs-unit` | 18px | a display figure's grey units |
| `--fs-ask` | 19px | a session's ask, a plan's waiting step (500) |
| `--fs-field` | 20px | the launcher field |
| `--fs-ask-title` | 26px | an ask's title |
| `--fs-page` | 28px | in-page titles, shares, Dashboard region headers |
| `--fs-queue` | 34px | the queue count |
| `--fs-plan-figure` | 44px | a session's plan figure |
| `--fs-display` | 46px | display figures (500) |
| `--fs-tag`, `--fs-lane` | 11px, 28px (`--fs-lane` is `--fs-page` when the Dashboard is under 900px wide) | leaving: today's tags and Dashboard region headers |
| `--sp-1` … `--sp-6` | 4, 8, 12, 16, 24, 32px | gaps and padding |
| `--sp-6px`, `--sp-10px`, `--sp-14px`, `--sp-18px`, `--sp-22px` | 6, 10, 14, 18, 22px | the steps between |
| `--radius-panel`, `--radius-tile`, `--radius-menu`, `--radius-result` | 26, 18, 16, 14px | cards, panels and lists; insets and answer tiles; menus; result rows |
| `--radius-control`, `--radius-key`, `--radius-small`, `--radius-hint` | 12, 11, 10, 7px | controls and rows; answer keys; the logo and tips; hint keys |
| `--radius-lane`, `--radius-seg`, `--radius-field`, `--radius-reply`, `--radius-pill` | 6, 3, 20, 22px, 999px | timeline pills; plan segments; fields; a field beside a tall pill; pills |
| `--radius-card`, `--radius-window` | 12, 16px | leaving: today's cards and windows |
| `--lane-gap` | 56px (40px when the Dashboard is under 900px wide) | space between Dashboard regions |

(The `…` in the spacing row is today's character; keep it.)

- [ ] **Step 1: Write the failing tests.**
  - `test/look-tokens.test.ts`: replace `entries` (lines 16-17) with `scaleEntries`; `uses the steps of the scales and nothing else` (lines 104-109) expects spacing `[4, 8, 12, 16, 24, 32, 6, 10, 14, 18, 22]`, type `[11, 12, 13, 14, 15, 17, 18, 19, 20, 26, 28, 34, 44, 46, 11, 28]`, corners `[26, 18, 16, 14, 12, 11, 10, 7, 6, 3, 20, 22, 999, 12, 16]`; `LEAVING` gains the four scale entries.
  - `test/look-shape.test.ts`: lines 25 and 34 use `RADIUS`; the sample on line 32 (`a raw radius is caught`) writes `var(--radius-panel)` where it writes `var(--radius-card)`, so deleting `corners.card` in step 18 leaves its expected `['7px', '0 999px 999px 0']` true; line 41 uses `SIZE` (`^(?:<SIZE>|inherit|0)$`); `nothing is below 11px` (lines 50-53) iterates `scaleEntries(...type)`. New test `a radius or size name the token file does not hold is caught` (Review Focus 1): `'a { border-radius: var(--radius-gone); }'` leaves `var(--radius-gone)` after removing `RADIUS` matches, and `var(--fs-gone)` does not match the size pattern, while `var(--radius-panel)` and `var(--fs-ask-title)` do.
  - `test/dashboard-tokens.test.ts`: `TOKENS` as above.
- [ ] **Step 2: Run** `npx vitest run test/look-tokens.test.ts test/look-shape.test.ts test/dashboard-tokens.test.ts`. Expect FAIL: the scale lists, the leaving marks, `--radius-panel` and `--fs-ask-title` not declared, `scaleEntries` missing.
- [ ] **Step 3: Implement** `scaleEntries` and `Scale`, the `leavingMarks` extension, the three JSON sections, the CSS lines and DESIGN.md.
- [ ] **Step 4: Run** `npx vitest run test/look-tokens.test.ts test/look-shape.test.ts test/dashboard-tokens.test.ts test/look-landing.test.ts test/motion-css.test.ts test/editorial-shell.test.ts` and `npm run typecheck`. Expect PASS.
- [ ] **Step 5: Commit** `look: the One at a time corner, spacing and type scales`.

### Task 6: the proof run, and TODAY recorded again

Carries out step 4, T4.7; rulings P13, P20, sections 4.2 and 4.3 of the build decisions. Every value moved, so every case's findings are recorded again, once. No rule paints a project slot yet and no case turns `colours` or `cvd` on before step 24 (P14), so the project slots, the owner's light values included, add no `TODAY` line; the `cvd` exceptions for the light pairs the owner was told about and accepted (design 9, "Close colours") come with step 24.

**Files:**
- Modify: `test/look-proof-live.test.ts` (`TODAY`, keyed `<case>-<view>-<theme>-<size>` since step 2)
- Modify: `scripts/look-proof/README.md` (section "What each case fails on look/1")
- Test: `npm run test:look-proof` (runs `test/look-proof-live.test.ts` with the switch on)

**Interfaces:**
- Consumes from steps 1-3: `node scripts/look-proof/proof.mjs run --out <dir> --case <file>...`; one case file per case in `scripts/look-proof/cases/`; `TODAY` and its README section as step 2 leaves them; `colours` and `cvd` switched off in every case (P14).
- Produces: `TODAY` equal to what this run shows; the README section equal to `TODAY`.

The tool takes the first free port from 4400 to 4499 (`scripts/look-proof/env.mjs`, `PORT_RANGE`). Run Steps 1, 2 and 4 only when no other proof run or development copy uses that range, and never two runs at once.

- [ ] **Step 1: See the old list fail.** Run `npm run test:look-proof > "$TMPDIR/p4-live-before.txt" 2>&1` in the background and wait for it to exit (each combination may take up to 120 s). Expect FAIL: findings changed in nearly every combination (section 4.2 of the build decisions: finding 1's ratio changes, since selected rows are now solid pale pink, and green words in light may show at 3.74).
- [ ] **Step 2: Run the tool on every case.** `ls scripts/look-proof/cases/`, then `node scripts/look-proof/proof.mjs run --out "$TMPDIR/look-proof-out" --case scripts/look-proof/cases/<name>.json` with one `--case` per file listed, in the background with its output in `$TMPDIR/p4-proof.txt`, and wait for it to exit. Read only its last lines (the run folder and the report). Open the `home` pictures of `home-today` for This Mac in both themes and check the near-black dark page, the pink-free grey surfaces and the larger text. Copy no picture into the repository.
- [ ] **Step 3: Record.** Rewrite `TODAY` from the received lists in `$TMPDIR/p4-live-before.txt` (each failing combination's assertion shows them), and rewrite the README section to the same findings, grouped as step 2 left it. Write down, for the pull request text, each line removed, each line added and its cause, and for each added line the later step expected to remove it (from the table in "What this pull request needs from the others").
- [ ] **Step 4: Run** `npm run test:look-proof > "$TMPDIR/p4-live-after.txt" 2>&1` the same way. Expect PASS. Also run `npx vitest run test/look-proof-cases.test.ts test/look-proof-surfaces.test.ts` (no selector moved, so `surfaces --write` is not needed, P17). Expect PASS.
- [ ] **Step 5: Commit** `look: record every proof case's findings on the new tokens`.

Before review, the pull request text holds: what a person sees (every screen in the new colours, a near-black dark theme, larger body and meta text, 12 px control corners, rules otherwise as today, selected rows pale pink for now, compact Dashboard headers at 28); the output of every test file named in Tasks 1-5 and of `test/remote-offline.test.ts`; the proof run's case list and combination count; and the `TODAY` changes of Step 3.

---

## What this pull request needs from the others

From the proof tool (steps 1 to 3, merged into `look/1` first):

- Step 1: `FAMILIES` exported from `scripts/look-proof/measure.mjs` and declared in `measure.d.mts`, a record of family name to JSON token keys holding exactly pink `accentMark`, `accentSoft`; green `green`, `greenSoft`; red `red`; project `slot1` to `slot6`, `slotStone` and `slot1Band` to `slot6Band`, `slotStoneBand` (P19). If the `colours` check reads `design/look-tokens.json` at run time, it reads only `tokens.<key>.light` and `.dark` and ignores `leaving`, `appOnly` and the `leaving` maps inside `corners` and `type`. Also `test/fixtures/look-proof-tokens.json`, whose 21 tokens carry the design's values, the owner's light values of gold, sky, sand and stone and their bands included; Task 3 checks the real file against it.
- Step 2: `TODAY` in `test/look-proof-live.test.ts` keyed `<case>-<view>-<theme>-<size>` across every case, and a failing combination's assertion that prints the received findings; the README section "What each case fails on look/1", kept equal to `TODAY` (P9).
- Step 3: one case file per case in `scripts/look-proof/cases/` (`home-today`, `look-plans`, `look-find`, `look-agents`, `look-sheets`, `look-dialogs`, `look-calm`, `look-empty`, `look-offline`, and `look-cards` only if it could be seeded), with `colours` and `cvd` off (P14). `run` already takes `--case` more than once.

From the design: section 5 as amended with the owner's light values of 2026-12-25, in design pull request 825 ("design: the light values of gold, sky, sand and stone, as the owner chose"), which must merge before `look/1` is cut, since the Global Constraints quote it and commit `770303e1` does not hold it. Task 1 checks for it before it starts.

From later steps (each deletes a leaving name with its last use, its CSS lines and its `LEAVING` entry, K3): `look/1-strip` (step 6) removes `--line` from `windowColours.offlinePage` and the offline page; `look/1-cards` (7) deletes `elevated`, `soft`, `codeBorder` and the fenced-code test's `var(--app-soft)` and `var(--app-code-border)` lines; `look/1-floats` (8) the three shadows; `look/1-amber` (10) `amber` and `agent`; `look/1-green` (14) `outcome`; `look/1-sizes` (15) `type.tag`, `type.lane` and their `TOKENS` rows; `look/1-corners` (18) `corners.card`, `corners.window` and their `TOKENS` rows; `look/1-buttons` (20) `cellOutline`; `look/1-plan-marks` (26) `borderStrong`, leaving `LEAVING` empty. `look/1-docs` (5) rewrites the rest of DESIGN.md, whose colour table still shows today's values after this pull request; the project slots it adds take this pull request's values, light ones included.

Where an added `TODAY` line is expected to go (section 4.2 of the build decisions): surfaces and floating things in steps 7 and 8; selection in step 9; amber, teal and pink in steps 10 and 11; opacity in step 13; green words and the outcomes card in step 14; sizes and controls in steps 15 to 21; the reply box and moving rows in step 22.

From the coordinator: nothing. Commit subjects start with `look:` and carry no issue number; the pull request text names issue 818.

## Rulings made in this plan (the coordinator or the owner can change any)

1. Ruling: six tasks, split by role group, with the landing set first - each must leave every named test file green, and renaming `ground` before the landing set has its own copy would break `test/look-landing.test.ts` - cost if wrong: one more review than the decisions' seven sub-tasks suggest. (our call)
2. Ruling: each leaving alias gets its own JSON key (`elevated`, `soft`, `codeBorder`, `borderStrong`, `outcome`) holding the resolved values, while the CSS writes `var(--target)` once in the light block, pinned by `ALIASES` - K3 lists keys, and `test/look-tokens.test.ts` compares the resolved CSS value with the JSON value - cost if wrong: values written twice in the JSON until the alias goes. (our call)
3. Ruling: a scale name leaves through a `leaving` map inside its section, and `LEAVING` keys are dotted paths (`tokens.amber`, `corners.card`) whose values are the deleting branch - K3 marks tokens, but scale entries are bare numbers read by five tests - cost if wrong: readers skip `leaving` through `scaleEntries`. (our call)
4. Ruling: the light bands of gold and stone are K44's formula on the owner's values (#FAEECE, #EEEEEE), while sky and sand take the design's fixed #C3E7FF and #EDDACA, all written as hex in the JSON and the CSS like the bands of slots 1 to 3 - design 5 Quiet bars fixes the sky and sand bands because at .95 they sat on the blue's and the orange's, and the coordinator's ruling C6 on the release 1 build decisions lists the same four - cost if wrong: none; a band is one JSON value and one CSS line. (the design says)
5. Ruling: page, card, inset, hairline, ink, ink2, ink3, accent, green, red and onPrimary carry no `appOnly`; every other key that is not leaving is `appOnly: true`; leaving keys keep today's marking - design 6 names the new app-only tokens and these eleven are the suite's roles under the new names - cost if wrong: a flag flipped when the handbook page changes. (our call)
6. Ruling: `test/look-shape.test.ts` builds its radius and size patterns from the JSON keys - a PR that deletes a leaving scale name then fails on any rule still using it (K43's risk), and later PRs never edit the patterns (which is why the `a raw radius is caught` sample moves to `--radius-panel`, a name no step deletes) - cost if wrong: none, since the CSS must declare exactly the JSON's names. (our call)
7. Ruling: `TOKENS` in `test/dashboard-tokens.test.ts` lists every `--fs-*`, `--sp-*` and `--radius-*` name - O7 says `look/1-corners` removes names from that list, which holds only if corners are in it - cost if wrong: four more DESIGN.md rows. (the decisions say, O7)
8. Ruling: `test/theme.test.ts` keeps no leaving name in its palette or contrast lists, so step 26's listed "border-strong entries" edit finds nothing there; the fenced-code test keeps its `var(--app-soft)` and `var(--app-code-border)` lines for step 7 - K33 replaces the border-strong and outline checks with edge checks - cost if wrong: none. (our call; differs from the decisions' T26.2 test list)
9. Ruling: the neutral check scans every colour literal in every token outside a named hue list, rather than a list of neutral roles - design 5 says every surface, line and shadow is neutral, and shadows and gradients carry literals too - cost if wrong: a future hue token must join `NOT_NEUTRAL`. (the design says)
10. Ruling: each slot keeps its own letter token (`slot1Letter` to `slot6Letter`, `slotStoneLetter`; CSS `--app-p1-letter` to `--app-p6-letter`, `--app-p-stone-letter`), written as hex rather than as one shared letter colour or an alias of `--app-on-mark`: slots 1 to 4 are #0C0C0D in both themes, declared once in the light block, and slots 5, 6 and stone are #FFFFFF in light and #0C0C0D in dark, declared in both blocks; theme's letter check reads each slot's own token on its slot, and its mark check covers every slot in both themes - design 5 Project marks makes the light letter white on sky, sand and stone, where #0C0C0D gives 2.84, 3.79 and 3.21, so K33's "#0C0C0D at least 4.5 on every slot" cannot hold and a shared token would need an override in every rule that draws a disc - cost if wrong: four letter tokens that could have been aliases of `--app-on-mark`. (our call; differs from the decisions' K33)
11. Ruling: `primary` and `toolClaudeCode` are written as hex, not as aliases of ink - they are separate roles in design 5 that may part later - cost if wrong: none. (our call)
12. Ruling: the offline page's `--button` takes the quiet grey (#DEDEDE, #2A2A2A) now, while its border stays until step 6 - K31 maps `--button` to quiet in this step - cost if wrong: a light Retry button reads grey with a faint line for a few PRs on look/1 only. (the decisions say)
13. Ruling: the design asks that "every colour, gradient and shadow in section 5 and spec.md 1 and 3 becomes a named token", while K25 leaves out spec 1.4's per-project by-tool steps and Home's 24-hour band; this plan follows K25 - the design's sentence ends "so `test/look-tokens.test.ts` and `test/look-stray.test.ts` pass", which only colours a rule uses need, and the dark values are formulas the design marks "values our call"; design 5 now fixes the light by-tool steps of gold, sky and sand (#785C00, #8D6D00, #A27E00; #004261, #006591, #008AC4; #5A3204, #7E532A, #A3754D) and every light band, so the part of K25's reason that called them open in light no longer holds, but no rule paints them before release 5 or 8, so this plan still leaves them to the release that draws them - cost if wrong: about 30 token lines in release 5 or 8. (our call; a reading of the design)
14. Ruling: no test bans earlier light drafts by value; the owner's light values are pinned exactly instead, in `ROLE_VALUES`, in `pins the owner's light slot colours, letters and bands` and against the proof tool's fixture - the owner chose the light values on 2026-12-25 (design 5 Choice B), which ends M27's ban, and the coordinator's ruling C6 on the release 1 build decisions voids K29; the earlier ban list held all four chosen values (#A27E00, #00608B, #90643C and #626262), so a ban by value would forbid every decided light colour, while an exact pin already fails on any other value - cost if wrong: none. (the owner decided, design 5; differs from the decisions' M27)
15. Ruling: Task 6 records every new finding with the later step expected to remove it - P13 lets only this PR add lines, so the reviewer needs to see that each addition has an owner - cost if wrong: none. (our call)

Findings not taken: none. Every finding of both plan checks, the first check and the check of the owner's light values, was true and is applied above.

## Self-review notes

- Coverage of step 4: T4.1 in Tasks 1-5 (42 neutral, 11 leaving, 28 hue and 39 material keys, the scales, the landing set, `about`); T4.2 in Tasks 2-5; T4.3 in Tasks 1, 3, 4, 5; T4.4 in Tasks 2, 3, 5; T4.5 in Task 2; T4.6 in Task 5; T4.7 in Task 6. K18, K19, K22, K36-K40, K42 and K43 belong to other steps. Design 6's theme sentences map to Tasks 2 and 3.
- Every name a later task uses is defined in an Interfaces block: `LandingPage`, `LookToken.leaving`, `SUITE_ROLES`, `ROLE_VALUES`, `MATERIAL_VALUES`, `LEAVING`, `ALIASES`, `leavingMarks`, `PALETTE`, `NOT_NEUTRAL`, `Scale`, `scaleEntries`, `RADIUS`, `SIZE`, `TOKENS`; `FAMILIES` and `test/fixtures/look-proof-tokens.json` come from step 1.
- Every ratio the new contrast tests assert was computed from the tables (lowest: ink3 on hover 4.53 light; red on inset 4.57 dark; field edge on field 3.19 light; green on the page 3.26 light; of the slots, light gold on the page 3.31; dark stone on card 4.53; slot letters 4.91 light (orange) and 5.09 dark (stone)), so none fails on correct values. The 21 tokens of the proof fixture equal this plan's tables value by value.
- Every "Run:" names a file that exists at commit `770303e1` or that steps 1 to 3 create (the token fixture, the case files). The ten test files Tasks 1-5 name pass today (122 tests). Later PRs that delete a leaving name edit only the JSON, the CSS and `LEAVING`: the shape patterns come from the JSON and the radius sample uses `--radius-panel`. Each failing test a task names is new or is a rewrite of the test at the line range given.
- Each Review Focus line has its test in the owning task (Tasks 1, 2, 3, 5).
