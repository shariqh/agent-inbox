// @vitest-environment jsdom
// Faults the release-5 pictures showed, read from the stylesheet as text (jsdom lays nothing out).
import { describe, expect, it } from 'vitest'
import { allRules, readRepo, rule, splitSelectors, stripComments, topLevel } from './look-css.js'

const flat = topLevel(stripComments(readRepo('public/style.css')))
const page = new DOMParser().parseFromString(readRepo('public/index.html'), 'text/html')

describe('a heading that takes focus by a key draws no ring (Y1)', () => {
  it('has a `:focus { outline: none; }` rule for every focus-taking page heading', () => {
    const quiet = new Set(allRules(flat).filter((r) => /(?:^|[;\s])outline:\s*none\s*;/.test(r.body))
      .flatMap((r) => splitSelectors(r.selector)))
    const headings = [...page.querySelectorAll('h1[id][tabindex], h2[id][tabindex]')]
    expect(headings.map((h) => h.id)).toContain('agentsTitle')
    for (const h of headings) expect(quiet.has(`#${h.id}:focus`), `#${h.id}`).toBe(true)
  })
})

describe("a tile's chart and its axis share their left and right edges (Y6)", () => {
  // the axis sits in the tile's content box (its padding), the chart in its padding box: the chart takes the same insets
  const pad = /padding:\s*\S+\s+(var\(--[\w-]+\))/.exec(rule(flat, '.stat'))![1]!
  it('insets the chart by the tile padding the axis sits inside', () => {
    expect(rule(flat, '.stat-chart')).toMatch(new RegExp(`right: ${pad.replace(/[()]/g, '\\$&')};`))
    expect(rule(flat, '.stat-chart')).toMatch(new RegExp(`left: ${pad.replace(/[()]/g, '\\$&')};`))
    expect(rule(flat, '.stat-chart')).not.toMatch(/width: 100%/)
  })
  it("gives the Sessions chart the axis' right half: its left edge is 12px past the middle, its right edge the padding", () => {
    expect(rule(flat, '.stat[data-figure="sessions"] .stat-axis')).toMatch(/width: calc\(50% - 12px\);/)
    const chart = rule(flat, '.stat[data-figure="sessions"] .stat-chart')
    expect(chart).toMatch(/left: calc\(50% \+ 12px\);/)
    expect(chart).not.toMatch(/right: 12px/)
  })
})
