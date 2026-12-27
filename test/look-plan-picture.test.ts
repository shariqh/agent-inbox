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

describe('step 26: the step marks (M20, M21, M32)', () => {
  it('draws a 16 px ring by default', () => {
    expect(rule(flat, '.step-mark')).toBe('display: inline-grid; width: 16px; height: 16px; place-items: center; border: 1.5px solid var(--app-edge); border-radius: 50%; vertical-align: middle;')
  })
  it.each([
    ['done', 'border-color: var(--app-success); background: var(--app-success);'],
    ['progress', 'border-color: var(--app-success); background: var(--app-half);'],
    ['needs', 'border-color: var(--app-accent-mark); background: var(--app-accent-mark); box-shadow: 0 0 0 4px var(--app-accent-soft);'],
    ['missing', 'border-color: var(--app-danger); background: var(--app-missing-dots);'],
  ])('draws %s', (state, body) => expect(rule(flat, `.step-mark[data-state="${state}"]`)).toBe(body))
  it('ticks done in the card colour at 10 px', () => {
    expect(rule(flat, '.step-mark[data-state="done"] .ok-tick')).toBe('width: 10px; height: 10px; color: var(--app-surface);')
  })
  it('says Missing in red at meta size, and never lets the label push it out of sight', () => {
    expect(rule(flat, '.step-missing-word')).toBe('margin-left: var(--sp-2); color: var(--app-danger); font-size: var(--fs-meta); font-weight: 500; flex: none;')
    expect(rule(flat, '.row-label-line')).toBe('display: flex; align-items: baseline; min-width: 0;')
    expect(rule(flat, '.row-label-text')).toBe('min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;')
  })
  it('tints no missing row and no Plan flow node (M21, M32)', () => {
    expect(css).not.toMatch(/\.missing ~ td|tr:has\(\.missing\)/)
    expect(css).not.toMatch(/\.mission-node\.mission-(blocked|done)/)
  })
  it('drops the glyph colours and keeps the done step words soft', () => {
    const gone = [
      '.board-table.matrix .row-glyph .step-mark',
      '.board-table.matrix .row-glyph.step-done, .board-table.matrix .row-glyph.step-todo',
      '.board-table.matrix .row-glyph.step-progress',
      '.board-table.matrix .row-glyph.step-needs, #boards .board:not(.archived) .row-glyph.blocked',
      '.board-table.matrix .row-glyph.step-others, #boards .board:not(.archived) .row-glyph.blocked.step-others',
      '#boards .board-table .row-glyph :is(.step-mark)',
    ]
    for (const sel of gone) expect(allRules(css).filter((r) => r.selector === sel), sel).toEqual([])
    expect(rule(flat, '#boards .board-table tr:has(> .row-glyph.step-done) .row-label')).toBe('color: var(--app-text-soft);')
  })
})
