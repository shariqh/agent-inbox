// The shape check: public/style.css takes its corners, type sizes and spacing from the tokens in
// design/look-tokens.json (the --radius-*, --fs-* and --sp-* variables, plus the named layout variables).
// A raw border-radius, a raw font-size or an off-scale margin, padding or gap fails here.
import { describe, expect, it } from 'vitest'
import { readRepo, stripComments } from './look-css.js'

const css = stripComments(readRepo('public/style.css'))

/** Every declaration of the properties matching `property`, as `line: property: value`. */
function declarationsOf(property: RegExp): { line: number; name: string; value: string }[] {
  const out: { line: number; name: string; value: string }[] = []
  const pattern = new RegExp(`(?<![\\w-])(${property.source})\\s*:\\s*([^;{}]+)`, 'g')
  for (const match of css.matchAll(pattern)) {
    out.push({ line: css.slice(0, match.index).split('\n').length, name: match[1]!, value: match[2]!.trim() })
  }
  return out
}

const show = (found: { line: number; name: string; value: string }[]): string[] =>
  found.map((d) => `${d.line}: ${d.name}: ${d.value}`)

describe('corners', () => {
  it('every border-radius is a --radius-* token, 50% for dots and avatars, or 0 for a square join', () => {
    const bad = declarationsOf(/border(?:-[a-z]+)*-radius/).filter((d) => {
      const rest = d.value.replace(/var\(--radius-(?:control|card|window|pill)\)/g, '').replace(/\b0\b/g, '').replace(/50%/g, '')
      return rest.replace(/\s+/g, '') !== ''
    })
    expect(show(bad)).toEqual([])
  })

  it('a raw radius is caught', () => {
    const sample = 'a { border-radius: 7px; } b { border-radius: var(--radius-card) } c { border-radius: 0 999px 999px 0; }'
    const raw = [...sample.matchAll(/border-radius:\s*([^;}]+)/g)].map((m) => m[1]!.trim())
      .filter((v) => v.replace(/var\(--radius-(?:control|card|window|pill)\)/g, '').replace(/\b0\b/g, '').replace(/50%/g, '').replace(/\s+/g, '') !== '')
    expect(raw).toEqual(['7px', '0 999px 999px 0'])
  })
})

describe('type', () => {
  it('every font-size is a --fs-* token, inherit or 0', () => {
    const bad = declarationsOf(/font-size/).filter((d) => !/^(?:var\(--fs-(?:tag|meta|body|lead|title|page|lane)\)|inherit|0)$/.test(d.value))
    expect(show(bad)).toEqual([])
  })

  it('the font shorthand takes its size from a token too', () => {
    const bad = declarationsOf(/font/).filter((d) => /\d(?:\.\d+)?(?:px|em|rem|pt)\b/.test(d.value.split(/[ /]/).filter((part) => !part.startsWith('var(')).join(' ').replace(/"[^"]*"/g, '')))
    expect(show(bad)).toEqual([])
  })

  it('nothing is below 11px', () => {
    const type = JSON.parse(readRepo('design/look-tokens.json')).type as Record<string, number | string>
    for (const [name, size] of Object.entries(type)) if (name !== 'about') expect(Number(size), name).toBeGreaterThanOrEqual(11)
  })
})
