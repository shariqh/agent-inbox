// @vitest-environment jsdom
// test/dom/hub-file-chip-css.test.ts — #634: in another Mac's Inbox a file chip that only copies its path
// must differ from one that opens by more than colour (the two colours are 1.41:1 apart in light and
// 1.47:1 in dark). With public/style.css attached, the plain chip and its Copy path icon have a dashed,
// neutral border and the chip the soft-text colour; the chip that opens keeps the link colour and its
// solid border. As css-cascade.test.ts explains, jsdom returns var() unresolved for a colour, cannot
// compute a border colour given as var(), and drops a `border` shorthand that holds color-mix(): so the
// colour and the border style are read computed, and the border colour and the opener's solid border
// from the declarations of the rules that match.
import { describe, expect, it } from 'vitest'
import { hubFileGroupHtml } from '../../public/hub-files.js'
import { linkStripHtml } from '../../public/source.js'
import { attachStylesheet, useDomTest } from './harness.js'

useDomTest()

const file = (path: string) => ({ kind: 'file' as const, key: `file:${path}`, path, label: path.slice(path.lastIndexOf('/') + 1), title: path, own: false })
// every declaration of the rules in the attached stylesheet that match `el`, in source order
const declared = (el: Element) => [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules])
  .filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule && el.matches(rule.selectorText))
  .map((rule) => rule.style.cssText).join(' ')

describe('a file chip that only copies, in another Mac\'s Inbox', () => {
  it('reads as plain text with a neutral dashed border, beside a chip that opens with its link look', () => {
    attachStylesheet()
    document.body.innerHTML = linkStripHtml([file('/Users/owner/docs/spec.md'), file('/Users/owner/run.sh')], {
      copyFiles: true,
      hubFiles: (link, parts) => hubFileGroupHtml({ ...parts, link: link as { path: string; label: string }, entity: { kind: 'item', id: 'i1' } }),
    })
    const [opens, plain] = [...document.querySelectorAll<HTMLElement>('.card-links button[data-link-kind="file"]')]
    const [opensCopy, plainCopy] = [...document.querySelectorAll<HTMLElement>('.card-links [data-link-action="copy"]')]
    expect(plain!.classList.contains('hub-file-plain')).toBe(true)

    expect(getComputedStyle(plain!).color).toBe('var(--app-text-soft)')
    expect(getComputedStyle(plain!).borderTopStyle).toBe('dashed')
    expect(declared(plain!)).toContain('border-color: var(--app-border)')

    // a link chip is small text, so it reads as ink with an underline, not as pink text
    expect(getComputedStyle(opens!).color).toBe('var(--app-text)')
    expect(getComputedStyle(opens!).borderTopStyle).not.toBe('dashed')
    expect(declared(opens!)).toContain('border: 1px solid')
    expect(declared(opens!)).not.toContain('dashed')

    // the plain group's Copy path icon: the same neutral, dashed border; the opener's keeps its own
    expect(getComputedStyle(plainCopy!).borderTopStyle).toBe('dashed')
    expect(declared(plainCopy!)).toContain('border-color: var(--app-border)')
    expect(getComputedStyle(opensCopy!).borderTopStyle).not.toBe('dashed')
    expect(declared(opensCopy!)).not.toContain('var(--app-border)')
  })
})
