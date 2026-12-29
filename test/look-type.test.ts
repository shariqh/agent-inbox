// The type scale as the stylesheet applies it: which size each kind of text takes, and the boxes that
// were sized for the old sizes. Later tasks of the type plan add their own describes below.
import { readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { blockBody, readLookFile, readRepo, rule, stripComments, topLevel } from './look-css.js'

const css = stripComments(readRepo('public/style.css'))
const flat = topLevel(css)

/** Every stylesheet, page and script the app ships: public/ and electron/. */
function sheetsOf(): { path: string; text: string }[] {
  const out: { path: string; text: string }[] = []
  for (const dir of ['public', 'electron']) {
    const names = readdirSync(new URL(`../${dir}/`, import.meta.url)).filter((name) => /\.(css|html|js)$/.test(name))
    for (const name of names) out.push({ path: `${dir}/${name}`, text: readRepo(`${dir}/${name}`) })
  }
  return out
}

describe('the type scale applied (K14, K15, K19)', () => {
  it('reads --fs-tag nowhere, and the token is gone', () => {
    for (const { path, text } of sheetsOf()) expect(text, path).not.toMatch(/--fs-tag\b/)
    expect(readLookFile().type).not.toHaveProperty('tag')
    expect(readLookFile().type.leaving ?? {}).not.toHaveProperty('tag')
  })
  it.each(['.nrow-glyph', '.chip', '.dash-ribbon-mark', '.mac-chip, .project-label-chip', '.lb-shortcuts', '.rec-tag'])('%s is meta', (selector) => {
    expect(rule(flat, selector)).toMatch(/font-size: var\(--fs-meta\);/)
  })
  it('gives the boxes sized for 11px text the room 13px needs', () => {
    expect(rule(flat, '.dashboard-outcome-list')).toMatch(/grid-auto-rows: 64px;/)
    expect(rule(flat, '.dashboard-activity')).toMatch(/--dash-tail: 152px;/)
  })
})

describe('the page sizes sorted (K16, S44, C14)', () => {
  it('draws the open card title at the ask title size', () => {
    expect(rule(flat, ':where(.nrow-card-head > div, .lb-card > .card, .lb-row-card, .row-panel) > .card-title')).toBe('font-size: var(--fs-ask-title); font-weight: 700; line-height: 1.2;')
  })
  it('draws the close x as a 20px glyph on a line no taller than its box', () => {
    expect(rule(flat, '.nrow-card-close')).toMatch(/width: 32px; height: 32px;[^}]*font-size: var\(--fs-field\); line-height: 1;/)
    const narrow = blockBody(blockBody(css, '@media (max-width: 1279px)'), '@container needs-queue (max-width: 440px)')
    expect(rule(narrow, '.nrow-card-close')).toMatch(/font-size: var\(--fs-field\);\s*line-height: 1;/)
  })
  it("sets Find's query at the field size", () => {
    expect(rule(flat, '.find-query')).toMatch(/font-size: var\(--fs-field\);/)
  })
  it('keeps headers and the pairing code at 28, and the compact headers at 26', () => {
    expect(rule(flat, '.dashboard-card h2')).toMatch(/font-size: var\(--fs-page\);/)
    expect(rule(flat, '.remote-settings .remote-code')).toMatch(/font-size: var\(--fs-page\);/)
    const compact = blockBody(css, '@container operations-desk (max-width: 900px)')
    expect(rule(compact, '.dashboard-grid')).toBe('--lane-gap: 40px;')
    expect(rule(compact, '.dashboard-card h2')).toBe('font-size: var(--fs-ask-title);')
  })
  it('reads --fs-lane nowhere, and the token is gone', () => {
    for (const { path, text } of sheetsOf()) expect(text, path).not.toMatch(/--fs-lane\b/)
    expect(readLookFile().type).not.toHaveProperty('lane')
    expect(readLookFile().type).not.toHaveProperty('leaving')
  })
})

describe("the guest's who column (C12)", () => {
  it('gives the name 12em under 1280px, and keeps the action column', () => {
    const narrow = blockBody(css, '@media (max-width: 1279px)')
    expect(rule(narrow, '.board-table.matrix:has(.row-note.has-who) col.col-4')).toBe('width: 12em;')
    expect(rule(narrow, '.board-table.matrix:has(.row-note.has-who) col.col-5')).toBe('width: 72px;')
    expect(rule(narrow, '.board-table.matrix')).toBe('table-layout: fixed;')
  })
})

describe('weights 400 to 700 (K18)', () => {
  const WEIGHTS = ['400', '500', '600', '700']
  it.each(['public/style.css', 'electron/remote-offline.css'])('%s uses only 400, 500, 600 and 700', (path) => {
    const sheet = stripComments(readRepo(path))
    const weights = [...sheet.matchAll(/(?<![\w-])font-weight:\s*([^;}]+)/g)].map((m) => m[1]!.trim()).filter((value) => value !== 'inherit')
    expect(weights.filter((value) => !WEIGHTS.includes(value))).toEqual([])
    const shorthands = [...sheet.matchAll(/(?<![\w-])font:\s*(\d+)\s/g)].map((m) => m[1]!)
    expect(shorthands.filter((value) => !WEIGHTS.includes(value))).toEqual([])
  })
})

describe('the activity figure (S37)', () => {
  it('draws the figure at the display size, 500, tracked tight, with room for the face above and below its line', () => {
    expect(rule(flat, '.stat-figure')).toBe('position: relative; display: flex; align-items: baseline; gap: var(--sp-1); margin-top: var(--sp-2); color: var(--app-text); font-size: var(--fs-display); font-weight: 500; line-height: 1.02;')
  })
  it('draws its units at 18 / 500, ink3 where the figure sits on the page', () => {
    expect(rule(flat, '.fig-unit')).toBe('margin-left: 1px; color: var(--app-figure-unit); font-size: var(--fs-unit); font-weight: 500; letter-spacing: 0;')
    expect(rule(flat, '.dashboard-activity-total .fig-unit')).toBe('')
    expect(css).not.toContain('.dashboard-activity-total')
  })
  it('draws the figure through agent-figures.js (release 5)', () => {
    const app = readRepo('public/app.js')
    expect(app).not.toMatch(/\nfunction figureHtml\(/)
    expect(readRepo('public/agent-figures.js')).toContain("'fig-unit'")
  })
})

describe("the live picture's measures (release 5)", () => {
  it('measures pill labels at the weight they draw in', () => {
    expect(rule(flat, '.tl-label')).toMatch(/font-weight: 500;/)
    expect(rule(flat, '.tl-measure')).toMatch(/font-weight: 500;/)
  })
  it('keeps the tiles hidden until their first paint, though .stats is a grid', () => {
    expect(rule(flat, '.stats')).toMatch(/display: grid;/)
    expect(rule(flat, '.stats[hidden], .usage-panel[hidden], .stat-chart[hidden], .stat-axis[hidden], .ap-empty[hidden]')).toBe('display: none;')
  })
  it('gives the Sessions chart the right half of its tile, as its axis has', () => {
    expect(rule(flat, '.stat[data-figure="sessions"] .stat-chart')).toMatch(/left: calc\(50% \+ 12px\);/)
    expect(rule(flat, '.stat[data-figure="sessions"] .stat-axis')).toMatch(/width: calc\(50% - 12px\);/)
  })
})

describe('faces and small words (leftovers)', () => {
  it('names no typewriter face in any sheet the app ships', () => {
    for (const { path, text } of sheetsOf()) expect(text, path).not.toMatch(/Courier/)
  })
  it("sets the plan id in the code face and the search key cap in the key hint's face", () => {
    expect(rule(flat, '.board-id')).toContain('font-family: ui-monospace, SFMono-Regular, Menlo, monospace;')
    expect(rule(flat, '.floating-search-key')).toContain('font: 500 var(--fs-small)/1.2 ui-monospace, SFMono-Regular, Consolas, monospace;')
  })
  it("sizes the transcript heading's small words at meta", () => {
    expect(rule(flat, '.sp-transcript h3 small')).toMatch(/font-size: var\(--fs-meta\);/)
  })
})
