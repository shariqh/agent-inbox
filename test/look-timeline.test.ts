// Release 5, the live picture's drawing rules that only a browser shows wrong: room for a mark on the now line, the
// answered ask's line under a pill on a session page, the session log's columns and the two greys of a pill. jsdom
// lays nothing out, so these tests read the stylesheet's rules as text (ruling C106).
import { describe, expect, it } from 'vitest'
import { readRepo, rule, stripComments, topLevel } from './look-css.js'

const css = stripComments(readRepo('public/style.css'))
const flat = topLevel(css)

/** Each declaration in `list` is in the body of the last top-level rule for `selector`. */
function expectRule(selector: string, list: string[]): void {
  const body = rule(flat, selector)
  expect(body, `${selector} has no rule`).not.toBe('')
  for (const d of list) expect(body, selector).toContain(d)
}

/** The px number of `property` in the last top-level rule for `selector`. */
function pxOf(selector: string, property: string): number {
  const body = rule(flat, selector)
  const found = new RegExp(`(?:^|[;\\s])${property}:\\s*([\\d.]+)px;`).exec(body)
  expect(found, `${selector} sets no ${property} in px`).not.toBeNull()
  return Number(found![1])
}

const SP: Record<string, number> = Object.fromEntries([...rule(css, ':root').matchAll(/--sp-(\w+):\s*(\d+)px;/g)].map((m) => [m[1]!, Number(m[2])]))

describe('a mark on the now line (C106 item 3)', () => {
  it('gives the picture a room past the now line, reaching into the card padding, and keeps the plot where it was', () => {
    expectRule('.tl', ['--tl-room: var(--sp-2);', 'margin-right: calc(-1 * var(--tl-room));'])
    // the widest mark is 15 px and keeps its centre on its time, so half of it lies past the now line
    expect(SP['2']).toBeGreaterThanOrEqual(15 / 2)
    expect(pxOf('.tl-mark', 'width')).toBe(15)
    // both cards have 22 px of side padding, more than the room
    expect(rule(flat, '.tl-card')).toContain('padding: var(--sp-4) var(--sp-22px) var(--sp-14px);')
    expect(rule(flat, '.sp-lane')).toContain('padding: var(--sp-4) var(--sp-22px) var(--sp-14px);')
    expectRule('.tl-row', ['grid-template-columns: var(--tl-name-w) minmax(0, 1fr) var(--tl-room);'])
    expectRule('.tl-axis', ['grid-template-columns: var(--tl-name-w) minmax(0, 1fr) var(--tl-room);'])
    expectRule('.tl-grid', ['right: var(--tl-room);'])
    expectRule('.tl-now', ['right: var(--tl-room);'])
  })

  it('places a mark in the plot column of its row, so the track holds only what the readbacks measure', () => {
    // both lines named: an absolute box's auto end line is its grid's padding edge, past the room
    expectRule('.tl-mark', ['position: absolute;', 'grid-column: 2 / 3;', 'grid-row: 1 / 2;'])
    expectRule('.tl-mark-words', ['position: absolute;', 'grid-column: 2 / 3;', 'grid-row: 1 / 2;'])
    expect(css).not.toMatch(/\.tl-track:has\(\.tl-mark/)
  })
})

describe("the answered ask's line and words (proof findings A and B)", () => {
  it('draws the words beside the line, above it in the gap, never on its 1 px box', () => {
    expectRule('.tl-mark-words', ['top: 4px;', 'margin-left: var(--sp-2);'])
    expect(pxOf('.tl-mark[data-mark="answer"]', 'top') - 13).toBe(4)
    expect(rule(flat, '.tl-mark:hover .tl-mark-words')).toBe('')
    expectRule('.tl-mark:hover + .tl-mark-words, .tl-mark-words:hover', ['color: var(--app-muted);'])
  })

  it('keeps a line under a pill inside its taller track and clear of the pill, on Agents and on a session page', () => {
    // a dot is 7 px, centred on the 1 px line: 3 px above it, 4 px down from its top
    const reach = (top: number) => ({ above: top - 3, below: top + 4 })
    const agents = reach(pxOf('.tl-mark[data-mark="answer"][data-place="under"]', 'top'))
    const agentsTrack = pxOf('.tl-track:has(.tl-rail), .tl-row:has(> .tl-mark[data-place="under"]) > .tl-track', 'height')
    expect(agents.below).toBeLessThanOrEqual(agentsTrack)
    expect(agents.above).toBeGreaterThanOrEqual(pxOf('.tl-pill', 'top') + pxOf('.tl-pill', 'height'))
    const session = reach(pxOf('.tl[data-view="session"] .tl-mark[data-mark="answer"][data-place="under"]', 'top'))
    const sessionTrack = pxOf('.tl[data-view="session"] .tl-row:has(> .tl-mark[data-place="under"]) > .tl-track', 'height')
    expect(session.below).toBeLessThanOrEqual(sessionTrack)
    expect(session.above).toBeGreaterThanOrEqual(pxOf('.tl[data-view="session"] .tl-pill', 'top') + pxOf('.tl-pill', 'height'))
    // design: a lane with an answer under its pill is 6 px taller, as one with a rail is
    expect(agentsTrack - pxOf('.tl-track', 'height')).toBe(6)
    expect(sessionTrack - pxOf('.tl[data-view="session"] .tl-track', 'height')).toBe(6)
  })
})

describe("the session lane's log (proof finding C)", () => {
  it('sizes the time and length columns to their longest value across the rows, and lets the label give way', () => {
    expectRule('.tl-log', ['display: grid;', 'grid-template-columns: 18px minmax(0, 1fr) auto auto;', 'column-gap: var(--sp-2);'])
    expectRule('.tl-log-row', ['grid-column: 1 / -1;', 'grid-template-columns: subgrid;'])
    expect(rule(flat, '.tl-log-row')).not.toMatch(/44px/)
    expectRule('.tl-log-label', ['min-width: 0;', 'overflow: hidden;', 'text-overflow: ellipsis;', 'white-space: nowrap;'])
    expectRule('.tl-log-time, .tl-log-length', ['font-variant-numeric: tabular-nums;', 'white-space: nowrap;'])
  })
})

describe("a pill's two greys come from the family (proof finding D)", () => {
  it("draws the quiet tail's edge and the helpers divider in the edge token, mixed with nothing", () => {
    expectRule('.tl-tail', ['box-shadow: inset 0 0 0 1px var(--app-edge);'])
    expectRule('.tl-legend [data-key="quiet"]::before', ['box-shadow: inset 0 0 0 1px var(--app-edge);'])
    expectRule('.tl-helpers', ['border-left: 1px solid var(--app-edge);'])
    expect(css).not.toMatch(/--tl-tail-edge/)
  })
})
