// public/style.css (#669): the look of a press. jsdom cannot see @media and leaves var()
// unresolved, so the section is pinned as source text, as the other marked sections are.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(resolve(process.cwd(), 'public/style.css'), 'utf8')
const START = '/* Press feedback (#669)'
const END = '/* end of press feedback */'
const at = css.indexOf(START)
const block = at < 0 ? '' : css.slice(at, css.indexOf(END, at) + END.length)
const rules = (source: string) =>
  [...source.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1]!.trim(), body: m[2]! }))
const rule = (selector: string) => rules(block).find((r) => r.selector === selector)?.body ?? ''
const SWEEP = 'button[data-press="sending"]::before'

describe('the press feedback section of public/style.css (#669)', () => {
  it('is one marked section before the single responsive @media rule', () => {
    expect(at).toBeGreaterThan(-1)
    expect(css.indexOf(END, at)).toBeGreaterThan(at)
    expect(css.indexOf(START, at + 1)).toBe(-1)
    expect(at).toBeLessThan(css.indexOf('@media (max-width: 1279px)'))
  })

  it('uses no @media and no CSS order, and only the app, motion and spacing tokens', () => {
    expect(block).not.toContain('@media')
    expect(block).not.toMatch(/(^|[;{\s])order\s*:/)
    const tokens = [...block.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]!)
    expect(tokens.length).toBeGreaterThan(0)
    expect(tokens.filter((token) => !/^--(app|motion|sp|shortcut-room)(-|$)/.test(token))).toEqual([])
    // sizes come from the spacing tokens, as DESIGN.md asks (review RULE-1): no 8px or 12px of its own
    expect(block.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/\b(8|12|16)px\b/)
    // no colour of its own, so both themes hold (comments name issues like #669, so they are left out)
    expect(block.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i)
  })

  it('draws sending, sent and held without touching the control’s box', () => {
    expect(rule('button[data-press="sending"]')).toMatch(/border-color:\s*var\(--app-text\)/)
    expect(rule('button[data-press="sending"]')).toMatch(/background:\s*var\(--app-inset\)/)
    expect(rule(SWEEP)).toMatch(/background:\s*var\(--app-text\)/)
    expect(rule('button[data-press="sending"]')).toMatch(/cursor:\s*progress/)
    // sent is neither done nor landed (S22): an ink border on the card fill, never green, never the resting ink fill
    const sent = rule('button[data-press="sent"]')
    expect(sent).toMatch(/border-color:\s*var\(--app-text\)/)
    expect(sent).toMatch(/background:\s*var\(--app-surface\)/)
    expect(sent).not.toMatch(/box-shadow/)
    expect(sent).toMatch(/color:\s*var\(--app-text\)/)
    expect(sent).toMatch(/opacity:\s*1/)
    expect(sent).not.toMatch(/accent|success/)
    expect(sent).not.toMatch(/animation/)
    // the sending look is ink
    expect(rule('button[data-press="sending"]')).not.toMatch(/success/)
    // the bar is gone once sent: a still bar along the bottom overhung the rounded corners in a real run
    expect(rules(block).some((r) => r.selector.trim() === 'button[data-press="sent"]::before')).toBe(false)
    // an option pill also carries a tick at its right end, in the same pseudo-element, never in its label
    const tick = rule('button.opt-pill[data-press="sent"]::before')
    expect(tick).toMatch(/content:\s*'\\2713'/)
    expect(tick).toMatch(/justify-content:\s*flex-end/)
    expect(tick).toMatch(/color:\s*var\(--app-text\)/)
    expect(tick).not.toMatch(/success/)
    expect(tick).toMatch(/animation:\s*none/)
    expect(tick).toMatch(/pointer-events:\s*none/)
    expect(tick).not.toMatch(/background/)
    expect(rules(block).some((r) => /\.opt-pill/.test(r.selector) && /data-press="sent"\]::after/.test(r.selector))).toBe(false)
    expect(rule('button[data-press="held"]')).toMatch(/opacity:/)
    expect(rule('button[data-press="held"]')).toMatch(/cursor:\s*wait/)
    // a focused held control keeps a readable focus ring (review A11Y-2): the dimming is lifted while focused
    expect(rule('button[data-press="held"]:focus-visible')).toMatch(/opacity:\s*1 !important/)
    // the control itself: no size, spacing, border width, display or label change in any state
    for (const { selector, body } of rules(block).filter((r) => !r.selector.includes('::') && !['from', 'to'].includes(r.selector))) {
      expect(body, selector).not.toMatch(/(^|[;\s])(width|height|min-|max-|padding|margin|border(-(top|right|bottom|left))?(-width)?\s*:|border\s*:|display|font|line-height|content|inset|top|left|right|bottom|transform)/)
    }
  })

  it('sweeps a bar along the bottom edge inside the button with transform only', () => {
    expect(rule('button[data-press]')).toMatch(/position:\s*relative/)
    const sweep = rule(SWEEP)
    expect(sweep).toMatch(/position:\s*absolute/)
    expect(sweep).toMatch(/bottom:\s*0/)
    // it starts and ends 8px (--sp-2) inside the edges, clear of the rounded corners
    expect(sweep).toMatch(/left:\s*var\(--sp-2\)/)
    expect(block).toMatch(/to \{ transform: translateX\(calc\(233\.33% - 2 \* var\(--sp-2\)\)\); \}/)
    expect(sweep).toMatch(/pointer-events:\s*none/)
    expect(sweep).toMatch(/animation:\s*press-sweep [^;]*infinite/)
    // and it is painted only within the button's own shape, whatever its corner radius (review LOOK-1:
    // the 8px inset clears 8px corners, not the pill-shaped menu buttons); clip changes no box
    expect(rule('button[data-press="sending"]')).toMatch(/overflow:\s*clip/)
    // its timing comes from the motion tokens, so Calm and reduced motion scale it with the rest
    const timing = /animation:\s*([^;]*);/.exec(sweep)?.[1] ?? ''
    expect([...timing.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]).every((token) => token!.startsWith('--motion-'))).toBe(true)
    expect(timing).toMatch(/var\(--motion-/)
    // sending resets the opacity a held look would leave, so a pressed control is never dimmed
    expect(rule('button[data-press="sending"]')).toMatch(/opacity:\s*1/)
    const frames = /@keyframes press-sweep\s*\{([\s\S]*?\})\s*\}/.exec(block)?.[1] ?? ''
    expect(frames).not.toBe('')
    const props = [...frames.matchAll(/([\w-]+)\s*:/g)].map((m) => m[1])
    expect(new Set(props)).toEqual(new Set(['transform']))
  })

  it('stops the sweep under reduced motion and under Calm, keeping the fill and border', () => {
    const reduced = /@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? ''
    const listed = rules(reduced).find((r) => r.selector.split(',').map((s) => s.trim()).includes(SWEEP))
    expect(listed?.body).toMatch(/animation:\s*none !important/)
    expect(rule(`:root[data-motion="calm"] ${SWEEP}`)).toMatch(/animation:\s*none !important/)
  })
})
