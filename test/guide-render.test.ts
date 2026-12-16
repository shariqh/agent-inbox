// @vitest-environment jsdom
// test/guide-render.test.ts — the guide page's Markdown drawn as elements (public/guide-render.js).
import { describe, expect, it } from 'vitest'
import { renderGuideBody } from '../public/guide-render.js'

const draw = (markdown: string) => {
  const host = document.createElement('div')
  host.append(renderGuideBody(document, markdown))
  return host
}

describe('renderGuideBody', () => {
  it('draws a heading, a numbered list, bullets and a bold label', () => {
    const host = draw([
      '## Turn it on',
      '',
      '1. Open **Settings**.',
      '2. Press **Check now**.',
      '',
      '## If something’s off',
      '',
      '- First problem.',
      '- Second problem.',
      '',
      'A closing line.',
    ].join('\n'))
    expect([...host.querySelectorAll('h3')].map((h) => h.textContent)).toEqual(['Turn it on', 'If something’s off'])
    expect([...host.querySelectorAll('ol > li')].map((li) => li.textContent)).toEqual(['Open Settings.', 'Press Check now.'])
    expect([...host.querySelectorAll('ul > li')].map((li) => li.textContent)).toEqual(['First problem.', 'Second problem.'])
    expect([...host.querySelectorAll('span.guide-label')].map((el) => el.textContent)).toEqual(['Settings', 'Check now'])
    expect(host.querySelector('p')?.textContent).toBe('A closing line.')
  })

  it('leaves out the title and the summary of a whole page', () => {
    const host = draw('# A page\n\nThe summary.\n\n## Do it\n\n1. Step.\n')
    expect(host.textContent).not.toContain('A page')
    expect(host.textContent).not.toContain('The summary.')
    expect(host.querySelector('h3')?.textContent).toBe('Do it')
  })

  it('draws a guide link as a button and an https link as a web link', () => {
    const host = draw('See [Agents](guide:agents) and [the site](https://example.com/page).')
    const button = host.querySelector('button[data-guide="agents"]')!
    expect(button.textContent).toBe('Agents')
    expect(button.className).toBe('guide-link')
    const link = host.querySelector<HTMLAnchorElement>('a[data-link-kind="web"]')!
    expect(link.href).toBe('https://example.com/page')
    expect(link.className).toBe('settings-link')
    expect(link.textContent).toBe('the site')
  })

  it('draws markup and unsafe links as plain text', () => {
    const host = draw('Look <img src=x onerror=alert(1)> here.\n\n[x](javascript:alert(1)) and [y](http://example.com) and [z](file.md)')
    expect(host.querySelector('img, a, button')).toBeNull()
    expect(host.textContent).toContain('<img src=x onerror=alert(1)>')
    expect(host.textContent).toContain('[x](javascript:alert(1))')
    expect(host.textContent).toContain('[y](http://example.com)')
  })

  it('draws a line that is none of its shapes as a paragraph of text', () => {
    const host = draw('Some *plain* words with `ticks`.')
    expect(host.querySelector('p')?.textContent).toBe('Some *plain* words with `ticks`.')
    expect(host.children).toHaveLength(1)
  })
})
