// The green check: green is only a mark for done or landed. Every green word turns to ink; where it
// means done it gets a drawn green tick. jsdom never resolves var() and never matches @media, so these
// tests read the rules of public/style.css as text, through the reader in look-css.ts.
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { validateCase } from '../scripts/look-proof/cases.mjs'
import { allRules, lookBlocks, readRepo, readersOf, rule, stripComments, topLevel } from './look-css.js'

const css = stripComments(readRepo('public/style.css'))
const flat = topLevel(css)

describe('ticks where a word means done (S20, M26)', () => {
  it('draws the tick with a currentColor stroke', () => {
    const tick = rule(flat, '.ok-tick')
    expect(tick).toMatch(/color: var\(--app-success\);/)
    expect(tick).toMatch(/fill: none;/)
    expect(tick).toMatch(/stroke: currentColor;/)
    expect(tick).toMatch(/stroke-width: 2\.2;/)
    expect(tick).toMatch(/width: 1em;[^}]*height: 1em;/)
    expect(tick).not.toMatch(/background|box-shadow/)
  })
  it('defines the tick once, as the decisions give it', () => {
    const app = readRepo('public/app.js')
    expect(app).toContain(`const OK_TICK_SVG = '<svg class="ok-tick" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8.5 6.5 11.5 12.5 4.5"/></svg>'`)
    expect(app.match(/class="ok-tick"/g)).toHaveLength(1)
  })
  it.each([
    ['.complete-badge', 'color: var(--app-text);'],
    ['.handled-mark', 'color: var(--app-text);'],
    ['.relay-chip.outcome', 'color: var(--app-text);'],
    [".agents-mark[role='img']", 'color: var(--app-text);'],
  ])('%s is an ink word', (selector, colour) => {
    expect(rule(flat, selector)).toContain(colour)
    expect(allRules(css).filter((r) => r.selector === selector).map((r) => r.body).join(' ')).not.toMatch(/app-success/)
  })
  it('.handled-dot is ink', () => {
    expect(rule(flat, '.handled-dot')).toMatch(/color: var\(--app-text\);/)
  })
})

describe('dots for delivered and landed, and ink words (S20, S21, C12)', () => {
  const LANDED_DOT = '.pickup.picked::before, .outcome-label::before, .structured-code-status[data-state="success"]::before, .mission-result.outcome > span:first-child::before'
  it('draws each landed dot as a border', () => {
    const dot = rule(flat, LANDED_DOT)
    expect(dot).toMatch(/content: "";/)
    expect(dot).toMatch(/width: 0;[^}]*height: 0;/)
    expect(dot).toMatch(/border: 3px solid var\(--app-success\);/)
    expect(dot).toMatch(/border-radius: 50%;/)
    expect(dot).not.toMatch(/background|box-shadow/)
  })
  it('draws a live session in ink in the row and the card head', () => {
    expect(rule(flat, '.nrow-session.live')).toBe('border-color: var(--app-border); color: var(--app-text);')
    expect(rule(flat, '.nrow-card-head .nrow-session:not(.live)')).toBe('color: var(--app-text-soft);')
  })
  it.each([
    ['.msg-delivery[data-state="now"]', 'color: var(--app-text);'],
    ['.lb-clear', 'color: var(--app-text);'],
    ['.pickup.picked', 'color: var(--app-text);'],
    ['.structured-code-status[data-state="success"]', 'color: var(--app-text);'],
    ['.src-chip.tone-good', 'color: var(--app-text);'],
    ['.ma-tone-up', '--ma-tone: var(--app-text);'],
    ['.relay-result', 'background: var(--app-inset);'],
    ['.mission-result.outcome', 'border-color: var(--app-border);'],
  ])('%s reads no green', (selector, now) => {
    const bodies = allRules(css).filter((r) => r.selector === selector).map((r) => r.body).join(' ')
    expect(bodies).toContain(now)
    expect(bodies).not.toMatch(/app-success|app-outcome/)
  })
  it('.nrow-change is an ink word on the raise fill, with no hairline, in both its rules', () => {
    const bodies = allRules(css).filter((r) => r.selector === '.nrow-change').map((r) => r.body)
    expect(bodies.length).toBeGreaterThanOrEqual(2)
    for (const body of bodies) expect(body).not.toMatch(/app-success|app-border/)
    expect(rule(flat, '.nrow-change')).toMatch(/background: var\(--app-raise\);[^}]*color: var\(--app-text\);/)
  })
})

describe('no green washes (S20, S22)', () => {
  it.each(['.reply-block', '.outcome-block', '.reply-block, .outcome-block', '.agents-result.success', '.runtimes-result.success', '.calm-panel', '.relay-btn'])('%s has no green fill or edge', (selector) => {
    for (const r of allRules(css).filter((x) => x.selector === selector)) expect(r.body, selector).not.toMatch(/app-success|app-outcome/)
  })
  it('fills answer and outcome blocks with the inset step in ink', () => {
    expect(rule(flat, '.reply-block, .outcome-block')).toBe('border-radius: var(--radius-control); background: var(--app-inset); color: var(--app-text);')
  })
  it('draws a calm panel as a plain card', () => {
    expect(rule(flat, '.calm-panel')).toMatch(/border-color: var\(--app-border\);[^}]*background: var\(--app-surface\);/)
  })
  it('marks a handoff that landed by its dot alone', () => {
    expect(allRules(css).filter((r) => r.selector === '.relay-card.relay-outcome')).toEqual([])
    expect(rule(flat, '.relay-dot.outcome')).toBe('background: var(--app-success);')
  })
  it('names a segment by data-state alone: no rule reads the old data-seg', () => {
    expect(css).not.toMatch(/data-seg/)
  })
})

describe('Just landed and the ribbon (M22, M23, S35, C12, K13)', () => {
  it('puts the 16 px tick where the arrow was, and no arrow', () => {
    expect(rule(flat, '.dashboard-outcome > .ok-tick')).toMatch(/position: absolute;[^}]*top: 50%;[^}]*right: 4px;[^}]*width: 16px;[^}]*height: 16px;[^}]*transform: translateY\(-50%\);/)
    expect(allRules(css).filter((r) => r.selector === '.dashboard-outcome::after')).toEqual([])
    expect(rule(flat, '.dashboard-outcome:hover strong')).toBe('text-decoration: underline;')
  })
  it('draws the count as a green soft pill beside the heading', () => {
    const pill = rule(flat, '.landed-count')
    for (const part of ['display: inline-flex;', 'height: 20px;', 'padding: 0 var(--sp-2) 0 var(--sp-6px);', 'gap: var(--sp-1);', 'border-radius: var(--radius-pill);', 'background: var(--app-success-soft);', 'color: var(--app-text);', 'font-size: var(--fs-small);', 'font-weight: 500;']) expect(pill).toContain(part)
    expect(rule(flat, '.landed-count[hidden]')).toBe('display: none;')
    expect(rule(flat, '.landed-count .ok-tick')).toMatch(/width: 9px;[^}]*height: 9px;/)
    expect(rule(flat, '.dashboard-outcomes .dashboard-card-head > h2')).toBe('flex: 0 0 auto;')
  })
  it('lets the empty list take the height of its row, with no min-height of its own', () => {
    expect(rule(flat, '.dashboard-empty')).not.toMatch(/min-height/)
  })
  it('draws the ribbon key and outcome mark as 6 px dots', () => {
    for (const selector of ['.dash-ribbon-key-outcome', '.dash-ribbon-mark.outcome']) {
      expect(rule(flat, selector), selector).toMatch(/width: 0;[^}]*height: 0;[^}]*border: 3px solid var\(--app-success\);[^}]*border-radius: 50%;/)
    }
  })
  it('flashes an arrival on the hover step, not green', () => {
    expect(rule(flat, '.dashboard-outcome::before')).toMatch(/background: var\(--app-hover\);/)
  })
  it('reads --app-outcome nowhere', () => {
    expect(css).not.toMatch(/--app-outcome/)
    expect(readRepo('design/look-tokens.json')).not.toMatch(/"outcome"/)
  })
})

describe("Find's answer tick (M24)", () => {
  it('draws it 16 px in the 20 px icon box, at the tick stroke', () => {
    expect(rule(flat, '.find-icon .ok-tick')).toMatch(/width: 16px;[^}]*height: 16px;[^}]*margin: auto;[^}]*stroke-width: 2\.2;/)
    expect(readRepo('public/app.js')).not.toMatch(/^\s*answer: '<circle/m)
  })
})

const GREEN_MARKS = [
  '.bar-fill', '.board.complete .bar-fill', '.dash-ribbon-key-outcome', '.dash-ribbon-mark.outcome', '.landed-count',
  '.mission-result.outcome > span:first-child::before', '.ok-tick', '.outcome-label::before',
  '.pickup.picked::before', '.relay-dot.outcome',
  '.step-mark[data-state="done"]', '.step-mark[data-state="progress"]',
  '.structured-code-status[data-state="success"]::before',
  '.tl-hover-dot[data-dot="done"]', '.tl-mark[data-mark="done"]',
  ':is(.plan-seg, .pl-bar > i, .sc-bar > span)[data-state="done"]', ':is(.plan-seg, .pl-bar > i, .sc-bar > span)[data-state="progress"]',
  // release 4 (T3): the launcher's plan tile draws a plan's steps in the plan bar's colours
  '.tile-pic-steps > i[data-state="done"]', '.tile-pic-steps > i[data-state="progress"]',
]

describe('green only in marks, and every move listed (S20, P15)', () => {
  it('reads a green token only in the drawn marks', () => {
    expect(readersOf(css, ['--app-success', '--app-success-soft', '--app-partly', '--app-half'])).toEqual([...GREEN_MARKS].sort())
  })
  it('lists each green move once, at the base of look/1-green', () => {
    const declared = lookBlocks(css).light
    const text = readRepo('design/one-at-a-time/release-1-colour-moves.md')
    expect(text.split('\n')[0]).toBe('# Release 1: the colour moves of the ink and green steps')
    const at = text.indexOf('\n## look/1-green')
    expect(at).toBeGreaterThan(0)
    const rows = text.slice(at).split('\n').filter((line) => /^\| \d+ \|/.test(line))
    expect(rows).toHaveLength(35)
    expect(new Set(rows.map((row) => row.split('|')[1]!.trim())).size).toBe(35)
    for (const row of rows) {
      const [, , selector, meaning, was, now] = row.split('|').map((cell) => cell.trim())
      expect(selector, row).toMatch(/^`[^`]+`$/)
      expect(meaning, row).not.toBe('')
      expect(was, row).toBe('green')
      const names = [...now!.matchAll(/var\(--(app-[a-z0-9-]+)\)/g)].map((m) => `--${m[1]}`)
      expect(now!.startsWith('deleted') || names.length > 0, row).toBe(true)
      for (const name of names) expect(Object.keys(declared), row).toContain(name)
    }
  })
})

const CASE_NAMES = ['home-today', 'look-plans', 'look-find', 'look-agents', 'look-strip', 'look-cards', 'look-sheets', 'look-dialogs', 'look-calm', 'look-empty', 'look-offline', 'look-rail-few', 'look-rail-many', 'look-keys', 'look-launcher', 'look-timeline', 'look-agent-time']
const FAMILY_TOKENS: Record<string, string[]> = {
  pink: ['--app-accent-mark', '--app-accent-soft', '--app-needs-dot'],
  green: ['--app-success', '--app-success-soft', '--app-partly', '--app-half'],
  red: ['--app-danger', '--app-missing-dots'],
  project: ['--app-p1', '--app-p2', '--app-p3', '--app-p4', '--app-p5', '--app-p6', '--app-p-stone', '--app-p1-band', '--app-p2-band', '--app-p3-band', '--app-p4-band', '--app-p5-band', '--app-p6-band', '--app-p-stone-band'],
}
const caseFile = (name: string): string => `scripts/look-proof/cases/${name}.json`

// The text of a case's "allow" member: one family per line, in the case files' own layout.
function allowText(): string {
  const lines = Object.entries(FAMILY_TOKENS).map(([family, names]) => `    ${JSON.stringify(family)}: [${readersOf(css, names).map((one) => JSON.stringify(one)).join(', ')}]`)
  return `  "allow": {\n${lines.join(',\n')}\n  },`
}

// LOOK_ALLOW_WRITE=1 rewrites the "allow" member of each case from the stylesheet, and no other line.
function writeAllowTables(): void {
  for (const name of CASE_NAMES) {
    const lines = readRepo(caseFile(name)).split('\n')
    const start = lines.findIndex((line) => line.startsWith('  "allow": {'))
    if (start >= 0) {
      const end = lines.findIndex((line, i) => i >= start && line === '  },')
      lines.splice(start, end - start + 1, ...allowText().split('\n'))
    } else {
      const views = lines.findIndex((line) => line.startsWith('  "views":'))
      lines.splice(views + 1, 0, ...allowText().split('\n'))
    }
    writeFileSync(resolve(import.meta.dirname, '..', caseFile(name)), lines.join('\n'))
  }
}

describe('the allow tables (P14)', () => {
  if (process.env.LOOK_ALLOW_WRITE === '1') writeAllowTables()
  it.each(CASE_NAMES)('%s allows each family at the selectors that read its tokens', (name) => {
    const json = JSON.parse(readRepo(caseFile(name)))
    expect(json.allow).toEqual(Object.fromEntries(Object.entries(FAMILY_TOKENS).map(([family, names]) => [family, readersOf(css, names)])))
    expect(validateCase(json)).toEqual([])
  })
  it('measures the green marks and the project discs in look-agents, the plan marks in look-plans, the strip\'s dots in look-strip and the timeline\'s marks in look-timeline only', () => {
    const marks = (name: string) => JSON.parse(readRepo(caseFile(name))).marks
    // a disc must stand 3 to 1 on its ground; an answered row's disc is a kept dim, excepted in the case
    expect(marks('look-agents')).toEqual([
      '.dashboard-outcome .ok-tick', '.landed-count .ok-tick', '.dash-ribbon-mark.outcome', '.dash-ribbon-key-outcome', '.project-disc:not(.nrow.answered *)',
    ])
    expect(marks('look-plans')).toEqual(['.plan-seg:not([data-state="na"])', '.pl-bar > i:not([data-state="na"])', '.sc-bar > span:not([data-state="na"])', '.step-mark'])
    // a quiet item's dot is a ring drawn by a box shadow, which has no fill to measure, so only a working item's dot is a mark
    expect(marks('look-strip')).toEqual(['.ag[data-working="true"] .ag-dot'])
    // P7: the done mark (its tick, drawn by the svg's stroke on a surface disc), the answered ask (its line, which is the
    // soft text colour, and its dots the stronger muted one, so the line bounds them), the open ask's rail (its dot is the
    // rail's own colour) and a working strip item's dot. The seed moves the asks, the answer and the done note back
    // (ruling C106), so every rail and the line have width, and the measures name them `boxed`: one with no box fails
    expect(marks('look-timeline')).toEqual(['.tl-mark[data-mark="done"] svg', '.tl-mark[data-mark="answer"]', '.tl-rail', '.ag[data-working="true"] .ag-dot'])
    for (const name of CASE_NAMES.filter((n) => !['look-agents', 'look-plans', 'look-strip', 'look-timeline'].includes(n))) expect(marks(name), name).toBeUndefined()
  })
  it('sees each new green mark before it is measured', () => {
    const sees = (name: string) => JSON.parse(readRepo(caseFile(name))).steps
      .filter((step: { do: string }) => step.do === 'see').map((step: { selector: string }) => step.selector)
    expect(sees('look-agents')).toEqual(expect.arrayContaining(['.landed-count:not([hidden])', '.dashboard-outcome > .ok-tick', '.dash-ribbon-mark.outcome']))
    expect(sees('look-find')).toContain('.find-icon[data-type="answer"] > .ok-tick')
  })
})
