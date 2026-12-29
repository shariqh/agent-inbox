// The forced-colours check: a forced-colours theme (Windows high contrast) paints no shadow and forces
// every fill to Canvas, so a surface the new look drew with a shadow, a fill or a gradient instead of a
// border has no edge there. `LOST` lists every selector that drew a border or an outline on main and
// draws none now, sorted into families; the forced block in public/style.css gives each family one
// edge. The lists come from a finder that compares the two stylesheets and is never committed; run it
// again when a piece takes an edge away. jsdom never matches @media, so these tests read the sheets as text.
import { describe, expect, it } from 'vitest'
import { allRules, blockBody, blocks, collapse, readRepo, rule, splitSelectors, stripComments, topLevel } from './look-css.js'

const css = stripComments(readRepo('public/style.css'))
const offline = stripComments(readRepo('electron/remote-offline.css'))
const FORCED = '@media (forced-colors: active)'
const forced = blockBody(css, FORCED)

/** Every selector that lost its edge, by family, each in the order its forced rule lists it. */
const LOST: Record<'surface' | 'card' | 'held' | 'switch' | 'offline', string[]> = {
  // cards, insets and floating things
  surface: [
    '.settings-list', '.item', '.dash-focus', '.ma-card', '.ms-rows', '.ms-review', '.ms-card', '.chats-usage-block', '.sc',
    '.stalled-fold',
    '.card-context', '.connect-confirm', '.ma-json-text', '.mac-approval', '.rs-confirm', '.rs-made', '.sp-appr', '.sp-ask',
    '.sp-transcript-box', '.structured-code',
    '.launch-dialog', '.lb-panel', '.relay-panel', '.mission-panel', '.mission-detail-panel', '.launcher', '.dash-ribbon-tip',
    '.keyboard-status', '.selection-copy-status', '.link-open-status', '.guide-sheet',
    // release 2: the rail's name tip, a fixed float at every width (R9); release 4: the launcher above (K4)
    '.rail-tip',
  ],
  // the open ask: its ring shows on any `:focus`, a mouse press too, so its edge steps aside on any focus, and
  // sits outside the box, where the pinned head (sticky, opaque) cannot paint over its top line
  card: ['.nrow-card'],
  // its `:focus { outline: none; }` shows no ring, so its edge stays on while it holds focus
  held: ['.keyboard-panel'],
  // the hub strip's switch, shown only in the desktop app's hub view, so checked by eye
  switch: ['.hub-strip-switch', '.hub-strip-switch button'],
  // the offline page's one button, Retry
  offline: ['button'],
}

/** Selectors the finder prints that keep the edge they had on main, with the reason. */
const EXCLUDED: Record<string, string> = {
  '.board': 'the full board, `#boards .board[data-form="full"]`, keeps the 1 px top border it had on main, transparent, which forced colours paint, and had no side edges there either',
  '.dashboard-card': '`.dashboard .dashboard-card` set `border: 0` on main',
}

/** The step marks and the logo, which keep their own colours in forced colours. */
const MARKS = ['.step-mark', '.brand-mark']

const OUTLINE = (c: string, offset = '-1px'): string => `outline: 1px solid ${c} !important; outline-offset: ${offset} !important;`

/** The heads of the blocks directly in `sheet`. */
const heads = (sheet: string): string[] => blocks(sheet).map((b) => b.head)

/** The selectors inside the first `:where( )` of `head`, or none. */
function whereList(head: string): string[] {
  const at = head.indexOf(':where(')
  if (at < 0) return []
  const open = at + ':where'.length
  let depth = 0
  for (let i = open; i < head.length; i++) {
    if (head[i] === '(') depth++
    else if (head[i] === ')' && --depth === 0) return splitSelectors(head.slice(open + 1, i))
  }
  return []
}

/** Every selector of `sheet`, its forced block cut out. */
function selectorsOf(sheet: string): Set<string> {
  const cut = blocks(sheet).filter((b) => b.head === FORCED).reverse()
    .reduce((s, b) => s.slice(0, b.start) + s.slice(b.end), sheet)
  return new Set(allRules(cut).flatMap((r) => splitSelectors(r.selector)))
}

describe('what lost its edge', () => {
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
    const one = (sheet: string, list: string[], body: string, not = ':not(:focus-visible)') => blocks(sheet).filter((b) => b.head.endsWith(not)
      && whereList(b.head).join() === list.join() && collapse(b.body) === body)
    expect(one(forced, LOST.surface, OUTLINE('CanvasText'))).toHaveLength(1)
    expect(one(forced, LOST.card, OUTLINE('CanvasText', '0'), ':not(:focus)')).toHaveLength(1)
    expect(one(forced, LOST.switch, OUTLINE('ButtonBorder'))).toHaveLength(1)
    expect(rule(forced, LOST.held[0]!)).toBe(OUTLINE('CanvasText'))
    expect(rule(blockBody(offline, FORCED), 'button:not(:focus-visible)')).toBe('outline: 1px solid ButtonBorder; outline-offset: -1px;')
  })
  it('is the one forced block, before the width query, and the offline page has one', () => {
    expect(css.match(/@media \(forced-colors: active\)/g)).toHaveLength(1)
    expect(css.indexOf(FORCED)).toBeLessThan(css.indexOf('@media (max-width: 1279px)'))
    expect(offline.match(/@media \(forced-colors: active\)/g)).toHaveLength(1)
  })
  it('keeps every pseudo-element out of :where()', () => {
    for (const h of heads(forced)) expect(whereList(h).filter((s) => s.includes('::')), h).toEqual([])
  })
})

describe('the forced block', () => {
  // release 4 (K4): the chosen row and tile are a fill, which forced colours paint as Canvas, so each takes a
  // Highlight edge; the leave question's buttons take the system's button edge
  it('edges the launcher\'s chosen row and tile in Highlight, and its leave buttons as buttons', () => {
    expect(rule(forced, ':where(.launcher [role="option"][aria-selected="true"]):not(:focus-visible)')).toBe('outline: 2px solid Highlight !important; outline-offset: -2px !important;')
    expect(rule(forced, ':where(.launcher-leave button):not(:focus-visible)')).toBe(OUTLINE('ButtonBorder'))
  })
  // C53: a launcher tile's icon follows the text colour there: it draws in currentColor and sets its ink as `color`,
  // which forced colours replace, and keeps no author colour (it is not one of MARKS)
  it('lets the launcher tiles\' icons follow the forced text colour', () => {
    for (const selector of ['.launcher-tile-icon', '.launcher-tile[aria-selected="true"] .launcher-tile-icon']) {
      const body = rule(topLevel(css), selector)
      expect(body, selector).toMatch(/(?:^|[;\s])color: var\(--app-[\w-]+\);/)
      expect(body, selector).not.toMatch(/(?:^|[;\s])(?:stroke|fill): var\(/)
    }
    expect(rule(topLevel(css), '.launcher-tile-icon')).toContain('stroke: currentColor;')
    expect(allRules(forced).some((r) => r.selector.includes('launcher-tile-icon'))).toBe(false)
  })
  it('colours focus Highlight', () => expect(rule(forced, ':where(:focus-visible, .floating-search:focus-within, .find-field:focus-within)')).toBe('outline-color: Highlight !important;'))
  it('names the narrow layout\'s container only inside the width query, and nests no block in the forced one', () => {
    expect(rule(topLevel(css), '.app-shell')).not.toMatch(/container:/)
    expect(rule(blockBody(css, '@media (max-width: 1279px)'), '.app-shell')).toMatch(/container: compact-masthead \/ inline-size;/)
    expect(heads(forced).filter((h) => h.startsWith('@'))).toEqual([])
  })
  it('leaves every focus ring to the focus rule', () => {
    for (const r of allRules(forced).filter((r) => /(?:^|[;\s])outline:/.test(r.body) && r.selector !== '.keyboard-panel'))
      expect(r.selector).toMatch(/:not\(:focus(?:-visible)?\)$/)
  })
  it('steps aside on any focus where a surface rings on plain :focus', () => {
    const outside = allRules(blocks(css).filter((b) => b.head === FORCED).reverse()
      .reduce((s, b) => s.slice(0, b.start) + s.slice(b.end), css))
    const ringsOnFocus = Object.values(LOST).flat().filter((s) => outside.some((r) => splitSelectors(r.selector).includes(`${s}:focus`)
      && /(?:^|[;\s])outline:/.test(r.body) && !/outline:\s*(?:none|0)\s*;/.test(r.body)))
    expect(ringsOnFocus).toEqual(LOST.card)
    for (const s of ringsOnFocus) {
      const named = heads(forced).filter((h) => !h.startsWith('@') && (whereList(h).includes(s) || splitSelectors(h).includes(s)))
      expect(named, s).not.toEqual([])
      for (const h of named) expect(h, s).toMatch(/:not\(:focus\)$/)
    }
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
})
