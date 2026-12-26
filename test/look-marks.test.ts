// The marks check: each project is a hue and a name. A disc is 14 px with a 9 / 700 letter, coloured
// by its slot (public/style.css, the `.project-disc` rule and the seven `[data-slot]` rules). jsdom
// never resolves var(), so these tests read the stylesheet as text.
import { describe, expect, it } from 'vitest'
import { allRules, readRepo, rule, stripComments, topLevel } from './look-css.js'

const css = stripComments(readRepo('public/style.css'))
const flat = topLevel(css)

const SLOTS = ['1', '2', '3', '4', '5', '6', 'stone'] as const
type Slot = (typeof SLOTS)[number]

/** The token a slot reads: `--app-p-stone` or `--app-pN`, followed by `part` ('', '-letter' or '-band'). */
const tokenOf = (slot: Slot, part = ''): string => (slot === 'stone' ? `--app-p-stone${part}` : `--app-p${slot}${part}`)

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
