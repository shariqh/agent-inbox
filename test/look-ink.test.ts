// The ink check: amber and agent teal leave the app, pink means only "needs you", red only a real
// failure, and everything else is an ink step. jsdom never resolves var() and never matches @media,
// so these tests read the rules of public/style.css as text, through the reader in look-css.ts.
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readRepo, rule, stripComments, topLevel } from './look-css.js'

const css = stripComments(readRepo('public/style.css'))
const flat = topLevel(css)

/** Each public/*.css, *.js and *.html file's name and raw text, comments included. */
const publicText = (): [string, string][] => readdirSync(join(import.meta.dirname, '..', 'public'))
  .filter((name) => /\.(?:css|js|html)$/.test(name))
  .map((name) => [name, readRepo(`public/${name}`)])

describe('amber out (S11)', () => {
  it('reads no amber or plan name in public/', () => {
    expect(publicText().filter(([, text]) => /--app-(?:warning|plan)(?![\w-])/.test(text)).map(([name]) => name)).toEqual([])
  })
  it.each([
    [':is(.sc, .qt-row).tone-working', '--sc-tone: var(--app-text);'],
    [':is(.sc, .qt-row).tone-parked, :is(.sc, .qt-row).tone-terminal', '--sc-tone: var(--app-text-soft);'],
    ['.sp-state.tone-working', '--sp-tone: var(--app-text);'],
    ['.sp-state.tone-parked, .sp-state.tone-terminal', '--sp-tone: var(--app-text-soft);'],
    ['.sessions-indicator[data-tone="fresh"] .si-dot', 'background: var(--app-text);'],
    ['.sessions-indicator[data-tone="aging"] .si-dot', 'background: var(--app-text-soft);'],
    ['.si-older', 'color: var(--app-muted);'],
    ['.ma-tone-amber', '--ma-tone: var(--app-muted);'],
    ['.chats-error', 'color: var(--app-muted);'],
    ['.find-row-problem', 'color: var(--app-text-soft);'],
    ['.chip-warm', 'background: var(--app-raise); color: var(--app-text);'],
    ['.star-btn', 'color: var(--app-text);'],
    ['.row-recovery', 'border-left: 2px solid var(--app-edge);'],
  ])('%s takes %s', (selector, declaration) => {
    expect(rule(flat, selector)).toContain(declaration)
  })
})

describe('agent teal out (S12)', () => {
  it('reads no agent name in public/', () => {
    expect(publicText().filter(([, text]) => /--app-agent(?![\w-])/.test(text)).map(([name]) => name)).toEqual([])
  })
  it.each(['.chip.chats-live', '.find-live'])('%s is ink words on a raise pill', (selector) => {
    expect(rule(flat, selector)).toMatch(/background: var\(--app-raise\);[^}]*color: var\(--app-text\);/)
  })
  it('puts a 6 px ink dot before each Live word', () => {
    const dot = rule(flat, '.chip.chats-live::before, .find-live::before')
    for (const d of ['width: var(--sp-6px);', 'height: var(--sp-6px);', 'border-radius: 50%;', 'background: currentColor;']) expect(dot).toContain(d)
  })
  it('draws both "now" marks of the ribbon with the hatch', () => {
    expect(rule(flat, '.dash-ribbon-key.now')).toContain('background: var(--app-hatch);')
    expect(rule(flat, '.dash-ribbon-bar.live::after')).toContain('background: var(--app-hatch);')
  })
  it('draws "Started here" as a raise chip with no edge', () => {
    expect(rule(flat, '.sc-here')).toMatch(/border: 1px solid transparent;[^}]*background: var\(--app-raise\);/)
  })
})
