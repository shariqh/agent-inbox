// The controls of release 1: fields first (S23, K43). The stylesheet is read as text with the rule
// reader in look-css.ts, because jsdom never resolves var().
import { describe, expect, it } from 'vitest'
import { allRules, blockBody, blocks, collapse, readLookFile, readRepo, rule, splitSelectors, stripComments, topLevel } from './look-css.js'

/** The stylesheet with its comments kept, for finding the comment that opens the ask slice. */
export const raw = readRepo('public/style.css')
export const SLICE = raw.indexOf('/* UX pass, slice 1: the ask */')
/** The stylesheet with its comments blanked to spaces, so offsets match `raw`. */
export const css = stripComments(raw)
/** The top-level rules only: no @media or @container block. */
export const flat = topLevel(css)

/** The declarations of a rule body, in order, as [property, value] pairs. */
function declarationsOf(body: string): [string, string][] {
  const out: [string, string][] = []
  let depth = 0
  let from = 0
  for (let i = 0; i <= body.length; i++) {
    const ch = body[i]
    if (ch === '(') depth++
    else if (ch === ')') depth--
    else if ((ch === ';' && depth === 0) || i === body.length) {
      const text = body.slice(from, i)
      from = i + 1
      const colon = text.indexOf(':')
      if (colon > 0) out.push([text.slice(0, colon).trim(), collapse(text.slice(colon + 1))])
    }
  }
  return out
}

/** The colour part of a `border` shorthand: `transparent`, or its last `var(...)`. */
function borderColourOf(shorthand: string): string {
  if (/\btransparent\b/.test(shorthand)) return 'transparent'
  const vars = shorthand.match(/var\(--[\w-]+\)/g)
  return vars ? vars[vars.length - 1]! : shorthand.split(' ').at(-1)!
}

/**
 * The value of the last `property` declaration in the top-level rules whose selector list holds
 * `selector` exactly; '' when none. For `border-color` a `border` shorthand counts too. Later
 * tasks use this for every selector with more than one rule or one that sits in a group.
 */
export function declOf(selector: string, property: string): string {
  let found = ''
  for (const block of blocks(flat)) {
    if (block.head.startsWith('@')) continue
    if (!splitSelectors(block.head).includes(selector)) continue
    for (const [name, value] of declarationsOf(block.body)) {
      if (name === property) found = value
      else if (property === 'border-color' && name === 'border') found = borderColourOf(value)
    }
  }
  return found
}

const FIELD = 'var(--radius-field)'
const EDGE = 'var(--app-field-edge)'
export const FIELDS: readonly (readonly [selector: string, height: string, edge: string, corner: string])[] = [
  ['.msg-input', '56px', EDGE, FIELD],
  ['.launch-field input', '40px', EDGE, FIELD],
  ['.reply-input', '44px', EDGE, 'var(--radius-reply)'],
  ['.link-rule select', '40px', EDGE, FIELD],
  ['.settings-row select', '40px', EDGE, FIELD],
  ['.remote-guest #remote-guest-account', '40px', EDGE, FIELD],
  ['.remote-name-row input', '40px', EDGE, FIELD],
  ['.sp-resume-input', '52px', 'var(--app-edge)', FIELD],
  ['.sp-resume-budget-field input', '40px', 'var(--app-edge)', FIELD],
  ['.ms-input', '40px', EDGE, FIELD],
  ['.connect-field input', '40px', EDGE, FIELD],
]

describe('fields (S23, K43)', () => {
  it.each(FIELDS)('%s is a field: field fill, 3:1 edge, its height and corner', (selector, height, edge, corner) => {
    expect(declOf(selector, 'background')).toBe('var(--app-field)')
    expect(declOf(selector, 'border-color')).toBe(edge)
    expect(declOf(selector, 'border-radius')).toBe(corner)
    expect(declOf(selector, 'min-height')).toBe(height)
  })
  it('keeps no field on the control corner or the strong border', () => {
    // release 2 (T7): the agent menu is no field: quiet words beside the title, on the control corner (its own test below)
    const fieldish = /\b(?:input|select|textarea)\b|\.msg-input|\.reply-input|\.search-box|\.rail-filter/
    const skip = /type="(?:checkbox|radio)"|::?(?:placeholder|focus)/
    for (const r of allRules(css).filter((r) => fieldish.test(r.selector) && !skip.test(r.selector))) {
      expect(r.body, r.selector).not.toMatch(/var\(--radius-control\)|var\(--app-border-strong\)/)
    }
  })
  it('writes every field\'s placeholder in ink3, which reads 4.5 to 1 on the field fill in both themes', () => {
    expect(rule(flat, ':is(input, textarea)::placeholder')).toBe('color: var(--app-text-soft);')
  })
  it('draws the reply field on the field fill on Home too', () => {
    expect(rule(flat, '.nrow-card-compose .reply-input')).toBe('')
  })
  it('draws the agent menu as quiet words on the control corner, raised under the pointer and while it filters (T7)', () => {
    for (const d of ['height: 32px;', 'border: 1px solid transparent;', 'border-radius: var(--radius-control);', 'background: transparent;', 'color: var(--app-muted);', 'font-size: var(--fs-meta);']) {
      expect(rule(flat, '#agentSelect'), d).toContain(d)
    }
    expect(rule(flat, '#agentSelect:hover')).toBe('background: var(--app-raise);')
    expect(rule(flat, '#agentSelect:not(:has(option[value=""]:checked))')).toBe('background: var(--app-raise); color: var(--app-text);')
  })
})

describe('the boxes around fields (S23, S40)', () => {
  it('draws the composer with no hairline on the card fill', () => {
    expect(rule(flat, '.msg-composer')).toMatch(/border: 1px solid transparent;[^}]*background: var\(--app-surface\);/)
  })
  it('draws the top search as a card-fill pill with no ring and no hairline, raised under the pointer (T8)', () => {
    const body = rule(flat, '.floating-search')
    for (const d of ['border: 1px solid transparent;', 'border-radius: var(--radius-pill);', 'background: var(--app-surface);', 'box-shadow: none;']) expect(body).toContain(d)
    expect(rule(flat, '.floating-search:hover')).toBe('background: var(--app-raise);')
  })
  it('draws Find as a 64 px field pill', () => {
    expect(rule(flat, '.find-field')).toMatch(/height: var\(--find-field\);[^}]*border: 1px solid var\(--app-field-edge\);[^}]*border-radius: var\(--radius-pill\);[^}]*background: var\(--app-field\);/)
  })
  it('edges a field that sits on an inset with the edge colour, before the ask slice', () => {
    expect(rule(flat, '.sp-ask .reply-input')).toBe('border-color: var(--app-edge);')
    expect(css.indexOf('.sp-ask .reply-input {')).toBeLessThan(SLICE)
  })
})

const UPDATES_REST = '.updates-actions .updates-review, .updates-actions .updates-download, .updates-actions .updates-install, .updates-actions .updates-restart'
const UPDATES_HOVER = '.updates-actions .updates-review:not(.updates-secondary):hover, .updates-actions .updates-download:hover, .updates-actions .updates-install:hover, .updates-actions .updates-restart:hover'
/** The main pills: the rest selector and the hover selector, each exactly as the rule head is written. */
export const MAIN_PILLS: readonly (readonly [rest: string, hover: string])[] = [
  ['.launch-action.primary, .launch-dialog button.primary', '.launch-action.primary:hover, .launch-dialog button.primary:hover'],
  ['.reply-row > .handled-btn:not(.undo-btn)', '.reply-row > .handled-btn:not(.undo-btn):hover'],
  ['.remote-settings .remote-guest-actions .remote-primary', '.remote-settings .remote-guest-actions .remote-primary:hover'],
  [UPDATES_REST, UPDATES_HOVER],
  ['.note-editor-actions button:first-child', '.note-editor-actions button:first-child:hover'],
  ['.relay-settings button.connect-primary', '.relay-settings button.connect-primary:hover'],
  ['.connect-settings button.connect-primary', '.connect-settings button.connect-primary:hover'],
]
/** The small ink buttons: they keep their size and corner and take the primary fill. */
export const SMALL_INK: readonly string[] = ['.ah-new', '.agents-actions .agents-update-btn']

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

/** The quiet pills: a button that stands as an action of its own, on the quiet fill with no visible edge. */
export const QUIET_PILLS: readonly string[] = [
  '.msg-actions button', '.launch-action', '.mission-node-open', '.mission-detail-board',
  '.disposition-btn', '.reply-row button', '.copy-btn', '.secondary-btn', '.actions button', '.closed-reopen', '.undo-btn',
  '.link-add-open', '.remote-settings button:not(.copy-btn)', '.shared-settings button',
  '.remote-settings .remote-name-field button.remote-name-save:not(.copy-btn)', '.updates-actions button',
  '.updates-actions .updates-review.updates-secondary', '.dash-focus-close', '.dash-focus-go', '.ms-btn', '.map-refresh',
  '.mar-more', '.chats-copy', '.keyboard-panel button', '.relay-settings button', '.connect-settings button',
  '.note-editor-actions button', '.find-slot > button', '.mac-approval-show', '.guide-button', '.guide-close', '.archive-stalled',
  '.ask-icon', '.nrow-wake', '#boards .answer-btn',
]
/** The quiet text buttons: a filter or view word in a header bar, with no edge and no fill. */
export const QUIET_TEXT: readonly string[] = ['.header-toggle', '.show-more']
/** A quiet pill on an inset ground takes the card fill: in dark the quiet fill equals the inset. */
export const INSET_QUIET = '.mission-node .mission-node-open, .sp-ask .reply-row button:not(.handled-btn, .compare-toggle), .sp-ask-actions button, :is(.sp-appr, .mac-approval) .dash-focus-go:not(.rec), .sp-actions .launch-action, :is(.rs-confirm, .rs-made, .connect-confirm) button:not(.connect-primary), .ms-review .ms-card :is(.ms-btn, .ms-primary), .sp-ask .disposition-btn, .mac-approval > .mac-approval-show'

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
    expect(allRules(css).find((r) => r.selector.startsWith('.mission-node .mission-node-open:hover'))?.body).toBe('background: var(--app-quiet-hover);')
  })
  it('leaves the session ask\'s Compare options as link text on the inset, with no fill at rest or on hover', () => {
    const hover = allRules(css).find((r) => r.selector.startsWith('.mission-node .mission-node-open:hover'))?.selector ?? ''
    for (const list of [INSET_QUIET, hover]) {
      const replyRow = splitSelectors(list).filter((part) => part.includes('.reply-row button'))
      expect(replyRow).toHaveLength(1)
      expect(replyRow[0]).toMatch(/:not\([^)]*\.compare-toggle\b/)
    }
    expect(rule(flat, '.sp-ask .compare-toggle')).toMatch(/\bbackground: none;/)
  })
  it('draws the code block\'s Copy as a pill on the card fill, quiet where the block itself is the card fill', () => {
    expect(declOf('.structured-code-copy', 'border-color')).toBe('transparent')
    expect(declOf('.structured-code-copy', 'background')).toBe('var(--app-surface)')
    expect(rule(flat, '.mission-node .structured-code-copy')).toBe('background: var(--app-quiet);')
    expect(rule(flat, '.mission-node .structured-code-copy:hover')).toBe('background: var(--app-quiet-hover);')
  })
  it('steps a hand-off\'s quiet actions to the quiet hover, after the quieter actions\' hover at the same weight', () => {
    const rest = '.nrow-card-compose > .actions:has(> .disposition-menu) button'
    const quieterHover = '.nrow-card-compose > .actions button:not(.confirm):hover {'
    expect(rule(flat, rest)).toBe('border-color: transparent; background: var(--app-quiet); color: var(--app-text);')
    expect(rule(flat, `${rest}:hover`)).toBe('border-color: transparent; background: var(--app-quiet-hover); color: var(--app-text);')
    expect(css.indexOf(quieterHover)).toBeGreaterThan(-1)
    expect(css.indexOf(`${rest}:hover {`)).toBeGreaterThan(css.indexOf(quieterHover))
  })
})

/** The quiet pills that had no hover step of their own: each takes the quiet hover, and never while disabled. */
export const QUIET_HOVER: readonly string[] = [
  '.msg-withdraw', '.msg-lost-actions button', '.copy-btn', '.secondary-btn', '.closed-reopen', '.nrow-wake',
  '.undo-btn', '.link-add-open', '.project-row-actions button', '.link-add-type button',
  '.remote-settings button:not(.copy-btn, .remote-primary, .remote-guest-back, .remote-device button)', '.shared-settings button',
  '.ask-icon', '.dash-focus-close', '.ma-refresh', '.ms-btn', '.map-refresh', '.mar-more', '.mar-copy', '.chats-copy',
  '.chats-resume', '.chats-continue', '.chats-show', '.chats-jump', '.relay-settings button:not(.connect-primary, .connect-danger)',
  '.connect-settings button:not(.connect-primary, .connect-danger, .connect-link)', '.note-editor-actions button:not(:first-child)',
  '.find-slot > button', '.archive-stalled:not(.confirm)',
]
const HOVER_HEAD = QUIET_HOVER.map((s) => `${s}:hover:not(:disabled, [aria-disabled="true"])`).join(', ')

describe('the quiet hover reaches every quiet pill (leftovers)', () => {
  it('steps each quiet pill that had no hover to the quiet hover, never a disabled one', () => {
    expect(rule(flat, HOVER_HEAD)).toBe('border-color: transparent; background: var(--app-quiet-hover); color: var(--app-text);')
  })
  it('keeps the main pills, the red buttons and the links of those groups out of the quiet hover', () => {
    const entry = (start: string): string => QUIET_HOVER.find((s) => s.startsWith(start)) ?? ''
    for (const name of ['.remote-primary', '.remote-guest-back', '.remote-device button']) expect(entry('.remote-settings button:not('), name).toContain(name)
    for (const name of ['.connect-primary', '.connect-danger']) {
      expect(entry('.relay-settings button:not('), name).toContain(name)
      expect(entry('.connect-settings button:not('), name).toContain(name)
    }
    expect(entry('.connect-settings button:not(')).toContain('.connect-link')
    expect(entry('.note-editor-actions button:not(')).toContain(':first-child')
    expect(entry('.archive-stalled:not(')).toContain('.confirm')
  })
  it('draws the quiet hover after the shared hover group and before the red hover', () => {
    const at = flat.indexOf(splitSelectors(HOVER_HEAD)[0]!)
    expect(at).toBeGreaterThan(flat.indexOf('.reply-row button:hover, .compare-toggle:hover'))
    expect(at).toBeLessThan(flat.indexOf(`${DESTRUCTIVE_HOVER} {`))
  })
})

/** The destructive buttons at rest: a quiet pill with red words and no visible edge. */
export const DESTRUCTIVE: readonly string[] = [
  '.disposition-btn.decline', '.actions button.confirm', '.sp-actions .launch-action.danger',
  '.relay-settings button.connect-danger', '.connect-settings button.connect-danger', '.archive-stalled.confirm',
]
/** Their hover: the edge turns red and nothing else moves, so red words never sit on a raised grey. */
export const DESTRUCTIVE_HOVER = '.disposition-btn.decline:hover, .actions button.confirm:hover, .sp-actions .launch-action.danger:hover, .relay-settings button.connect-danger:hover, .connect-settings button.connect-danger:hover, .archive-stalled.confirm:hover'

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
    expect(rule(flat, '.nrow-card-compose > .actions button:not(.confirm)')).toBe('border-color: transparent; background: transparent; color: var(--app-muted);')
    expect(rule(flat, '.nrow-card-compose > .actions button:not(.confirm):hover')).toBe('border-color: transparent; background: var(--app-inset); color: var(--app-text);')
  })
  it.each(['.header-toggle:hover', '.plans-view-toggle:hover, .plans-view-toggle[aria-expanded="true"]'])('%s hovers to the inset with ink words and no edge', (selector) => {
    expect(rule(flat, selector)).toBe('background: var(--app-inset); color: var(--app-text);')
  })
  it('dims the empty Send by ink2 words, not opacity', () => {
    expect(rule(flat, ':is(.card, .lb-row-card, .row-panel, .nrow-card-compose) .reply-row > .reply-input:placeholder-shown ~ button:not(.handled-btn)')).toBe('color: var(--app-muted);')
  })
})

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

/** The answer cap's size on a card's ask: 34 px, border box, the digit at the title size. The session panel's caps keep the hint size. */
export const ANSWER_CAP_SIZE = ':is(.card, .lb-row-card, .row-panel, .nrow-card-compose) .opt-pill[data-shortcut]::after'
/** The answer cap's material, on every ask including the session panel's. */
export const ANSWER_CAP = ':is(.card, .lb-row-card, .row-panel, .nrow-card-compose, .sp-ask) .opt-pill[data-shortcut]::after'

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
  it('gives a card\'s tile the cap\'s box whether or not the keyboard has numbered it: 48 px, 6 px, a 34 px column', () => {
    const tile = rule(flat, ':is(.card, .lb-row-card, .row-panel, .nrow-card-compose) .opt-pill')
    for (const d of ['display: grid;', 'grid-template-columns: minmax(0, 1fr) 34px;', 'grid-template-rows: auto auto;', 'gap: var(--sp-1) var(--sp-2);', 'min-height: 48px;', 'padding-block: var(--sp-6px);']) expect(tile).toContain(d)
    expect(rule(flat, ':is(.card, .lb-row-card, .row-panel, .nrow-card-compose) .opt-pill .rec-tag')).toBe('grid-column: 1; grid-row: 2; justify-self: start; margin: 0;')
    // no rule sizes or lays out a card's tile only once it is numbered
    const numbered = allRules(css).filter((r) => /:is\(\.card[^)]*\) \.opt-pill(?:\.rec)?\[data-shortcut\](?!::)/.test(r.selector) || /^\.row-panel \.opt-pill/.test(r.selector))
    for (const r of numbered) expect(r.body, r.selector).not.toMatch(/\b(?:min-height|padding|grid-template-columns|grid-template-rows|display):/)
  })
  it('keeps the session panel\'s chips the same width and centred whether or not they are numbered', () => {
    expect(rule(flat, '.sp-ask .opt-pill')).toBe('display: grid; grid-template-columns: minmax(0, 1fr) var(--shortcut-room); gap: var(--sp-1) var(--sp-2); align-items: center;')
    // after the numbered grid, whose column it replaces, and before the ask slice
    const at = css.indexOf('\n.sp-ask .opt-pill {')
    expect(at).toBeLessThan(SLICE)
    expect(at).toBeGreaterThan(css.indexOf('\n.opt-pill[data-shortcut] {'))
  })
  it.each(['[data-shortcut]::after, .keyboard-panel kbd', '.key-hint', '.floating-search-key'])('%s takes the hint material at 12 / 500', (selector) => {
    const body = rule(flat, selector)
    expect(body).toMatch(/background: var\(--app-hint\)(?:, var\(--app-inset\))?;/)
    expect(body).toContain('color: var(--app-hint-ink);')
    expect(body).toMatch(/font: 500 var\(--fs-small\)|font-size: var\(--fs-small\);[^}]*font-weight: 500;/)
  })
  it('lays a hint cap over an ink button or a recommended tile on the inset', () => {
    expect(rule(flat, '.key-hint')).toContain('background: var(--app-hint), var(--app-inset);')
  })
})

describe('counts and the segmented control (S14, S29)', () => {
  it.each(['.sp-approval-count', '.sp-asks-count', '.plan-section-count'])('%s is a 12 px count pill', (selector) => {
    expect(rule(flat, selector)).toContain('font-size: var(--fs-small);')
  })
  it.each(['.tab:is(:hover, [aria-selected="true"]) .tab-count'])('gives every rail count pill a fill its ground does not have: %s', (selector) => {
    expect(rule(flat, selector)).toBe('background: var(--app-bg);')
  })
  it('draws a project count as grey words with no fill, at rest and on the current mark (R7)', () => {
    // the open rail hides the chosen mark's count where its archive cross takes the place; it never fills or colours it
    const lit = allRules(css).filter((r) => /\.rail-badge/.test(r.selector) && /:hover|aria-selected/.test(r.selector))
    expect(lit.filter((r) => !r.selector.startsWith('html:is([data-rail="open"], [data-rail="peek"])') || r.body !== 'visibility: hidden;').map((r) => r.selector)).toEqual([])
    expect(lit).toHaveLength(2)
    expect(rule(flat, '.rail-badge')).toMatch(/background: none;[^}]*color: var\(--app-muted\);[^}]*font-size: var\(--fs-count\);/)
    const narrow = blocks(css).find((b) => b.head.startsWith('@media (max-width: 1279px)'))!
    expect(narrow.body).not.toMatch(/\.rail-badge/)
  })
  it('keeps the Home badge pink over the current tile', () => {
    expect(flat.indexOf('.tab:is(:hover, [aria-selected="true"]) .tab-count {')).toBeLessThan(flat.indexOf('.tab[data-tab="dashboard"] .tab-count {'))
  })
  it('draws the segmented control as the in-card scope switch', () => {
    expect(rule(flat, '.settings-segmented')).toMatch(/border: 1px solid transparent;[^}]*background: var\(--app-inset\);/)
    expect(rule(flat, '.settings-segment input:checked + span')).toBe('background: var(--app-switch-chosen-card); color: var(--app-text); box-shadow: var(--app-switch-chosen-shadow);')
  })
  it('never breaks a label inside a word beside the choices: the choices go under it instead', () => {
    // at 1280 with names shown and a guide open, the row is narrower than "Appearance" and the choices together
    const ROW = '.settings-row:has(> .settings-segmented)'
    expect(rule(flat, ROW)).toBe('flex-wrap: wrap;')
    // the words take the room left of the choices and never shrink under their longest word
    expect(rule(flat, `${ROW} > .settings-row-text`)).toBe('flex: 1 1 0; min-width: auto;')
    expect(rule(flat, `${ROW} .settings-row-label`)).toBe('overflow-wrap: break-word;')
    // under 1280 every row already wraps by its words' whole width, and keeps doing so
    const narrow = blocks(css).find((b) => b.head.startsWith('@media (max-width: 1279px)'))!
    expect(rule(narrow.body, `${ROW} > .settings-row-text`)).toBe('flex-basis: auto;')
  })
})

/** The answers block of a waiting plan step: Home's card and Plans' row panel. */
export const STEP = ':is(.nrow-card-compose, .lb-row-card, .row-panel) .options.row-options'
/** Every inset that holds answer tiles: the session panel's ask and a waiting step's answers block. */
export const ON_INSET = ':is(.sp-ask, :is(.nrow-card-compose, .lb-row-card, .row-panel) .options.row-options)'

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

const CROSS = 'linear-gradient(45deg, transparent 44%, var(--app-text) 44% 56%, transparent 56%), linear-gradient(-45deg, transparent 44%, var(--app-text) 44% 56%, transparent 56%)'
const CANCEL = 'input[type="search"]::-webkit-search-cancel-button'

describe("Find's hovers and the search fields' clear cross (leftovers)", () => {
  it('lifts a Find chip and a closed Find row under the pointer, not the pressed chip or an open, active or held row', () => {
    expect(rule(flat, '.find-chip:not([aria-pressed="true"]):hover')).toBe('background: var(--app-hover); color: var(--app-text);')
    expect(rule(flat, '.find-row:not(:has(> .find-row-body)):not([data-active="true"]):hover > .find-row-main:not([aria-disabled="true"])')).toBe('background: var(--app-row-hover);')
  })
  it("draws the search fields' clear cross in ink3, ink under the pointer, and leaves forced colours the system's own", () => {
    const none = blockBody(css, '@media (forced-colors: none)')
    expect(rule(none, CANCEL)).toBe(`appearance: none; width: 12px; height: 12px; background: var(--app-text-soft); mask-image: ${CROSS}; cursor: pointer;`)
    expect(rule(none, `${CANCEL}:hover`)).toBe('background: var(--app-text);')
    expect(css.match(/::-webkit-search-cancel-button/g)).toHaveLength(2)
    expect(readRepo('DESIGN.md')).toContain("clear button's cross")
  })
})
