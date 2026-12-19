// The landing page's half of the look checks. marketing/index.html cannot load public/style.css, so it carries the
// suite's colours in its own two blocks (light `:root`, dark `html[data-theme="dark"]`). design/look-tokens.json's
// landingPage section names the role behind each --cp-* colour; this fails when a value disagrees, when a colour
// appears outside the two blocks, or when a corner, type size or spacing value leaves the scales.
import { describe, expect, it } from 'vitest'
import { normalise, readLookFile, readRepo, stripComments } from './look-css.js'

interface LandingPage { colours: Record<string, string>; displayType: Record<string, string> }

const look = readLookFile()
const landing = (look as unknown as { landingPage: LandingPage }).landingPage
const page = readRepo('marketing/index.html')
const style = stripComments(page.slice(page.indexOf('<style>') + 7, page.indexOf('</style>')))

const LIGHT = /(?:^|\n)\s*:root\s*\{([^}]*)\}/
const DARK = /(?:^|\n)\s*html\[data-theme="dark"\]\s*\{([^}]*)\}/
const read = (body: string): Record<string, string> =>
  Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]))
const light = read(style.match(LIGHT)![1]!)
const dark = read(style.match(DARK)![1]!)
const rules = style.replace(LIGHT, '').replace(DARK, '')

const NAMED = 'white|black|gray|grey|silver|red|blue|green|yellow|orange|purple|pink|teal|cyan|magenta|navy|maroon|brown|lime|aqua|olive|gold|coral|crimson|indigo|violet'
const LITERAL = new RegExp(`#[0-9a-fA-F]{3,8}\\b|\\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\\(|(?<![\\w-])(?:${NAMED})(?![\\w-])`, 'g')
const literalsIn = (source: string): string[] =>
  source.split('\n').filter((line) => line.match(LITERAL)).map((line) => line.trim().slice(0, 120))

/** Every `property: value` in the page's rules for properties matching `property`. */
const declarationsOf = (property: RegExp): string[] =>
  [...rules.matchAll(new RegExp(`(?<![\\w-])(${property.source})\\s*:\\s*([^;{}]+)`, 'g'))].map((m) => `${m[1]}: ${m[2]!.trim()}`)

describe('marketing/index.html uses the suite tokens', () => {
  it('gives each --cp-* colour its role’s value, light and dark', () => {
    for (const [name, role] of Object.entries(landing.colours)) {
      const token = look.tokens[role]
      expect(token, `${name} → ${role}`).toBeDefined()
      for (const [appearance, block] of [['light', light], ['dark', dark]] as const) {
        const expected = normalise(token![appearance].replace(/--app-/g, '--cp-'))
        expect(normalise(block[name] ?? ''), `${name} (${role}, ${appearance})`).toBe(expected)
      }
    }
  })

  it('declares no --cp-* colour the JSON does not name', () => {
    const declared = [...Object.keys(light), ...Object.keys(dark)].filter((name) => name.startsWith('--cp-'))
    expect(declared.filter((name) => !(name in landing.colours))).toEqual([])
  })

  it('has the suite’s corners, spacing and type steps, and the landing display sizes', () => {
    const px = (value: number | string): string => (typeof value === 'number' ? `${value}px` : value)
    const expected: Record<string, string> = {}
    for (const [section, prefix] of [['corners', '--radius-'], ['spacing', '--sp-'], ['type', '--fs-']] as const) {
      for (const [name, value] of Object.entries(look[section])) if (name !== 'about') expected[`${prefix}${name}`] = px(value)
    }
    for (const [name, value] of Object.entries(landing.displayType)) if (name !== 'about') expected[`--fs-${name}`] = value
    const declared = Object.fromEntries(Object.entries(light).filter(([name]) => /^--(?:radius|sp|fs)-/.test(name)))
    expect(declared).toEqual(expected)
  })

  it('has no colour literal outside the two blocks', () => {
    expect(literalsIn(rules)).toEqual([])
    // markup and scripts: only the icon symbol, which test/dom/marketing.test.ts holds to assets/icon.svg
    const rest = page.slice(page.indexOf('</style>')).replace(/<symbol id="mark"[\s\S]*?<\/symbol>/, '')
    expect(rest.match(/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b(?![\w-])|\b(?:rgba?|hsla?|oklch)\(/g) ?? []).toEqual([])
  })

  it('mixes colours only from tokens and transparent', () => {
    const bad: string[] = []
    for (const match of rules.matchAll(/color-mix\(/g)) {
      let depth = 1
      let end = match.index + match[0].length
      while (depth > 0 && end < rules.length) {
        const ch = rules[end++]
        if (ch === '(') depth++
        else if (ch === ')') depth--
      }
      const inner = rules.slice(match.index + match[0].length, end - 1)
      if (inner.replace(/var\(--cp-[\w-]+\)|in srgb|transparent|[\d.]+%|[,\s]/g, '') !== '') bad.push(inner)
    }
    expect(bad).toEqual([])
  })
})

describe('marketing/index.html keeps to the shape scales', () => {
  it('takes every font size from a --fs-* token', () => {
    expect(declarationsOf(/font-size/).filter((d) => !/: (?:var\(--fs-[\w-]+\)|inherit)$/.test(d))).toEqual([])
    expect(declarationsOf(/font/).filter((d) => /^font:/.test(d) && !/var\(--fs-|inherit/.test(d))).toEqual([])
  })

  it('takes every corner from a --radius-* token, 50% for dots, or 0', () => {
    const bad = declarationsOf(/border(?:-[a-z]+)*-radius/)
      .filter((d) => d.split(': ')[1]!.replace(/var\(--radius-(?:control|card|window|pill)\)|50%|\b0\b|\s/g, '') !== '')
    expect(bad).toEqual([])
  })

  it('keeps every margin, padding and gap on the 4-pt grid', () => {
    const bad = declarationsOf(/margin(?:-[a-z]+)*|padding(?:-[a-z]+)*|(?:row-|column-)?gap|scroll-padding(?:-[a-z]+)*/).filter((d) => {
      const value = d.split(': ')[1]!
      return value.replace(/var\(--sp-\d\)|\bauto\b|-1px|\b1px\b|\b0\b/g, '').replace(/\b(\d+)px\b/g, (m, n) => (Number(n) % 4 === 0 ? '' : m)).trim() !== ''
    })
    expect(bad).toEqual([])
  })
})

describe('marketing/index.html follows the app’s buttons and accent', () => {
  const ruleFor = (selector: string): string => rules.match(new RegExp(`(?:^|\\n)\\s*${selector.replace(/[.[\]()>:"=]/g, '\\$&')}\\s*\\{([^}]*)\\}`))?.[1] ?? ''

  it('draws a primary button as an ink fill with onPrimary text, and a secondary one with the outline', () => {
    for (const selector of ['.button-dark', '.decision-option:first-child', '.notification-options span:first-child']) {
      expect(ruleFor(selector), selector).toMatch(/background:\s*var\(--cp-text\)/)
      expect(ruleFor(selector), selector).toMatch(/(?:^|[;\s])color:\s*var\(--cp-on-primary\)/)
    }
    for (const selector of ['.button-outline', '.decision-option', '.menu-toggle', '.theme-toggle']) {
      expect(ruleFor(selector), selector).toMatch(/border(?:-color)?:[^;]*var\(--cp-border-strong\)/)
    }
  })

  it('paints text with the accent only in links and their hover, all 13px and up', () => {
    const ALLOWED = [
      '.site-nav a:hover, .text-link:hover, .footer-links a:hover', '.release-line a:hover', '.version',
      '.protocol-note', '.feature-copy .text-link', '.source-install > .text-link', '.faq-intro .text-link',
      '.faq-item summary:hover', '.faq-item p a',
    ]
    const found: string[] = []
    for (const [, selector, body] of rules.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (/(?:^|[;\s])color:\s*var\(--cp-accent\)/.test(body!)) found.push(selector!.replace(/\s+/g, ' ').trim())
    }
    expect(found.filter((name) => !ALLOWED.includes(name))).toEqual([])
  })
})
