// The Agent cards tab: release 2 puts every place in the rail as an icon at every width, named by the
// rail's tip and its own label, so no container query hides its name any more.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = join(import.meta.dirname, '..')
const css = readFileSync(join(root, 'public', 'style.css'), 'utf8')
const html = readFileSync(join(root, 'public', 'index.html'), 'utf8')

describe('the Agent cards tab in a phone-width tab row', () => {
  it('hides no place\'s name by a container query: every place is an icon in the rail at every width', () => {
    expect(css).not.toMatch(/@container compact-masthead[^{]*\{\s*\.tabstrip \.tab[^{]*\.tab-name \{ display: none/)
    // it stays inside the one responsive width query's rules: there is still only one
    expect(css.match(/@media \(max-width: \d+px\)/g)).toHaveLength(1)
  })

  it('brings a chosen tab into view', () => {
    const app = readFileSync(join(root, 'public', 'app.js'), 'utf8')
    const select = app.slice(app.indexOf('function selectTab('), app.indexOf('function selectTab(') + 2600)
    expect(select).toContain("scrollIntoView?.({ block: 'nearest', inline: 'nearest' })")
  })

  it('wraps the tab in the element its container rule styles (a class the markup and the stylesheet must share)', () => {
    // the test DOM has no layout, so a mismatch here shows only as a full-width grid in the real app
    const wrapper = /<section class="panel" id="cards"[^>]*>\s*<div class="([^"]+)">/.exec(html)?.[1]
    expect(wrapper).toBe('agent-cards')
    expect(css).toMatch(/\.agent-cards \{\s*container: agent-cards \/ inline-size;/)
    expect(css).toMatch(/@container agent-cards \(max-width: 700px\)/)
    for (const name of ['agent-cards-home', 'agent-cards-off', 'agent-cards-agent']) {
      expect(html).toContain(`class="${name}"`)
      expect(css).toContain(`.${name}`)
    }
  })

  it('keeps the tab named when its text is not drawn, by its label and the tip, never a title (R4)', () => {
    const tab = /<button class="tab"[^>]*data-tab="cards"[^>]*>/.exec(html)?.[0] ?? ''
    expect(tab).toContain('aria-label="Agent cards"')
    expect(tab).toContain('data-tip="Agent cards"')
    expect(tab).not.toContain('title=')
    expect(html).toMatch(/data-tab="cards"[\s\S]{0,400}<span class="tab-name">Agent cards<\/span>/)
  })
})
