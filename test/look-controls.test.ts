// The controls of release 1: fields first (S23, K43). The stylesheet is read as text with the rule
// reader in look-css.ts, because jsdom never resolves var().
import { describe, expect, it } from 'vitest'
import { allRules, blocks, collapse, readRepo, rule, splitSelectors, stripComments, topLevel } from './look-css.js'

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
  ['#agentSelect', '40px', EDGE, FIELD],
  ['.rail-filter', '40px', EDGE, FIELD],
  ['.queue-sort select', '40px', EDGE, FIELD],
  ['.link-rule select', '40px', EDGE, FIELD],
  ['.settings-row select', '40px', EDGE, FIELD],
  ['.remote-guest #remote-guest-account', '40px', EDGE, FIELD],
  ['.remote-name-row input', '40px', EDGE, FIELD],
  ['.sp-resume-input', '52px', 'var(--app-edge)', FIELD],
  ['.sp-resume-budget-field input', '40px', 'var(--app-edge)', FIELD],
  ['.ms-input', '40px', EDGE, FIELD],
  ['.connect-field input', '40px', EDGE, FIELD],
  ['.dashboard-range', '40px', EDGE, FIELD],
]

describe('fields (S23, K43)', () => {
  it.each(FIELDS)('%s is a field: field fill, 3:1 edge, its height and corner', (selector, height, edge, corner) => {
    expect(declOf(selector, 'background')).toBe('var(--app-field)')
    expect(declOf(selector, 'border-color')).toBe(edge)
    expect(declOf(selector, 'border-radius')).toBe(corner)
    expect(declOf(selector, 'min-height')).toBe(height)
  })
  it('sizes the collapsed select as a field', () => {
    expect(declOf('body.sidebar-collapsed #agentSelect', 'border-radius')).toBe('var(--radius-field)')
    expect(declOf('body.sidebar-collapsed #agentSelect', 'min-height')).toBe('40px')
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
