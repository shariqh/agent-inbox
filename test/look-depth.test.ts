// The depth check: cards and lists sit one step above the page with no outer hairline (a 4.5% ring
// in light), insets a second step, and floating things take one deep shadow with a rim. jsdom never
// resolves var() and never matches @media, so these tests read the rules of public/style.css as text.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { allRules, blockBody, rule, topLevel } from './look-css.js'

const root = join(import.meta.dirname, '..')

/** public/style.css with every comment replaced by spaces, so offsets and line breaks stay where they were. */
const css = readFileSync(join(root, 'public', 'style.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '))

/** `css` with every @media and @container block cut out: the top-level rules only. */
const flat = topLevel(css)

/** The narrow layout's block. It still holds nested at-rules (the top bar's two bands, for two). */
const narrow = blockBody(css, '@media (max-width: 1279px)')

describe('the rule reader', () => {
  it('reads the last top-level rule, skips nested at-rules and keeps the narrow block whole', () => {
    const sample = '.a { color: red; }\n@media (x) { .a { color: blue; } }\n.a,\n  .b { margin: 0; }\n.a { color: green; }\n'
    expect(rule(sample, '.a')).toBe('color: green;')
    expect(rule(sample, '.a, .b')).toBe('margin: 0;')
    expect(rule(sample, '.c')).toBe('')
    expect(allRules(sample).map((r) => r.selector)).toEqual(['.a', '.a', '.a, .b', '.a'])
    expect(blockBody(sample, '@media (x)').trim()).toBe('.a { color: blue; }')
    expect(narrow).toMatch(/@container compact-masthead \(max-width: 899px\)/)
    expect(flat).not.toMatch(/@(media|container)\b/)
  })
})

// release 5 (S1, S7): the session is a page in Agents, not a card
const CARDS = ['.item, .board, .settings-list', '.nrow-card', '.dashboard-card', '.ma-card', '.ms-rows', '.ms-review', '.ms-card', '.chats-usage-block', '.sc', '.closed-banner', '.stalled-fold']

describe('cards (S3, S40)', () => {
  it.each(CARDS)('draws %s as a card: no outer hairline, the card fill, the ring', (selector) => {
    const body = rule(flat, selector)
    expect(body, selector).toMatch(/(?:^|;)\s*border: 0;/)
    expect(body, selector).toMatch(/background: var\(--app-surface\);/)
    expect(body, selector).toMatch(/box-shadow: var\(--app-card-ring\);/)
  })
  it('draws an expanded plan as a card, and a collapsed one on the page under a hairline', () => {
    expect(rule(flat, '#boards .board')).toMatch(/border-top: 1px solid var\(--app-border\);/)
    expect(rule(flat, '#boards .board')).toMatch(/box-shadow: none;/)
    const full = rule(flat, '#boards .board[data-form="full"]')
    expect(full).toMatch(/background: var\(--app-surface\);/)
    expect(full).toMatch(/box-shadow: var\(--app-card-ring\);/)
  })
  it('drops the Details group\'s rule and the opener chip\'s edge, keeping its width', () => {
    expect(rule(flat, '.card-context')).not.toMatch(/border-top:/)
    expect(rule(flat, '.card-links .src-chip')).toMatch(/border-color: transparent;/)
  })
  it('keeps Home\'s lanes as plain headings on the page, with no ring', () => {
    expect(rule(flat, '.dashboard .dashboard-card')).toMatch(/box-shadow: none;/)
  })
  // the Stalled fold's plan sets its own inset corner here, since its full form takes the panel corner
  it.each([
    ['.ms-review .ms-card', 'background: var(--app-inset); box-shadow: none;'],
    ['#boards .stalled-fold > .board[data-form="full"]', 'border-radius: var(--radius-tile); background: var(--app-inset); box-shadow: none;'],
  ])('draws %s, a card inside a card, as an inset', (selector, body) => {
    expect(rule(flat, selector)).toBe(body)
  })
})

describe('hover and state fills (K4)', () => {
  it.each(['.tab:hover', '.rail-tab:hover', '.gear:hover, .gear.active', '#keyboardHelp:hover', '.closed-projects-trigger:hover'])('%s hovers to the rail hover', (selector) => {
    expect(rule(flat, selector)).toMatch(/background: var\(--app-rail-hover\);/)
  })
  it('reads no removed surface name in a hover, focus, pressed, expanded or active rule', () => {
    const state = /:hover|:focus-visible|\[aria-expanded="true"\]|\.active\b|\[data-active="true"\]/
    const bad = allRules(css).filter((r) => state.test(r.selector) && /var\(--app-(elevated|soft)\)/.test(r.body)).map((r) => r.selector)
    expect(bad).toEqual([])
  })
})

describe('insets, chips, counts and the page (K4)', () => {
  it('reads no removed surface name anywhere in public/', () => {
    for (const file of ['style.css', 'app.js', 'index.html']) {
      expect(readFileSync(join(root, 'public', file), 'utf8'), file).not.toMatch(/--app-(elevated|soft)\b/)
    }
  })
  it.each(['.lb-owner, .relay-owner', '.nrow-owner', '.chip-neutral', '.action-owner', '.sp-child-state', '.sp-answered-tag', '.ma-badge, .map-badge', '.find-chip', '.linger-badge', '.src-chip', 'button.src-activity', '.mac-chip, .project-label-chip', '.nrow-change', '.nrow-glyph'])('%s is a chip on the raise step', (s) => {
    expect(rule(flat, s)).toMatch(/background: var\(--app-raise\);/)
  })
  it.each(['.linger-badge', '.src-chip', 'button.src-activity', '.mac-chip, .project-label-chip', '.launch-modes', '.nrow-change', '.nrow-glyph'])('%s keeps its 1px edge, clear, so its box holds and forced colours draw it', (s) => {
    expect(rule(flat, s)).toMatch(/(?:^|;)\s*border: 1px solid transparent;/)
    expect(rule(flat, s)).not.toMatch(/var\(--app-border\)/)
  })
  it('fills the Plan tag with the hover step under the pointer, as the Find chips', () => {
    expect(rule(flat, '.nrow-glyph:hover')).toBe('background: var(--app-hover); color: var(--app-text);')
  })
  it.each(['.src-chip.tone-issue', '.src-chip.tone-merged'])('%s puts no edge back', (s) => {
    expect(rule(flat, s)).toBe('color: var(--app-muted);')
  })
  it('keeps the stale and the red source chip unfilled, as they were', () => {
    expect(rule(flat, '.src-chip.tone-stale')).toBe('color: var(--app-muted); border-color: var(--app-border); opacity: .45; background: transparent;')
    expect(rule(flat, '.src-chip.tone-bad')).toMatch(/background: transparent;$/)
  })
  it.each(['.tab-count'])('%s is a count', (s) => expect(rule(flat, s)).toMatch(/background: var\(--app-count\);/))
  it('draws a mark\'s count as grey words with no fill (R7)', () => expect(rule(flat, '.rail-badge')).toMatch(/background: none;[^}]*color: var\(--app-muted\);/))
  it('puts the sidebar on the page ground and drops the tabs\' scroll shades', () => {
    expect(rule(flat, '.sidebar-shell')).toMatch(/background: var\(--app-bg\);/)
    expect(rule(flat, '.sidebar-shell')).toMatch(/border-right: 1px solid var\(--app-border\)/)
    expect(rule(narrow, '#tabs')).not.toMatch(/gradient/)
  })
  it.each(['.structured-code', '.sp-transcript-box', '.rs-confirm, .rs-made', '.connect-confirm', '.mac-approval', '.ma-json-text', '.mar-command'])('%s is an inset', (s) => {
    expect(rule(flat, s)).toMatch(/background: var\(--app-inset\);/)
  })
  it.each(['.ma-json-text', '.rs-confirm, .rs-made', '.connect-confirm', '.mac-approval'])('%s is an inset with no hairline', (s) => {
    expect(rule(flat, s)).toMatch(/(?:^|;)\s*border: 0;/)
  })
})

describe('edges (K7, K8, K43)', () => {
  it('reads no --app-code-border', () => expect(css).not.toMatch(/--app-code-border/))
  it('draws a code block as an inset with no border', () => {
    expect(rule(flat, '.structured-code')).toMatch(/(?:^|;)\s*border: 0;/)
    expect(rule(flat, '.structured-code')).toMatch(/background: var\(--app-inset\);/)
  })
  it.each(['.sp-appr', '.sp-transcript-box', '.sp-ask'])('draws %s as a borderless inset', (s) => {
    expect(rule(flat, s)).toMatch(/(?:^|;)\s*border: 0;/)
    expect(rule(flat, s)).toMatch(/background: var\(--app-inset\);/)
  })
  it('keeps no waiting edge on an ask, and draws the update notice\'s bar in the edge colour', () => {
    expect(rule(flat, '.sp-ask:has(.sp-ask-waiting)')).toBe('')
    expect(rule(flat, '.updates-notice')).toMatch(/border-left: 3px solid var\(--app-edge\);/)
  })
  it('reads no border-strong (K43)', () => {
    expect(css).not.toMatch(/var\(--app-border-strong\)/)
  })
})

describe('the dead wash (M12)', () => {
  it('reads no --wash', () => {
    expect(css).not.toMatch(/--wash\b/)
    expect(readFileSync(join(root, 'public', 'app.js'), 'utf8')).not.toMatch(/'--wash'/)
  })
})

describe('shadows (S4, K9)', () => {
  const FLOATS = [
    { sheet: 'flat', selector: '.dash-ribbon-tip' },
    { sheet: 'flat', selector: '.keyboard-status, .selection-copy-status, .link-open-status' },
    { sheet: 'flat', selector: '.rail-tip' },
  ] as const
  it('reads no --app-shadow name', () => expect(css).not.toMatch(/--app-shadow(-popover|-overlay)?\b/))
  it.each(FLOATS)('gives every floating thing its rim and no visible border: $selector', ({ sheet, selector }) => {
    const body = rule(sheet === 'flat' ? flat : narrow, selector)
    expect(body).toMatch(/box-shadow: var\(--app-float-sm\), var\(--app-rim\);/)
    expect(body).toMatch(/(?:^|;)\s*border: 0;/)
  })
  it('floats the age tip on an ask row with the rim, behind a clear 1px edge', () => {
    const body = rule(flat, '.nrow-asked::after')
    expect(body).toMatch(/border: 1px solid transparent;/)
    expect(body).toContain('box-shadow: var(--app-float-sm), var(--app-rim);')
    expect(body).not.toMatch(/color-mix/)
  })
  it('lifts dialogs and the Keys sheet with the deep float', () => {
    expect(rule(flat, '.lb-panel, .relay-panel, .mission-panel, .mission-detail-panel')).toMatch(/box-shadow: var\(--app-float\), var\(--app-rim\);/)
    expect(rule(flat, '.keyboard-panel')).toMatch(/box-shadow: var\(--app-float\), var\(--app-rim\);/)
  })
  it('lays the guide sheet on the sheet shadow and the current rail tab on its own', () => {
    expect(rule(flat, '.guide-sheet')).toMatch(/box-shadow: var\(--app-sheet-shadow\);/)
    expect(rule(flat, '.rail-tab[aria-selected="true"]')).toMatch(/box-shadow: var\(--app-rail-current-shadow\);/)
  })
  it.each(['.floating-search'])('rests %s with no shadow', (s) => {
    expect(rule(flat, s)).toMatch(/box-shadow: none;/)
  })
})

describe('scrims and the top bar (S5, S8, K28)', () => {
  it.each(['.lb-backdrop', '.relay-backdrop', '.mission-backdrop', '.mission-detail-backdrop', '.keyboard-backdrop', 'dialog::backdrop'])('%s is the shared scrim', (s) => {
    expect(rule(flat, s)).toMatch(/background: var\(--app-scrim\);/)
    expect(rule(flat, s)).toMatch(/backdrop-filter: var\(--app-scrim-filter\);/)
  })
  it('blurs nothing but a scrim', () => {
    for (const decl of css.match(/backdrop-filter:[^;]*/g) ?? []) expect(decl).toMatch(/^backdrop-filter: (var\(--app-scrim-filter\)|none)$/)
  })
  it('draws the top bar on the opaque page ground', () => {
    expect(rule(flat, '#topbar')).toMatch(/background: var\(--app-bg\);/)
    expect(rule(flat, '#topbar')).not.toMatch(/backdrop-filter/)
  })
})

describe('sheets and dialogs (S6, S7, S30, K22)', () => {
  it('draws every dialog as a lifted card at radius 26', () => {
    for (const s of ['.lb-panel, .relay-panel, .mission-panel, .mission-detail-panel', '.launch-dialog']) {
      const body = rule(flat, s)
      expect(body, s).toMatch(/(?:^|;)\s*border: 0;/)
      expect(body, s).toMatch(/border-radius: var\(--radius-panel\);/)
      expect(body, s).toMatch(/background: var\(--app-surface\);/)
    }
    for (const s of ['.lb-panel', '.relay-panel', '.mission-panel', '.mission-detail-panel']) expect(rule(flat, s), s).not.toMatch(/border|background|box-shadow/)
  })
  it('draws Plan flow\'s nodes and Handoffs\' cards as insets on the panel\'s own ground', () => {
    expect(rule(flat, '.relay-card, .mission-node, .mission-root-card')).toMatch(/border-color: transparent;[^}]*background: var\(--app-inset\);/)
    for (const s of ['.relay-lane', '.mission-graph']) expect(rule(flat, s), s).toMatch(/background: transparent;/)
  })
  it('makes the Keys sheet the frosted panel', () => {
    const body = rule(flat, '.keyboard-panel')
    expect(body).toMatch(/background: var\(--app-launcher-panel\);/)
    expect(body).toMatch(/border-radius: var\(--radius-panel\);/)
    expect(body).toMatch(/(?:^|;)\s*border: 0;/)
    expect(body).not.toMatch(/backdrop-filter/)
    expect(rule(flat, '.keyboard-foot')).toMatch(/border-top: 1px solid var\(--app-line2\);/)
  })
  it('squares the guide sheet', () => {
    expect(rule(flat, '.guide-sheet')).toMatch(/border: 0;[^}]*border-radius: 0;/)
  })
  // release 4 (K4): the launcher is the frosted panel with the deep float and its rim, as the Keys sheet is
  it('makes the launcher the frosted panel with the deep float, the same at every width', () => {
    const body = rule(flat, '.launcher')
    expect(body).toMatch(/background: var\(--app-launcher-panel\);/)
    expect(body).toMatch(/border-radius: var\(--radius-panel\);/)
    expect(body).toMatch(/(?:^|;)\s*border: 0;/)
    expect(body).toMatch(/box-shadow: var\(--app-float\), var\(--app-rim\);/)
    expect(body).not.toMatch(/backdrop-filter/)
    expect(rule(narrow, '.launcher')).toBe('')
    for (const s of ['.launcher-body', '.launcher-foot']) expect(rule(flat, s), s).toMatch(/border-top: 1px solid var\(--app-line2\);/)
  })
  it('uses no window corner any more', () => expect(css.replace(/--radius-window:[^;]*;/, '')).not.toMatch(/--radius-window/))
})

describe('selection (S9)', () => {
  it('rests a queue row on the page with no visible edge', () => {
    const body = rule(flat, '.nrow')
    expect(body).toMatch(/border: 1px solid transparent;/)
    expect(body).toMatch(/background: transparent;/)
    expect(rule(flat, '.nrow:hover')).toBe('background: var(--app-row-hover);')
  })
  it('lifts a selected or open row as a neutral tile', () => {
    for (const s of ['.nrow.selected, #needsYouList .nrow.selected', '.nrow[data-open="1"]']) {
      expect(rule(flat, s), s).toMatch(/border-color: transparent;/)
      expect(rule(flat, s), s).toMatch(/background: var\(--app-row-selected\);/)
      expect(rule(flat, s), s).toMatch(/box-shadow: var\(--app-row-selected-shadow\);/)
      expect(rule(flat, s), s).not.toMatch(/accent/)
    }
  })
  it('keeps a selected or open row\'s material under the pointer', () => {
    const at = (s: string) => flat.lastIndexOf(`\n${s} {`)
    expect(at('.nrow:hover')).toBeGreaterThan(-1)
    expect(at('.nrow:hover')).toBeLessThan(at('.nrow.selected, #needsYouList .nrow.selected'))
    expect(at('.nrow:hover')).toBeLessThan(at('.nrow[data-open="1"]'))
  })
  it('marks the current agent card with an edge ring, not pink', () => {
    expect(rule(flat, '.ma-card[aria-current="true"]')).toBe('box-shadow: inset 0 0 0 1px var(--app-edge);')
  })
})

describe('the rail (S10, K27)', () => {
  it.each([['flat', '.tab[aria-selected="true"]'], ['flat', '.rail-tab[aria-selected="true"]'], ['flat', '.gear.active']] as const)('lifts the current %s tab %s with the rail material and ink words', (sheet, s) => {
    const body = rule(sheet === 'flat' ? flat : narrow, s)
    expect(body).toMatch(/background: var\(--app-rail-current\);/)
    expect(body).toMatch(/box-shadow: var\(--app-rail-current-shadow\);/)
    expect(body).toMatch(/(?:^|;)\s*color: var\(--app-text\);/)
    expect(body).not.toMatch(/accent/)
  })
})

describe('the small round (Ruling D-1)', () => {
  /** Where the last top-level rule written as `selector {` on its own line starts in `flat`; -1 when none. */
  const at = (selector: string) => flat.lastIndexOf(`\n${selector} {`)

  it('keeps no dead border on a single .settings-list rule: the card group draws it with border: 0', () => {
    const setups = allRules(flat).filter((r) => r.selector === '.settings-list')
    expect(setups.length).toBeGreaterThan(0)
    const edge = /(?:^|;)\s*border(?:-(?:top|right|bottom|left|color|style|width|block|inline)[a-z-]*)?\s*:\s*(?!0\s*;)/
    for (const r of setups) expect(r.body).not.toMatch(edge)
  })
  // an inset inside an inset takes the surface step, so its shape shows (a card inside a card, the other way round)
  it('lifts a code block inside a Handoffs card or a Plan flow node to the card fill, after the code block\'s own rule', () => {
    const s = ':is(.relay-card, .mission-node) .structured-code'
    expect(rule(flat, s)).toMatch(/^background: var\(--app-surface\);$/)
    expect(at('.structured-code')).toBeGreaterThan(-1)
    expect(at(s)).toBeGreaterThan(at('.structured-code'))
  })
  it('lifts the owner chip inside a Handoffs card or a session ask to the card fill, after the chips\' own rules', () => {
    const s = '.relay-card .relay-owner, .sp-ask .nrow-owner:not(.owner-decision)'
    expect(rule(flat, s)).toMatch(/^background: var\(--app-surface\);$/)
    for (const base of ['.relay-owner', '.lb-owner, .relay-owner', '.nrow-owner', '.nrow-owner.owner-decision']) {
      expect(at(base), base).toBeGreaterThan(-1)
      expect(at(s), base).toBeGreaterThan(at(base))
    }
  })
  it('lifts Find\'s keyboard-active row with the selected-row material unless it is open, and no later Find row rule sets a fill over it', () => {
    // an open row is a card with insets in it: the material's dark fill equals the inset, so an open row keeps its card fill
    expect(rule(flat, '.find-row:has(> .find-row-body)')).toMatch(/^background: var\(--app-surface\);$/)
    expect(rule(flat, '.find-row[data-active="true"]')).toBe('')
    const s = '.find-row[data-active="true"]:not(:has(> .find-row-body))'
    const body = rule(flat, s)
    expect(body).toMatch(/background: var\(--app-row-selected\);/)
    expect(body).toMatch(/box-shadow: var\(--app-row-selected-shadow\);/)
    // every later rule, at any depth, whose selector is a Find row itself (one compound, :has() included)
    const from = css.lastIndexOf(`\n${s} {`)
    expect(from).toBeGreaterThan(-1)
    const later = allRules(css.slice(from + 1)).slice(1)
    const ownRow = (part: string) => /^\.find-row(?![\w-])\S*$/.test(part.trim().replace(/\([^)]*\)/g, '()'))
    const resets = later.filter((r) => r.selector.split(',').some(ownRow) && /(?:^|;)\s*(?:background|box-shadow)(?:-color)?\s*:/.test(r.body))
    expect(resets.map((r) => r.selector)).toEqual([])
  })
})
