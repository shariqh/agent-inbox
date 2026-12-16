// test/guide-sheet-css.test.ts — the stylesheet's rules for the guide sheet: under 1280px it covers the
// page instead of squeezing Settings, and the stylesheet still has its one width media query.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const css = readFileSync(resolve(process.cwd(), 'public/style.css'), 'utf8')
const START = '@media (max-width: 1279px) {'

function blockAt(start: number): string {
  let depth = 0
  for (let at = css.indexOf('{', start); at < css.length; at++) {
    if (css[at] === '{') depth++
    else if (css[at] === '}' && --depth === 0) return css.slice(start, at + 1)
  }
  throw new Error('unbalanced stylesheet')
}

describe('the guide sheet in the stylesheet', () => {
  it('has exactly one width media query', () => {
    expect([...css.matchAll(/@media[^{]*(?:min|max)-width/g)]).toHaveLength(1)
    expect(css.split(START)).toHaveLength(2)
  })

  it('draws a hidden sheet as nothing, since the sheet sets its own display', () => {
    expect(css).toMatch(/\.guide-sheet\[hidden\]\s*\{\s*display:\s*none;?\s*\}/)
  })

  it('makes room for the sheet beside Settings, and below 1280px covers the page instead', () => {
    expect(css).toMatch(/body:has\(#guideSheet:not\(\[hidden\]\)\) #setup\s*\{\s*margin-right:\s*422px;?\s*\}/)
    const narrow = blockAt(css.indexOf(START))
    expect(narrow).toMatch(/body:has\(#guideSheet:not\(\[hidden\]\)\) #setup\s*\{\s*margin-right:\s*0;?\s*\}/)
    expect(narrow).toMatch(/\.guide-sheet\s*\{[^}]*left:\s*16px;[^}]*width:\s*auto;/)
    // the narrow rule comes after the wide one it overrides
    expect(css.indexOf('margin-right: 422px')).toBeLessThan(css.indexOf(START))
  })

  it('draws secondary buttons with a border and a surface', () => {
    expect(css).toMatch(/\.secondary-btn\s*\{[^}]*border:\s*1px solid var\(--app-border-strong\);[^}]*background:\s*var\(--app-surface\);/)
  })

  it('draws a bold label at normal weight and orders nothing', () => {
    expect(css).toMatch(/\.guide-label\s*\{\s*font-weight:\s*inherit;?\s*\}/)
    for (const [, selector, body] of css.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
      if (/guide-|settings-head/.test(selector!)) expect(body, selector).not.toMatch(/(?:^|[;\s])order\s*:/)
    }
  })
})
