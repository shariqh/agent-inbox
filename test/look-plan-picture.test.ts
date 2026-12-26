// The plan picture of the new look: step 25 gives every plan state a look, step 26 draws it.
import { describe, expect, it } from 'vitest'
import { allRules, readRepo, rule, stripComments, topLevel } from './look-css.js'

const css = stripComments(readRepo('public/style.css'))
const flat = topLevel(css)
const BAR = ':is(.plan-seg, .pl-bar > i, .sc-bar > span)'

describe('step 26: the bars (M19)', () => {
  it.each([
    ['done', 'background: var(--app-success);'],
    ['progress', 'border: 1.5px solid var(--app-success); background: var(--app-partly);'],
    ['needs', 'min-width: 3px; background: var(--app-needs-dot) var(--app-accent-mark);'],
    ['na', 'background: var(--app-na-line);'],
    ['missing', 'border: 1.5px solid var(--app-danger); background: var(--app-missing-dots);'],
  ])('draws %s', (state, body) => expect(rule(flat, `${BAR}[data-state="${state}"]`)).toBe(body))
  it('rings to do and others in the edge colour', () => {
    expect(rule(flat, `${BAR}:is([data-state="todo"], [data-state="others"])`)).toBe('border: 1.5px solid var(--app-edge);')
  })
  it('rounds a segment at 3 px and a run at 0', () => {
    expect(rule(flat, BAR)).toBe('min-width: 0; height: 100%; flex: 1 1 0; border-radius: var(--radius-seg);')
    expect(rule(flat, `:is(.plan-bar, .pl-bar, .sc-bar).runs ${BAR}`)).toBe('border-radius: 0;')
  })
  it('lays the hairline track only under an empty bar (light edge on it is 2.90)', () => {
    expect(rule(flat, ':is(.plan-bar, .pl-bar, .sc-bar):empty')).toBe('background: var(--app-border);')
    for (const sel of ['.plan-bar', '.plan-bar.runs', '.plan-bar:empty, .plan-bar.runs', '.pl-bar', '.pl-bar > i', '.sc-bar']) expect(rule(flat, sel), sel).not.toMatch(/background/)
    expect(allRules(css).filter((r) => r.selector === '.pl-bar:empty, .pl-bar.runs' || r.selector === '.pl-bar.runs')).toEqual([])
    expect(css.slice(css.indexOf('@container (max-width: 560px)'))).not.toMatch(/\.plan-bar \{[^}]*background/)
  })
  it('keeps each bar its size and the lane bar its flex row (M18)', () => {
    expect(rule(flat, '.plan-bar')).toMatch(/height: 8px;/)
    expect(rule(flat, '.sc-bar')).toMatch(/width: 74px; height: 6px;/)
    expect(rule(flat, '.sc-bar')).toMatch(/gap: 1px;/)
    expect(rule(flat, '.pl-bar')).toBe('display: flex; gap: var(--sp-1);')
  })
  it('draws the narrow plan bar edge to edge with 1 px rings and square ends', () => {
    expect(allRules(css).filter((r) => r.selector === '.plan-bar > .plan-seg[data-state]').map((r) => r.body)).toEqual(['border-width: 1px; border-radius: 0;'])
    expect(allRules(css).filter((r) => r.selector === '.plan-seg')).toEqual([])
  })
  it('reads no --app-border-strong (K43)', () => expect(css).not.toMatch(/--app-border-strong/))
})
