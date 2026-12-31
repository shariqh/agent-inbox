// test/layout.test.ts
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'
import { layoutMode, railLabel, NARROW_MAX, HOME_ONE_LINE_MAX, homeNarrow, homeAskRoom, RAIL_OPEN_W, RAIL_MIN_PAGE, railDrawnOpen } from '../public/layout.js'
import * as layoutModule from '../public/layout.js'

describe('layoutMode', () => {
  it('switches before three panes can crush the queue', () => {
    expect(NARROW_MAX).toBe(1279)
  })
  it('no longer exports the project disclosure width: the rail is the same at every width', () => {
    expect(Object.keys(layoutModule)).not.toContain('PROJECT_DISCLOSURE_MAX')
  })
  it('is wide above the breakpoint', () => {
    expect(layoutMode(1400)).toBe('wide')
    expect(layoutMode(1280)).toBe('wide')
  })
  it('is narrow at and below the breakpoint', () => {
    expect(layoutMode(NARROW_MAX)).toBe('narrow')
    expect(layoutMode(480)).toBe('narrow')
  })
})

describe('railLabel', () => {
  it('is the full project name when wide', () => {
    expect(railLabel('agent-inbox', 'wide')).toBe('agent-inbox')
  })
  it('turns project slugs into readable labels in the compact project menu', () => {
    expect(railLabel('agent-inbox', 'narrow')).toBe('agent inbox')
    expect(railLabel('github_enterprise-settings', 'narrow')).toBe('github enterprise settings')
  })
  it('keeps the All and unknown pseudo-projects labelled', () => {
    expect(railLabel('All', 'wide')).toBe('All')
    expect(railLabel('All', 'narrow')).toBe('All')
    expect(railLabel('unknown', 'narrow')).toBe('unknown')
  })
})

describe('homeNarrow (L4)', () => {
  it('folds Home to one line at 1180 and below, never at the rail breakpoint', () => {
    expect(HOME_ONE_LINE_MAX).toBe(1180)
    expect(homeNarrow(1180)).toBe(true)
    expect(homeNarrow(1000)).toBe(true)
    expect(homeNarrow(440)).toBe(true)
    expect(homeNarrow(1181)).toBe(false)
    expect(homeNarrow(NARROW_MAX)).toBe(false)
    expect(homeNarrow(1400)).toBe(false)
  })
})

describe('homeAskRoom (L3)', () => {
  it('is the window less what sits above and below the card', () => {
    expect(homeAskRoom(700, { listTop: 96, slot: 48, undo: 60, compact: 0, foot: 0, endPad: 40 })).toBe(456)
    // the one-line parts as the CSS gives them: --q-foot-h is 32, the footer line an answer draws
    expect(homeAskRoom(700, { listTop: 78, slot: 48, undo: 60, compact: 32, foot: 32, endPad: 24 })).toBe(426)
  })
  it('is never negative', () => {
    expect(homeAskRoom(200, { listTop: 96, slot: 48, undo: 60, compact: 0, foot: 0, endPad: 40 })).toBe(0)
  })
})

describe('railDrawnOpen: the rail shows names only where the page beside it keeps its narrowest width', () => {
  it('is 220 px open and leaves the page at least 320 px, so it draws closed below a 540 px window', () => {
    expect(RAIL_OPEN_W).toBe(220)
    expect(RAIL_MIN_PAGE).toBe(320)
    expect(railDrawnOpen(true, 539)).toBe(false)
    expect(railDrawnOpen(true, 540)).toBe(true)
    expect(railDrawnOpen(true, 1440)).toBe(true)
  })
  it('is closed whenever names are not chosen, at every width', () => {
    for (const width of [320, 539, 540, 1280, 1440]) expect(railDrawnOpen(false, width)).toBe(false)
  })
})

describe('the open rail\'s numbers are one set: layout.js, the bootstrap before first paint, the stylesheet and app.js', () => {
  const read = (path: string) => readFileSync(join(import.meta.dirname, '..', path), 'utf8')
  const bootstrap = read('public/theme-bootstrap.js')
  const number = (name: string) => Number(new RegExp(`const ${name} = (\\d+)`).exec(bootstrap)?.[1])

  it('holds the same width and page floor in theme-bootstrap.js as in layout.js', () => {
    expect(number('RAIL_OPEN_W')).toBe(RAIL_OPEN_W)
    expect(number('RAIL_MIN_PAGE')).toBe(RAIL_MIN_PAGE)
  })
  it('opens the rail in the stylesheet to the same width', () => {
    expect(read('public/style.css')).toMatch(new RegExp(`\\nhtml\\[data-rail="open"\\] \\{ --rail-w: ${RAIL_OPEN_W}px; \\}`))
  })
  it('reads the choice under the key app.js saves it under', () => {
    const key = /const RAIL_OPEN_KEY = '([^']+)'/.exec(read('public/app.js'))?.[1]
    expect(key).toBe('agent-inbox-rail-open')
    expect(bootstrap).toContain(`localStorage.getItem('${key}')`)
  })
  it('draws the rail open before first paint only when names are chosen and the window is 540 px or wider', () => {
    const run = (saved: Record<string, string>, innerWidth: number) => {
      const document = { documentElement: { dataset: {} as Record<string, string> } }
      const localStorage = { getItem: (key: string) => saved[key] ?? null }
      const window = { innerWidth, matchMedia: () => ({ matches: false }) }
      new Function('window', 'document', 'localStorage', bootstrap)(window, document, localStorage)
      return document.documentElement.dataset.rail
    }
    expect(run({ 'agent-inbox-rail-open': 'true' }, 1440)).toBe('open')
    expect(run({ 'agent-inbox-rail-open': 'true' }, 540)).toBe('open')
    expect(run({ 'agent-inbox-rail-open': 'true' }, 539)).toBe('closed')
    expect(run({ 'agent-inbox-rail-open': 'false' }, 1440)).toBe('closed')
    expect(run({}, 1440)).toBe('closed')
  })
})
