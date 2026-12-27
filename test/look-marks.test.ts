// The marks check: each project is a hue and a name. A disc is 14 px with a 9 / 700 letter, coloured
// by its slot (public/style.css, the `.project-disc` rule and the seven `[data-slot]` rules). jsdom
// never resolves var(), so these tests read the stylesheet as text.
import { describe, expect, it } from 'vitest'
import { contrastRatio } from '../scripts/look-proof/measure.mjs'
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
