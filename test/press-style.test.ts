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

  it('uses no @media and no CSS order, and only the app and motion tokens', () => {
    expect(block).not.toContain('@media')
    expect(block).not.toMatch(/(^|[;{\s])order\s*:/)
    const tokens = [...block.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]!)
    expect(tokens.length).toBeGreaterThan(0)
    expect(tokens.filter((token) => !/^--(app|motion)-/.test(token))).toEqual([])
    // no colour of its own, so both themes hold (comments name issues like #669, so they are left out)
    expect(block.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i)
  })

  it('draws sending, sent and held without touching the control’s box', () => {
    expect(rule('button[data-press="sending"]')).toMatch(/border-color:\s*var\(--app-accent\)/)
    expect(rule('button[data-press="sending"]')).toMatch(/background:\s*var\(--app-accent-soft\)/)
    expect(rule('button[data-press="sending"]')).toMatch(/cursor:\s*progress/)
    expect(rule('button[data-press="sent"]')).toMatch(/background:\s*var\(--app-accent\)/)
    expect(rule('button[data-press="sent"]')).toMatch(/color:\s*var\(--app-on-accent\)/)
    expect(rule('button[data-press="sent"]')).not.toMatch(/animation/)
    expect(rule('button[data-press="held"]')).toMatch(/opacity:/)
    expect(rule('button[data-press="held"]')).toMatch(/cursor:\s*wait/)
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
    expect(sweep).toMatch(/pointer-events:\s*none/)
    expect(sweep).toMatch(/animation:\s*press-sweep [^;]*infinite/)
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
