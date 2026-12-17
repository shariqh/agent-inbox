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

  it('makes room for the sheet in the main column of every page, and below 1280px covers the page instead', () => {
    expect(css).toMatch(/body:has\(#guideSheet:not\(\[hidden\]\)\) main\s*\{\s*padding-right:\s*calc\(var\(--guide-width\) \+ var\(--sp-5\) \+ var\(--sp-6\)\);?\s*\}/)
    expect(css).not.toMatch(/guideSheet:not\(\[hidden\]\)\) #setup/)
    const narrow = blockAt(css.indexOf(START))
    expect(narrow).toMatch(/body:has\(#guideSheet:not\(\[hidden\]\)\) main\s*\{\s*padding-right:\s*var\(--sp-4\);?\s*\}/)
    // the narrow rules come after the wide ones they override
    expect(css.indexOf('padding-right: 454px')).toBeLessThan(css.indexOf(START))
  })

  it('lays Home out beside the open sheet as it does below 1280px: the ask inline in the list, nothing fixed under the sheet', () => {
    const OPEN = ':where(body:has(#guideSheet:not([hidden])))'
    const media = css.indexOf(START)
    const card = css.indexOf(`${OPEN} #needsYouList .nrow-card {`)
    expect(card, 'inline ask card rule').toBeGreaterThan(-1)
    expect(card).toBeLessThan(media)
    expect(blockAt(card)).toMatch(/position:\s*static;[^}]*width:\s*100%;[^}]*max-height:\s*none;[^}]*overflow:\s*visible;/)
    const inner = css.indexOf(`@container needs-queue (width > 440px) {`, card)
    expect(inner).toBeGreaterThan(card)
    expect(inner).toBeLessThan(media)
    expect(blockAt(inner)).toMatch(/\.nrow-card-head\s*\{[^}]*position:\s*static;[^}]*max-height:\s*none;[^}]*overflow:\s*visible;/)
    // main's content box already stops at the sheet, so the list and the lanes keep no second gutter for a fixed card
    expect(css).toMatch(/body\.ask-front:where\(:has\(#guideSheet:not\(\[hidden\]\)\)\) #needsYouList\s*\{\s*padding-right:\s*0;?\s*\}/)
    expect(css).toMatch(/body\.ask-front:where\(:has\(#guideSheet:not\(\[hidden\]\)\)\) #dashboard\s*\{\s*padding-right:\s*0;?\s*\}/)
    expect(css).toMatch(/body:has\(#guideSheet:not\(\[hidden\]\)\) \.inspector-resizer\s*\{\s*display:\s*none;?\s*\}/)
  })

  it('draws the covering sheet above the phone ask card, and under the dialogs and notices that must stay over it', () => {
    const narrow = blockAt(css.indexOf(START))
    expect(narrow).toMatch(/\.guide-sheet\s*\{[^}]*z-index:\s*90;/)
    const phone = narrow.slice(narrow.indexOf('@container needs-queue (max-width: 440px)'))
    const card = Number(/#needsYouList \.nrow-card\s*\{[^}]*z-index:\s*(\d+)/.exec(phone)?.[1])
    expect(card).toBeLessThan(90)
    for (const id of ['lightbox', 'relaybox', 'missionbox']) {
      expect(Number(new RegExp(`#${id}\\s*\\{[^}]*z-index:\\s*(\\d+)`).exec(css)?.[1]), id).toBeGreaterThan(90)
    }
    expect(Number(/\.hub-strip\s*\{[^}]*z-index:\s*(\d+)/.exec(css)?.[1])).toBeGreaterThan(90)
    expect(Number(/\.keyboard-box\s*\{[^}]*z-index:\s*(\d+)/.exec(css)?.[1])).toBeGreaterThan(90)
  })

  it('covers the whole window with an opaque surface below 1280px, leaving no sliver of the page', () => {
    const narrow = blockAt(css.indexOf(START))
    expect(narrow).toMatch(/\.guide-sheet\s*\{[^}]*inset:\s*0;[^}]*width:\s*auto;/)
    expect(css).toMatch(/\.guide-sheet\s*\{[^}]*background:\s*var\(--app-surface\);/)
  })

  it('keeps the sheet header fixed while the page scrolls', () => {
    expect(css).toMatch(/\.guide-sheet\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*overflow:\s*hidden;/)
    expect(css).toMatch(/\.guide-scroll\s*\{[^}]*flex:\s*1;[^}]*min-height:\s*0;[^}]*overflow:\s*auto;/)
    expect(css).toMatch(/\.guide-all\[hidden\]\s*\{\s*display:\s*none;?\s*\}/)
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
