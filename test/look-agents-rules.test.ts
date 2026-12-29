// @vitest-environment jsdom
// Rules of the Agents page read from the stylesheet as text (jsdom lays nothing out).
import { describe, expect, it } from 'vitest'
import { allRules, readRepo, rule, splitSelectors, stripComments, topLevel } from './look-css.js'

const flat = topLevel(stripComments(readRepo('public/style.css')))
const page = new DOMParser().parseFromString(readRepo('public/index.html'), 'text/html')

describe('a heading that takes focus by a key draws no ring', () => {
  it('has a `:focus { outline: none; }` rule for every focus-taking page heading', () => {
    const quiet = new Set(allRules(flat).filter((r) => /(?:^|[;\s])outline:\s*none\s*;/.test(r.body))
      .flatMap((r) => splitSelectors(r.selector)))
    const headings = [...page.querySelectorAll('h1[id][tabindex], h2[id][tabindex]')]
    expect(headings.map((h) => h.id)).toContain('agentsTitle')
    for (const h of headings) expect(quiet.has(`#${h.id}:focus`), `#${h.id}`).toBe(true)
  })
})

describe("a tile's chart ends past its axis", () => {
  // The axis words sit inside the tile's side padding. The chart runs to the tile's own edge (the Sessions chart a
  // little short of it), so the current hour's bar stands beside the word "now" and never on it.
  it('keeps each chart outside the padding the axis sits in', () => {
    const pad = Number(/padding:\s*\S+\s+var\(--sp-(\d+)px\)/.exec(rule(flat, '.stat'))![1])
    expect(rule(flat, '.stat-chart')).toMatch(/right: 0;/)
    const right = Number(/right: (\d+)px;/.exec(rule(flat, '.stat[data-figure="sessions"] .stat-chart'))![1])
    expect(right).toBeGreaterThan(0)
    expect(right).toBeLessThan(pad)
  })
})
