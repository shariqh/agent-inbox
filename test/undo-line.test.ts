// @vitest-environment jsdom
// test/undo-line.test.ts: the Undo line (release 6, U8) and the room kept for it on calm Home (U9).
// Geometry is pinned in numbers: a 44 px pill, a 32 px button, 16 px above the 48 px slot, z 35.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { allRules, rule, stripComments, topLevel } from './look-css.js'

const root = join(import.meta.dirname, '..')
const css = readFileSync(join(root, 'public', 'style.css'), 'utf8')
const flat = topLevel(stripComments(css))
const html = readFileSync(join(root, 'public', 'index.html'), 'utf8')
const last = (selector: string) => allRules(flat).filter((r) => r.selector === selector).at(-1)?.body ?? ''

describe('the Undo line (U8)', () => {
  it('floats centred 16 px above the slot, over the card, rail and slot and under the rail tip', () => {
    const body = rule(flat, '#undoLine')
    expect(body).toMatch(/position: fixed;/)
    expect(body).toMatch(/left: 50%;/)
    expect(body).toMatch(/transform: translateX\(-50%\);/)
    expect(body).toMatch(/bottom: calc\(var\(--slot-h\) \+ var\(--sp-4\)\);/)
    expect(body).toMatch(/z-index: 35;/)
  })
  it('is a 44 px primary pill with the float, the rim, no border and 14 px onPrimary words', () => {
    const body = rule(flat, '#undoLine')
    expect(body).toMatch(/min-height: 44px;/)
    expect(body).toMatch(/border: 0;/)
    expect(body).toMatch(/border-radius: var\(--radius-pill\);/)
    expect(body).toMatch(/background: var\(--app-primary\);/)
    expect(body).toMatch(/color: var\(--app-on-primary\);/)
    expect(body).toMatch(/box-shadow: var\(--app-float-sm\), var\(--app-rim\);/)
    expect(body).toMatch(/font-size: var\(--fs-body\);/)
    expect(body).toMatch(/padding: var\(--sp-6px\) var\(--sp-6px\) var\(--sp-6px\) var\(--sp-18px\);/)
    expect(body).toMatch(/gap: var\(--sp-14px\);/)
  })
  it('hides when hidden and rises in over the base motion', () => {
    expect(rule(flat, '#undoLine[hidden]')).toMatch(/display: none;/)
    expect(rule(flat, '#undoLine')).toMatch(/animation: undo-rise var\(--motion-base\) var\(--motion-ease-out\);/)
    expect(css).toMatch(/@keyframes undo-rise \{ from \{ opacity: 0; transform: translate\(-50%, var\(--sp-6px\)\); \} to \{ opacity: 1; transform: translateX\(-50%\); \} \}/)
  })
  it('gives Undo a 32 px quiet button in the pill\'s own colours, its Z cap at 13 px', () => {
    const btn = rule(flat, '.undo-line-btn')
    expect(btn).toMatch(/height: 32px;/)
    expect(btn).toMatch(/background: transparent;/)
    expect(btn).toMatch(/color: var\(--app-on-primary\);/)
    expect(btn).toMatch(/border: 0;/)
    expect(btn).toMatch(/border-radius: var\(--radius-pill\);/)
    expect(rule(flat, '.undo-line-btn kbd')).toMatch(/font-size: var\(--fs-meta\);/)
    expect(rule(flat, '.undo-line-btn:focus-visible')).toMatch(/outline: 2px solid var\(--app-on-primary\);/)
    expect(rule(flat, '.undo-line-btn:hover')).toMatch(/text-decoration: underline;/)
  })
  it('keeps one line of words, cut with an ellipsis when long', () => {
    const words = rule(flat, '.undo-words')
    expect(words).toMatch(/white-space: nowrap;/)
    expect(words).toMatch(/text-overflow: ellipsis;/)
    expect(words).toMatch(/overflow: hidden;/)
  })
  it('is a body child: a polite status holding the words and an Undo button with a Z cap', () => {
    const doc = new DOMParser().parseFromString(html, 'text/html')
    const line = doc.getElementById('undoLine')!
    expect(line.parentElement).toBe(doc.body)
    expect(line.getAttribute('role')).toBe('status')
    expect(line.getAttribute('aria-live')).toBe('polite')
    expect(line.hasAttribute('hidden')).toBe(true)
    expect(line.className).toBe('undo-line')
    expect(line.querySelector('.undo-words')).not.toBeNull()
    const btn = line.querySelector('button.undo-line-btn')!
    expect(btn.getAttribute('type')).toBe('button')
    expect(btn.getAttribute('aria-keyshortcuts')).toBe('Z')
    expect(btn.querySelector('kbd')?.textContent).toBe('Z')
    expect(btn.textContent!.replace(/\s+/g, '')).toBe('UndoZ')
    expect(line.compareDocumentPosition(doc.querySelector('script[type="module"]')!) & 4).toBe(4)
  })
})

describe('room for the line on calm Home (U9)', () => {
  it('pads the foot of calm Home by the undo room', () => {
    expect(last('#dashboard')).toMatch(/padding-bottom: calc\(var\(--lane-gap\) \+ var\(--undo-room\)\);/)
  })
})
