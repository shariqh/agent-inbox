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

const status = (state: 'waiting' | 'connected' | 'disconnected', builtIn: boolean) => ({
  available: true, kind: 'google-drive', label: 'Google Drive', state, built_in: builtIn,
  client: state === 'disconnected' ? null : { kind: 'own', id: '1-a.apps.googleusercontent.com' },
  account: { email: 'owner@example.com' }, folder: null, problem: null,
  sign_in: state === 'waiting' ? { expires_at: '2026-11-30T12:05:00.000Z' } : null,
  projects: { all: false, names: ['alpha'] }, counts: { shared: 0, waiting: 0, failed: 0 }, failures: [],
  today: { files: 0, bytes: 0, files_limit: 300, bytes_limit: 524288000 }, paused: null,
})

async function draw(state: 'waiting' | 'connected' | 'disconnected', builtIn = false): Promise<HTMLElement> {
  // one section in the document at a time: an id is looked up in the whole document
  document.head.replaceChildren()
  document.body.replaceChildren()
  attachStylesheet()
  const host = document.createElement('div')
  document.body.append(host)
  const section = renderSharedSettings(host, {
    fetchRef: async () => ({ ok: true, json: async () => status(state, builtIn) }) as Response, schedule: () => 0, bridge: () => undefined, projects: () => ['alpha'],
  })
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
  return section
}

describe('Settings → Shared location, as drawn', () => {
  it('draws the signing-in screen as plain lines and a Cancel, with nothing left of the code to type', async () => {
    const section = await draw('waiting')
    expect([...section.querySelectorAll('.shared-body p')].map((p) => p.className)).toEqual(['', ''])
    expect(section.querySelectorAll('.shared-code, .shared-address, a')).toHaveLength(0)
    const rules = [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules]).filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule)
    expect(rules.filter((rule) => /shared-code|shared-address/.test(rule.selectorText)).map((rule) => rule.selectorText)).toEqual([])
  })

  it('draws Use my own Google client as What is copied is drawn', async () => {
    const section = await draw('disconnected', true)
    const own = section.querySelector('details.shared-own > summary')!
    const what = section.querySelector('details.shared-what > summary')!
    expect(own.textContent).toBe('Use my own Google client')
    expect(declared(own)).toBe(declared(what))
    expect(declared(own)).toContain('cursor: pointer')
  })

  it('moves nothing on focus or hover: a rule for the section that only applies then sets no size, space or place', async () => {
    const section = await draw('disconnected', true)
    section.querySelector('details.shared-own')!.setAttribute('open', '')
    const layout = /^(?:margin(?:-.+)?|padding(?:-.+)?|border(?:-(?:top|right|bottom|left))?(?:-width)?|(?:min-|max-)?(?:width|height)|display|position|top|right|bottom|left|inset|font-size|font-weight|line-height|letter-spacing|(?:row-|column-)?gap|flex(?:-.+)?|grid(?:-.+)?|order|transform|visibility)$/
    const dynamic = [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules])
      .filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule && /:(?:hover|focus|focus-visible|focus-within|active)\b/.test(rule.selectorText))
      .filter((rule) => {
        const at = rule.selectorText.replace(/:(?:hover|focus|focus-visible|focus-within|active)\b/g, '')
        try {
          return [...section.querySelectorAll('*')].some((el) => el.matches(at))
        } catch {
          // a selector only a state makes whole (`:not(:focus-within)`) is not one of this section's
          return false
        }
      })
    expect(dynamic.length).toBeGreaterThan(0)
    for (const rule of dynamic) {
      const props = [...Array(rule.style.length).keys()].map((i) => rule.style.item(i))
      expect(props.filter((prop) => layout.test(prop)), rule.selectorText).toEqual([])
    }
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
