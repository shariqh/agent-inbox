// @vitest-environment jsdom
// test/dom/shared-settings-css.test.ts — how Settings → Shared location looks, read from public/style.css
// attached to the page. As hub-file-chip-css.test.ts explains, jsdom leaves var() unresolved, so a value
// that holds a token is read from the declarations of the rules that match.
import { describe, expect, it } from 'vitest'
import { renderSharedSettings } from '../../public/shared-settings.js'
import { attachStylesheet, useDomTest } from './harness.js'

useDomTest()

const declared = (el: Element) => [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules])
  .filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule && el.matches(rule.selectorText))
  .map((rule) => rule.style.cssText).join(' ')

const SIGN_IN = 'wDJB-ZQ<b>9'
const status = (state: 'waiting' | 'connected' | 'disconnected') => ({
  available: true, kind: 'google-drive', label: 'Google Drive', state, client: state === 'disconnected' ? null : { id: '1-a.apps.googleusercontent.com' },
  account: { email: 'owner@example.com' }, folder: null, problem: null,
  code: state === 'waiting' ? { user_code: SIGN_IN, address: 'https://www.google.com/device', expires_in: 1800, expires_at: '2026-11-30T12:05:00.000Z' } : null,
  projects: { all: false, names: ['alpha'] }, counts: { shared: 0, waiting: 0, failed: 0 }, failures: [],
  today: { files: 0, bytes: 0, files_limit: 300, bytes_limit: 524288000 }, paused: null,
})

async function draw(state: 'waiting' | 'connected' | 'disconnected'): Promise<HTMLElement> {
  attachStylesheet()
  const host = document.createElement('div')
  document.body.append(host)
  const section = renderSharedSettings(host, {
    fetchRef: async () => ({ ok: true, json: async () => status(state) }) as Response, schedule: () => 0, bridge: () => undefined, projects: () => ['alpha'],
  })
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
  return section
}

describe('Settings → Shared location, as drawn', () => {
  it('draws the code to type large, in monospace, as selectable text of its own class, with the characters the hub gave', async () => {
    const section = await draw('waiting')
    const code = section.querySelector<HTMLElement>('.shared-code')!
    expect(code.textContent).toBe(SIGN_IN)
    expect(code.querySelector('*')).toBeNull()
    const style = getComputedStyle(code)
    expect([style.fontSize, style.fontWeight]).toEqual(['26px', '600'])
    expect(style.fontFamily).toContain('monospace')
    expect(style.userSelect).toBe('text')
    const rule = declared(code)
    expect(rule).toContain('letter-spacing: 0.12em')
    expect(rule).toMatch(/margin: var\(--sp-2\) 0/)
  })

  it('draws the project checkboxes in the app\'s own accent, as the other styled checkboxes are', async () => {
    const section = await draw('connected')
    const boxes = [...section.querySelectorAll<HTMLInputElement>('.shared-check input[type="checkbox"]')]
    expect(boxes.map((box) => box.id)).toEqual(['shared-all', 'shared-project-0'])
    for (const box of boxes) expect(declared(box), box.id).toContain('accent-color: var(--app-accent)')
    // the app's own switch and toggle say it the same way
    const toggle = document.createElement('input')
    const inToggle = document.createElement('label')
    inToggle.className = 'settings-toggle'
    inToggle.append(toggle)
    document.body.append(inToggle)
    expect(declared(toggle)).toContain('accent-color: var(--app-accent)')
  })

  it('draws the Client ID and Client secret inputs as the app draws the Add a file type input', async () => {
    const section = await draw('disconnected')
    const fields = section.querySelector('.shared-body')!
    const links = document.createElement('form')
    links.className = 'link-add-type'
    links.innerHTML = '<label for="link-add-type-input">Add a file type</label><input id="link-add-type-input" type="text">'
    document.body.append(links)
    const own = (el: Element, property: string) => [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules])
      .filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule && el.matches(rule.selectorText) && rule.style.getPropertyValue(property) !== '')
      .map((rule) => rule.style.getPropertyValue(property)).pop()
    const reference = links.querySelector('input')!
    for (const property of ['border-radius', 'padding', 'border', 'background', 'color', 'font-size']) expect(own(reference, property), property).toBeTruthy()
    expect(own(reference, 'border')).toContain('var(--app-border)')
    for (const id of ['shared-client-id', 'shared-client-secret']) {
      const input = fields.querySelector<HTMLInputElement>(`#${id}`)!
      for (const property of ['border-radius', 'padding', 'border', 'background', 'color', 'font-size']) expect(own(input, property), `${id} ${property}`).toBe(own(reference, property))
      expect(own(input, 'width'), id).toBe('100%')
    }
    expect(fields.querySelector<HTMLInputElement>('#shared-client-secret')!.type).toBe('password')
  })
})
