// The stray-colour search: no colour literal outside the token blocks. A colour is a token (a hex, rgb or
// named value in a token block of public/style.css, the offline page, or the Electron window colours) or a
// color-mix() of tokens with transparent. design/look-tokens.json and test/look-tokens.test.ts hold the values.
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readRepo, stripComments } from './look-css.js'

const NAMED = 'white|black|gray|grey|silver|red|blue|green|yellow|orange|purple|pink|teal|cyan|magenta|navy|maroon|brown|lime|aqua|olive|gold|coral|crimson|indigo|violet'
const LITERAL = new RegExp(
  `#[0-9a-fA-F]{3,8}\\b|\\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\\(|(?<![\\w-])(?:${NAMED})(?![\\w-])`,
  'g',
)

/** The stylesheet with its two token blocks (light `:root`, dark `:root[data-theme="dark"]`) removed. */
function withoutTokenBlocks(css: string): string {
  let out = stripComments(css)
  for (const selector of [':root {', ':root[data-theme="dark"] {']) {
    const start = out.indexOf(selector)
    expect(start, selector).toBeGreaterThanOrEqual(0)
    const end = out.indexOf('\n}', start)
    out = out.slice(0, start) + out.slice(end + 2)
  }
  return out
}

function literalsIn(source: string): string[] {
  const hits: string[] = []
  source.split('\n').forEach((line, index) => {
    if (LITERAL.test(line)) hits.push(`${index + 1}: ${line.trim().slice(0, 120)}`)
    LITERAL.lastIndex = 0
  })
  return hits
}

describe('no colour literal outside the token blocks', () => {
  it('public/style.css uses only tokens and color-mix of tokens', () => {
    expect(literalsIn(withoutTokenBlocks(readRepo('public/style.css')))).toEqual([])
  })

  it('every color-mix() mixes tokens with transparent and nothing else', () => {
    const css = stripComments(readRepo('public/style.css'))
    const bad: string[] = []
    for (const match of css.matchAll(/color-mix\(/g)) {
      let depth = 1
      let end = match.index! + match[0].length
      while (depth > 0 && end < css.length) {
        const ch = css[end++]
        if (ch === '(') depth++
        else if (ch === ')') depth--
      }
      const inner = css.slice(match.index! + match[0].length, end - 1)
      // what is left once variables, the colour space, percentages and nested mixes are removed
      let rest = inner
      for (let i = 0; i < 6; i++) rest = rest.replace(/var\(--[\w-]+(?:,[^()]*)?\)/g, '').replace(/color-mix\([^()]*\)/g, '')
      rest = rest.replace(/\bin srgb\b/g, '').replace(/\btransparent\b/g, '')
        .replace(/[\d.]+%/g, '').replace(/[,\s]/g, '')
      if (rest) bad.push(inner.slice(0, 100))
    }
    expect(bad).toEqual([])
  })

  it('the offline page keeps colours to its two variable blocks', () => {
    const css = stripComments(readRepo('electron/remote-offline.css'))
    const body = css.replace(/:root\s*\{[^}]*\}/g, '')
    expect(literalsIn(body)).toEqual([])
  })

  it('Electron code has window colours only in THEME_BACKGROUND_COLORS', () => {
    const dir = join(import.meta.dirname, '..', 'electron')
    const hits: string[] = []
    for (const file of readdirSync(dir).filter((name) => name.endsWith('.cjs'))) {
      let code = readRepo(`electron/${file}`)
      code = code.replace(/const THEME_BACKGROUND_COLORS = \{[^}]*\}/, '')
      code = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1')
      // a quoted hex colour or a colour function; "#123" issue numbers in strings are not colours
      for (const match of code.matchAll(/['"`]#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})['"`]|\b(?:rgba?|hsla?)\(/g)) {
        hits.push(`${file}: ${match[0]}`)
      }
    }
    expect(hits).toEqual([])
  })

  it('the viewer’s scripts write no colour of their own', () => {
    const dir = join(import.meta.dirname, '..', 'public')
    const hits: string[] = []
    for (const file of readdirSync(dir).filter((name) => name.endsWith('.js') && name !== 'colors.js')) {
      let code = readRepo(`public/${file}`)
      code = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1')
      for (const match of code.matchAll(/['"`]#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})['"`]|:\s*#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b|\b(?:rgba?|hsla?|oklch)\(/g)) {
        hits.push(`${file}: ${match[0]}`)
      }
    }
    expect(hits).toEqual([])
  })

  it('catches what it is meant to catch', () => {
    expect(literalsIn('a { color: #fff; }')).toHaveLength(1)
    expect(literalsIn('a { background: rgba(0, 0, 0, .5); }')).toHaveLength(1)
    expect(literalsIn('a { color: white; }')).toHaveLength(1)
    expect(literalsIn('a { white-space: nowrap; color: var(--app-text); border-color: transparent; }')).toHaveLength(0)
    expect(literalsIn('a { background: color-mix(in srgb, var(--app-text) 8%, transparent); }')).toHaveLength(0)
  })
})
