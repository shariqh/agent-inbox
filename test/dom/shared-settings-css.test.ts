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

  it('keeps no style for the client fields and the disclosure that are gone', async () => {
    await draw('disconnected', true)
    const rules = [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules]).filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule)
    expect(rules.filter((rule) => /shared-field|shared-own/.test(rule.selectorText)).map((rule) => rule.selectorText)).toEqual([])
  })

  it('moves nothing on focus or hover: a rule for the section that only applies then sets no size, space or place', async () => {
    const layout = /^(?:margin(?:-.+)?|padding(?:-.+)?|border(?:-(?:top|right|bottom|left))?(?:-width)?|(?:min-|max-)?(?:width|height)|display|position|top|right|bottom|left|inset|font-size|font-weight|line-height|letter-spacing|(?:row-|column-)?gap|flex(?:-.+)?|grid(?:-.+)?|order|transform|visibility)$/
    const dynamicFor = (root: Element) => [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules])
      .filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule && /:(?:hover|focus|focus-visible|focus-within|active)\b/.test(rule.selectorText))
      .filter((rule) => {
        const at = rule.selectorText.replace(/:(?:hover|focus|focus-visible|focus-within|active)\b/g, '')
        try {
          return [...root.querySelectorAll('*')].some((el) => el.matches(at))
        } catch {
          // a selector only a state makes whole (`:not(:focus-within)`) is not one of this section's
          return false
        }
      })
    for (const [state, builtIn] of [['disconnected', true], ['disconnected', false], ['waiting', true], ['connected', true]] as const) {
      const section = await draw(state, builtIn)
      for (const rule of dynamicFor(section)) {
        const props = [...Array(rule.style.length).keys()].map((i) => rule.style.item(i))
        expect(props.filter((prop) => layout.test(prop)), `${state} ${rule.selectorText}`).toEqual([])
      }
    }
    // the scan finds a focus rule where one applies: the Add a file type input's, on the same sheet
    const links = document.createElement('form')
    links.className = 'link-add-type'
    links.innerHTML = '<input type="text">'
    document.body.append(links)
    expect(dynamicFor(links).length).toBeGreaterThan(0)
  })

  it('draws the project checkboxes in ink, as the other native checkboxes are', async () => {
    const section = await draw('connected')
    const boxes = [...section.querySelectorAll<HTMLInputElement>('.shared-check input[type="checkbox"]')]
    expect(boxes.map((box) => box.id)).toEqual(['shared-all', 'shared-project-0'])
    for (const box of boxes) expect(declared(box), box.id).toContain('accent-color: var(--app-text)')
    // the app's own switch is drawn, not native
    const toggle = document.createElement('input')
    toggle.type = 'checkbox'
    const inToggle = document.createElement('label')
    inToggle.className = 'settings-row settings-switch-row'
    inToggle.append(toggle)
    document.body.append(inToggle)
    expect(declared(toggle)).toContain('appearance: none')
    expect(declared(toggle)).toContain('width: 40px')
  })
})
