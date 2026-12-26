// The depth check: cards and lists sit one step above the page with no outer hairline (a 4.5% ring
// in light), insets a second step, and floating things take one deep shadow with a rim. jsdom never
// resolves var() and never matches @media, so these tests read the rules of public/style.css as text.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = join(import.meta.dirname, '..')

/** public/style.css with every comment replaced by spaces, so offsets and line breaks stay where they were. */
const css = readFileSync(join(root, 'public', 'style.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '))

const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** The index of the `}` that closes the `{` at `open`. */
function closeOf(source: string, open: number): number {
  let depth = 0
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++
    else if (source[i] === '}' && --depth === 0) return i
  }
  throw new Error(`no closing brace for the one at ${open}`)
}

type Block = { head: string; body: string; start: number; end: number }

/** The blocks found directly in `source` (rules and at-rule blocks, not what they hold), in order. */
function blocks(source: string): Block[] {
  const out: Block[] = []
  let at = 0
  for (let open = source.indexOf('{', at); open >= 0; open = source.indexOf('{', at)) {
    // a statement before the brace (an `@import ...;`) is not part of the head
    let start = Math.max(at, source.lastIndexOf(';', open) + 1)
    while (start < open && /\s/.test(source[start]!)) start++
    const close = closeOf(source, open)
    out.push({ head: collapse(source.slice(start, open)), body: source.slice(open + 1, close), start, end: close + 1 })
    at = close + 1
  }
  return out
}

/** The text inside the first at-rule block, at any depth, whose head, whitespace collapsed, equals `head`. */
function blockBody(source: string, head: string): string {
  for (const block of blocks(source)) {
    if (!block.head.startsWith('@')) continue
    if (block.head === head) return block.body
    const inner = blockBody(block.body, head)
    if (inner) return inner
  }
  return ''
}

/** `css` with every @media and @container block cut out: the top-level rules only. */
const flat = blocks(css)
  .filter((block) => /^@(media|container)\b/.test(block.head))
  .reverse()
  .reduce((sheet, block) => sheet.slice(0, block.start) + sheet.slice(block.end), css)

/** The narrow layout's block. It still holds nested at-rules (a second `#projectDisclosure #rail`, for one). */
const narrow = blockBody(css, '@media (max-width: 1279px)')

/** The body, trimmed, of the last rule directly in `sheet` (not inside a nested at-rule) whose selector list is `selector`; '' when none. */
function rule(sheet: string, selector: string): string {
  const found = blocks(sheet).filter((block) => block.head === collapse(selector))
  return found.at(-1)?.body.trim() ?? ''
}

/** Every rule at any depth, with its selector list whitespace collapsed and its body trimmed. */
function allRules(source: string): { selector: string; body: string }[] {
  return blocks(source).flatMap((block) => (block.head.startsWith('@')
    ? allRules(block.body)
    : [{ selector: block.head, body: block.body.trim() }]))
}

describe('the rule reader', () => {
  it('reads the last top-level rule, skips nested at-rules and keeps the narrow block whole', () => {
    const sample = '.a { color: red; }\n@media (x) { .a { color: blue; } }\n.a,\n  .b { margin: 0; }\n.a { color: green; }\n'
    expect(rule(sample, '.a')).toBe('color: green;')
    expect(rule(sample, '.a, .b')).toBe('margin: 0;')
    expect(rule(sample, '.c')).toBe('')
    expect(allRules(sample).map((r) => r.selector)).toEqual(['.a', '.a', '.a, .b', '.a'])
    expect(blockBody(sample, '@media (x)').trim()).toBe('.a { color: blue; }')
    expect(narrow).toMatch(/@container compact-masthead \(max-width: 620px\)/)
    expect(flat).not.toMatch(/@(media|container)\b/)
  })
})

const CARDS = ['.item, .board, #setup', '.nrow-card', '.dashboard-card', '.dash-focus', '.ma-card', '.ms-rows', '.ms-review', '.ms-card', '.chats-usage-block', '.sc', '.closed-banner', '.stalled-fold']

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
  it.each(['.ms-review .ms-card', '#boards .stalled-fold > .board[data-form="full"]'])('draws %s, a card inside a card, as an inset', (selector) => {
    expect(rule(flat, selector)).toBe('background: var(--app-inset); box-shadow: none;')
  })
})

describe('hover and state fills (K4)', () => {
  it.each(['.sidebar-collapse:hover', '.tab:hover', '.rail-tab:hover', '.gear:hover, .gear.active'])('%s hovers to the rail hover', (selector) => {
    expect(rule(flat, selector)).toMatch(/background: var\(--app-rail-hover\);/)
  })
  it('reads no leaving surface name in a hover, focus, pressed, expanded or active rule', () => {
    const state = /:hover|:focus-visible|\[aria-expanded="true"\]|\.active\b|\[data-active="true"\]/
    const bad = allRules(css).filter((r) => state.test(r.selector) && /var\(--app-(elevated|soft)\)/.test(r.body)).map((r) => r.selector)
    expect(bad).toEqual([])
  })
})

describe('insets, chips, counts and the page (K4)', () => {
  it('reads no leaving surface name anywhere in public/', () => {
    for (const file of ['style.css', 'app.js', 'index.html']) {
      expect(readFileSync(join(root, 'public', file), 'utf8'), file).not.toMatch(/--app-(elevated|soft)\b/)
    }
  })
  it.each(['.lb-owner, .relay-owner', '.nrow-owner', '.chip-neutral', '.action-owner', '.sp-child-state', '.sp-answered-tag', '.ma-badge, .map-badge', '.find-chip'])('%s is a chip on the raise step', (s) => {
    expect(rule(flat, s)).toMatch(/background: var\(--app-raise\);/)
  })
  it.each(['.rail-badge', '.project-disclosure-count'])('%s is a count', (s) => expect(rule(flat, s)).toMatch(/background: var\(--app-count\);/))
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
  const BORDER_STRONG_LEFT = 16 // Tasks 7, 9 and 11 change this number; they add no second count test
  it('keeps N border-strong uses for the later steps', () => {
    expect(css.match(/var\(--app-border-strong\)/g)).toHaveLength(BORDER_STRONG_LEFT)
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
    { sheet: 'flat', selector: '.search-results' }, { sheet: 'flat', selector: '.dash-ribbon-tip' },
    { sheet: 'flat', selector: '.keyboard-status, .selection-copy-status, .link-open-status' },
    { sheet: 'narrow', selector: '.closed-projects-popover' }, { sheet: 'narrow', selector: '#projectDisclosure #rail' },
  ] as const
  it('reads no --app-shadow name', () => expect(css).not.toMatch(/--app-shadow(-popover|-overlay)?\b/))
  it.each(FLOATS)('gives every floating thing its rim and no visible border: $selector', ({ sheet, selector }) => {
    const body = rule(sheet === 'flat' ? flat : narrow, selector)
    expect(body).toMatch(/box-shadow: var\(--app-float-sm\), var\(--app-rim\);/)
    expect(body).toMatch(/(?:^|;)\s*border: 0;/)
  })
  it('lifts dialogs and the Keys sheet with the deep float', () => {
    expect(rule(flat, '.lb-panel, .relay-panel, .mission-panel, .mission-detail-panel')).toMatch(/box-shadow: var\(--app-float\), var\(--app-rim\);/)
    expect(rule(flat, '.keyboard-panel')).toMatch(/box-shadow: var\(--app-float\), var\(--app-rim\);/)
  })
  it('lays the guide sheet on the sheet shadow and the current rail tab on its own', () => {
    expect(rule(flat, '.guide-sheet')).toMatch(/box-shadow: var\(--app-sheet-shadow\);/)
    expect(rule(flat, '.rail-tab[aria-selected="true"]')).toMatch(/box-shadow: var\(--app-rail-current-shadow\);/)
  })
  it.each(['.project-disclosure-toggle', '.floating-search', '.key-hint'])('rests %s with no shadow', (s) => {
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
  it('draws the archived popover as a menu and the fold as a list', () => {
    expect(rule(narrow, '.closed-projects-popover')).toMatch(/border-radius: var\(--radius-menu\);/)
    expect(rule(flat, '.closed-fold > summary')).toMatch(/border-top: 1px solid var\(--app-border\);/)
    expect(rule(flat, '.closed-fold .rail-badge')).toMatch(/background: var\(--app-count\);/)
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

describe('the sidebar (S10, K27)', () => {
  it.each([['flat', '.tab[aria-selected="true"]'], ['flat', '.rail-tab[aria-selected="true"]'], ['flat', '.gear.active'], ['narrow', '#tabs .tab[aria-selected="true"]']] as const)('lifts the current %s tab %s with the rail material and ink words', (sheet, s) => {
    const body = rule(sheet === 'flat' ? flat : narrow, s)
    expect(body).toMatch(/background: var\(--app-rail-current\);/)
    expect(body).toMatch(/box-shadow: var\(--app-rail-current-shadow\);/)
    expect(body).toMatch(/(?:^|;)\s*color: var\(--app-text\);/)
    expect(body).not.toMatch(/accent/)
  })
})

describe('forced colours', () => {
  // forced colours drop every box-shadow, the only edge a card or a floating thing has now. The narrow
  // menus' rule sits inside the narrow layout's block, since the stylesheet keeps one width query.
  const top = blocks(css).filter((block) => block.head === '@media (forced-colors: active)').at(-1)?.body ?? ''
  const edged = (sheet: string): string[] => allRules(sheet)
    .filter((r) => r.body === 'border: 1px solid CanvasText;')
    .flatMap((r) => r.selector.split(',').map((s) => s.trim()))
  const FLOATS = ['.launch-dialog', '.lb-panel', '.relay-panel', '.mission-panel', '.mission-detail-panel', '.keyboard-panel',
    '.search-results', '.dash-ribbon-tip', '.keyboard-status', '.selection-copy-status', '.link-open-status', '.guide-sheet']
  // a collapsed plan keeps only its top rule, and Home's lanes are plain headings on the page
  const CARD_EDGES = [
    ...CARDS.flatMap((s) => s.split(',').map((part) => part.trim())).filter((s) => s !== '.board' && s !== '.dashboard-card'),
    '#boards .board[data-form="full"]',
  ]
  it.each([...FLOATS, ...CARD_EDGES])('gives %s a CanvasText border', (selector) => {
    expect(edged(top)).toContain(selector)
  })
  it.each(['.closed-projects-popover', '#projectDisclosure #rail'])('gives the narrow menu %s a CanvasText border', (selector) => {
    expect(edged(blockBody(narrow, '@media (forced-colors: active)'))).toContain(selector)
  })
})

describe('the small round (Ruling D-1)', () => {
  /** Where the last top-level rule written as `selector {` on its own line starts in `flat`; -1 when none. */
  const at = (selector: string) => flat.lastIndexOf(`\n${selector} {`)

  it('keeps no dead border on a single #setup rule: the card group draws it with border: 0', () => {
    const setups = allRules(flat).filter((r) => r.selector === '#setup')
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
