// @vitest-environment jsdom
// Faults the release-5 pictures showed, read from the stylesheet as text (jsdom lays nothing out).
import { describe, expect, it } from 'vitest'
import { allRules, readRepo, splitSelectors, stripComments, topLevel } from './look-css.js'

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
