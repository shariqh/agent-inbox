// The marks check: each project is a hue and a name. A disc is 14 px with a 9 / 700 letter, coloured
// by its slot (public/style.css, the `.project-disc` rule and the seven `[data-slot]` rules). jsdom
// never resolves var(), so these tests read the stylesheet as text.
import { describe, expect, it } from 'vitest'
import { CVD, contrastRatio, oklabDistance } from '../scripts/look-proof/measure.mjs'
import { allRules, lookBlocks, readRepo, readersOf, resolveVar, rule, stripComments, topLevel } from './look-css.js'

const css = stripComments(readRepo('public/style.css'))
const flat = topLevel(css)

const SLOTS = ['1', '2', '3', '4', '5', '6', 'stone'] as const
type Slot = (typeof SLOTS)[number]

/** The token a slot reads: `--app-p-stone` or `--app-pN`, followed by `part` ('', '-letter' or '-band'). */
const tokenOf = (slot: Slot, part = ''): string => (slot === 'stone' ? `--app-p-stone${part}` : `--app-p${slot}${part}`)

/** `#rrggbb` as opaque channels, the shape `contrastRatio` takes. */
const rgb = (hex: string): [number, number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).concat(1) as [number, number, number, number]

describe('the disc (M10, M31)', () => {
  it('draws a 14 px round disc with a 9 / 700 letter from its slot', () => {
    const body = rule(flat, '.project-disc')
    for (const d of ['width: 14px;', 'height: 14px;', 'border-radius: 50%;', 'background: var(--slot, var(--app-p-stone));',
      'color: var(--slot-letter, var(--app-p-stone-letter));', 'font-size: 9px;', 'font-weight: 700;', 'font-style: normal;', 'flex: none;']) expect(body).toContain(d)
  })

  it.each(SLOTS)('maps data-slot %s to its three tokens', (slot) => {
    expect(rule(flat, `[data-slot="${slot}"]`)).toBe(`--slot: var(${tokenOf(slot)}); --slot-letter: var(${tokenOf(slot, '-letter')}); --slot-band: var(${tokenOf(slot, '-band')});`)
  })

  it('no site rule sizes or fills a disc', () => {
    const site = /\.(?:rail-dot|pdot|proj-dot|find-dot|pl-dot)\b|\.ah-group-head i\b/
    for (const r of allRules(css).filter((r) => site.test(r.selector) && !/:not\(\.project-disc\)|\.all\b|\.unknown\b/.test(r.selector))) {
      expect(r.body, r.selector).not.toMatch(/(?:^|;)\s*(?:width|height|background|font-size):/)
    }
  })

  it('reads a quiet row\'s dot from its slot', () => {
    expect(rule(flat, '.qt-dot')).toContain('background: var(--slot, var(--app-text-soft));')
  })

  it('draws no two-letter label', () => {
    expect(css).not.toMatch(/\.nrow-proj\b/)
  })
})

describe('the ribbon\'s quiet bars (M13)', () => {
  it('draws a quiet bar: band, 1.5 px ring, 4 px cap, no opacity', () => {
    const bar = rule(flat, '.dash-ribbon-bar')
    expect(bar).toContain('background: var(--slot-band, var(--app-p-stone-band));')
    expect(bar).toContain('box-shadow: inset 4px 0 0 var(--slot, var(--app-p-stone)), inset 0 0 0 1.5px var(--slot, var(--app-p-stone));')
    expect(bar).not.toMatch(/opacity|--lane-color|transition/)
    expect(rule(flat, '.dash-ribbon-bar:hover')).toContain('inset 0 0 0 2.5px var(--slot, var(--app-p-stone))')
    const hatch = rule(flat, '.dash-ribbon-bar.live::after')
    for (const d of ['top: 1.5px;', 'right: 1.5px;', 'bottom: 1.5px;', 'left: max(4px, var(--live-from, 0%));', 'background: var(--app-hatch);']) expect(hatch).toContain(d)
  })

  it('keeps the ring at 3 to 1 on the band and the track in both themes', () => {
    const blocks = lookBlocks(css)
    for (const theme of ['light', 'dark'] as const) for (const slot of SLOTS) {
      const hex = (name: string) => resolveVar(blocks, theme, name)
      expect(contrastRatio(rgb(hex(tokenOf(slot))), rgb(hex(tokenOf(slot, '-band')))), `${theme} ${slot} ring on band`).toBeGreaterThanOrEqual(3)
      expect(contrastRatio(rgb(hex(tokenOf(slot))), rgb(hex('--app-inset'))), `${theme} ${slot} ring on track`).toBeGreaterThanOrEqual(3)
    }
  })
})

describe('the project family in the allow tables (P14)', () => {
  it('lists the slot rules as the project family\'s readers', () => expect(readersOf(css, ['--app-p1'])).toEqual(['[data-slot="1"]']))
})

type Vision = 'normal' | 'protan' | 'deutan'
type Source = 'P5' | 'C6' | 'design 9' | 'coordinator' | 'not approved'
type Close = { theme: 'light' | 'dark'; a: string; b: string; vision: Vision; source: Source }

/**
 * Every pair of the project colours, and of a project colour with pink, green and red, that is closer than the design's
 * target in one vision (P5: 10 between project colours, 12 from pink, green and red, 6 under each simulation), one row
 * per vision. `source` says who approved it: P5 and C6 name pairs the owner was told of before choosing the colours,
 * design 9 the design's "Close colours" line; `coordinator` marks the three pairs the owner was shown afterwards and
 * kept (the coordinator's note of 2026-12-26).
 */
const CLOSE: Close[] = [
  { theme: 'dark', a: '--app-p1', b: '--app-accent-mark', vision: 'deutan', source: 'P5' },
  { theme: 'dark', a: '--app-p1', b: '--app-success', vision: 'normal', source: 'design 9' },
  { theme: 'dark', a: '--app-p2', b: '--app-success', vision: 'deutan', source: 'coordinator' },
  { theme: 'dark', a: '--app-p-stone', b: '--app-danger', vision: 'protan', source: 'design 9' },
  { theme: 'light', a: '--app-p2', b: '--app-p4', vision: 'normal', source: 'C6' },
  { theme: 'light', a: '--app-p2', b: '--app-p4', vision: 'protan', source: 'C6' },
  { theme: 'light', a: '--app-p2', b: '--app-p4', vision: 'deutan', source: 'C6' },
  { theme: 'light', a: '--app-p2', b: '--app-p6', vision: 'normal', source: 'coordinator' },
  { theme: 'light', a: '--app-p4', b: '--app-p6', vision: 'normal', source: 'C6' },
  { theme: 'light', a: '--app-p6', b: '--app-p-stone', vision: 'normal', source: 'C6' },
  { theme: 'light', a: '--app-p1', b: '--app-success', vision: 'normal', source: 'design 9' },
  { theme: 'light', a: '--app-p4', b: '--app-success', vision: 'normal', source: 'coordinator' },
  { theme: 'light', a: '--app-p4', b: '--app-success', vision: 'protan', source: 'C6' },
  { theme: 'light', a: '--app-p6', b: '--app-success', vision: 'deutan', source: 'C6' },
  { theme: 'light', a: '--app-p-stone', b: '--app-accent-mark', vision: 'protan', source: 'C6' },
]

const THEMES = ['dark', 'light'] as const
const MARKS = ['--app-accent-mark', '--app-success', '--app-danger']
/** Each pair the check measures, with its targets in normal vision and under simulation. */
const PAIRS: Array<{ a: string; b: string; normal: number; simulated: number }> = [
  ...SLOTS.flatMap((x, i) => SLOTS.slice(i + 1).map((y) => ({ a: tokenOf(x), b: tokenOf(y), normal: 10, simulated: 6 }))),
  ...SLOTS.flatMap((x) => MARKS.map((m) => ({ a: tokenOf(x), b: m, normal: 12, simulated: 6 }))),
]
const VISIONS: Array<[Vision, (typeof CVD)['protan'] | undefined, 'normal' | 'simulated']> = [
  ['normal', undefined, 'normal'], ['protan', CVD.protan, 'simulated'], ['deutan', CVD.deutan, 'simulated'],
]
const key = (r: { theme: string; a: string; b: string; vision?: string }) => [r.theme, r.a, r.b, r.vision].join(' ')

/** look-agents' selector for each token its pairs name; red has no mark in that case. */
const SELECTOR_TOKEN: Record<string, string> = {
  ...Object.fromEntries(SLOTS.map((slot) => [`.project-disc[data-slot="${slot}"]:not(.nrow.answered *)`, tokenOf(slot)])),
  '.brand-mark': '--app-accent-mark',
  '.dash-ribbon-mark.outcome': '--app-success',
}

describe('colour vision (P5, C6)', () => {
  const blocks = lookBlocks(css)

  it('finds exactly the close pairs listed, in both themes (P5)', () => {
    const found = THEMES.flatMap((theme) => PAIRS.flatMap((p) => VISIONS.flatMap(([vision, matrix, target]) => {
      const hex = (name: string) => resolveVar(blocks, theme, name)
      return oklabDistance(rgb(hex(p.a)), rgb(hex(p.b)), matrix) < p[target] ? [key({ theme, a: p.a, b: p.b, vision })] : []
    })))
    expect(new Set(found)).toEqual(new Set(CLOSE.map(key)))
    expect(found).toHaveLength(CLOSE.length)
  })

  it('excepts a pair only where every vision it fails in that theme is approved (C6)', () => {
    const c = JSON.parse(readRepo('scripts/look-proof/cases/look-agents.json')) as { exceptions?: { cvd?: Array<{ a: string; b: string; themes?: string[] }> } }
    const pairKey = (theme: string, a: string, b: string) => key({ theme, a: [a, b].sort().join(' '), b: '' })
    const rowsOf = (theme: string, a: string, b: string) => CLOSE.filter((r) => pairKey(r.theme, r.a, r.b) === pairKey(theme, a, b))
    const excepted = new Set<string>()
    for (const e of c.exceptions?.cvd ?? []) {
      const [a, b] = [SELECTOR_TOKEN[e.a], SELECTOR_TOKEN[e.b]]
      expect(a, e.a).toBeDefined()
      expect(b, e.b).toBeDefined()
      for (const theme of e.themes ?? THEMES) {
        const rows = rowsOf(theme, a!, b!)
        expect(rows.length, `${theme} ${e.a} ${e.b} is not close`).toBeGreaterThan(0)
        expect(rows.filter((r) => r.source === 'not approved'), `${theme} ${e.a} ${e.b}`).toEqual([])
        excepted.add(pairKey(theme, a!, b!))
      }
    }
    // every close pair the case can show, approved in every vision it fails in that theme, is excepted
    const shown = new Set(Object.values(SELECTOR_TOKEN))
    const approved = new Set(CLOSE.filter((r) => shown.has(r.a) && shown.has(r.b))
      .filter((r) => rowsOf(r.theme, r.a, r.b).every((x) => x.source !== 'not approved'))
      .map((r) => pairKey(r.theme, r.a, r.b)))
    expect(excepted).toEqual(approved)
  })
})
