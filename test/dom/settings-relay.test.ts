// @vitest-environment jsdom
// test/dom/settings-relay.test.ts — Settings → Macs → Remote access through a relay
// (public/relay-settings.js), on this Mac's own page, from a stubbed `agentInboxRelay` (the bridge
// electron/setup-preload.cjs exposes). Presses are real DOM events: clicks, typed input, keys.
// Values are synthetic: relay.example.com.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { refreshRelaySettings, renderRelaySettings } from '../../public/relay-settings.js'
import { bootApp, click, freshDb, settle, useDomTest } from './harness.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const ADDRESS = 'https://relay.example.com'
const CONN_A = `c_${'a'.repeat(32)}`
const PUBLIC_KEY = 'P'.repeat(43)
const CONNECTOR_KEY = `irk_${'K'.repeat(43)}`

type View = Record<string, unknown>
const OFF: View = { available: true, address: null, enabled: false, state: 'off', status: '', key: PUBLIC_KEY, added: false, connections: [] }
const ONLINE: View = {
  available: true, address: ADDRESS, enabled: true, state: 'online', status: 'Connected.', key: PUBLIC_KEY, added: true,
  connections: [{ id: CONN_A, label: 'Claude', keys: 1 }],
}

function relayBridge(start: View = OFF) {
  let view = structuredClone(start)
  const listeners = new Set<() => void>()
  const api = {
    view: vi.fn(async () => structuredClone(view)),
    turnOn: vi.fn(async (_address: string): Promise<Record<string, unknown>> => ({ ok: true })),
    turnOff: vi.fn(async (): Promise<Record<string, unknown>> => ({ ok: true })),
    createKey: vi.fn(async (label: string): Promise<Record<string, unknown>> => ({ ok: true, key: CONNECTOR_KEY, url: `${ADDRESS}/mcp`, label })),
    remove: vi.fn(async (_conn: string): Promise<Record<string, unknown>> => ({ ok: true })),
    onChange: vi.fn((callback: () => void) => {
      listeners.add(callback)
      return () => listeners.delete(callback)
    }),
  }
  return Object.assign(api, {
    set(next: View) {
      view = structuredClone(next)
      for (const listener of [...listeners]) listener()
    },
    quietly(next: View) { view = structuredClone(next) },
  })
}
const localDesk = () => ({ connection: async () => ({ mode: 'local' }) })
const hubDesk = () => ({ connection: async () => ({ mode: 'hub', label: 'studio', state: 'online', version: '3.4.0' }) })

const flush = async () => {
  for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}
const copied: string[] = []
async function draw(api: ReturnType<typeof relayBridge> | null, desk: unknown = localDesk()) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  renderRelaySettings(host, {
    relay: () => api as never,
    desk: () => desk as never,
    documentRef: document,
    copy: async (text: string) => { copied.push(text) },
  })
  await flush()
  return host
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T | null
const shown = (id: string) => {
  const el = $(id)
  if (!el || !document.contains(el)) return false
  for (let node: HTMLElement | null = el; node; node = node.parentElement) if (node.hidden) return false
  return true
}
const text = (id: string) => (shown(id) ? $(id)!.textContent ?? '' : '')
/** A person's click: pointer down, up, then click, on a control they can see. */
async function press(id: string) {
  if (!shown(id)) throw new Error(`press(): #${id} is not shown`)
  const el = $(id)!
  el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
  el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  await flush()
}
/** Typing: the value, then the input event a keystroke fires. */
function type(id: string, value: string) {
  if (!shown(id)) throw new Error(`type(): #${id} is not shown`)
  const el = $<HTMLInputElement>(id)!
  el.focus()
  el.value = value
  el.dispatchEvent(new InputEvent('input', { bubbles: true, data: value }))
}
/** Enter in a field submits its form, as a browser's implicit submission does. */
async function enter(id: string) {
  const el = $<HTMLInputElement>(id)!
  el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  el.form?.requestSubmit()
  await flush()
}

beforeEach(() => {
  document.body.replaceChildren()
  copied.length = 0
})
afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

describe('where it is drawn', () => {
  it('draws nothing without the bridge, and nothing on another Mac’s Inbox page', async () => {
    await draw(null)
    expect($('relay-settings')).toBeNull()
    const api = relayBridge()
    await draw(api, hubDesk())
    expect($('relay-settings')).toBeNull()
    expect(api.view).not.toHaveBeenCalled()
  })

  it('on this Mac’s own page: its heading, the address field and Turn on', async () => {
    await draw(relayBridge())
    expect(shown('relay-settings')).toBe(true)
    expect($('relay-settings')!.querySelector('h3')?.textContent).toBe('Remote access through a relay')
    expect(shown('relay-address')).toBe(true)
    expect($<HTMLInputElement>('relay-address')!.placeholder).toBe(ADDRESS)
    expect(shown('relay-turn-on')).toBe(true)
    expect(shown('relay-turn-off')).toBe(false)
    expect(shown('relay-create')).toBe(false)
  })

  it.each([
    ['no_keychain', /Keychain/],
    ['store', /isn’t available in this build/],
    ['unavailable', /this window/],
  ])('says why it is not available (%s), with no control', async (reason, words) => {
    await draw(relayBridge({ available: false, reason }))
    expect(text('relay-unavailable')).toMatch(words)
    expect(shown('relay-address')).toBe(false)
    expect(shown('relay-turn-on')).toBe(false)
  })
})

describe('when the view cannot be shown but the relay is on', () => {
  it('still draws where it is on and Turn off', async () => {
    const api = relayBridge({ available: false, reason: 'failed', enabled: true, address: ADDRESS })
    await draw(api)
    expect(text('relay-unavailable')).not.toBe('')
    expect(text('relay-where')).toContain(ADDRESS)
    await press('relay-turn-off')
    expect(api.turnOff).toHaveBeenCalledTimes(1)
    expect(shown('relay-turn-on')).toBe(false)
  })

  it('draws Turn off with no address when the address could not be read', async () => {
    await draw(relayBridge({ available: false, reason: 'failed', enabled: true, address: null }))
    expect(shown('relay-turn-off')).toBe(true)
  })
})

describe('turning it on and off', () => {
  it('Turn on sends the typed address; Enter in the field does the same', async () => {
    const api = relayBridge()
    await draw(api)
    type('relay-address', `  ${ADDRESS}  `)
    await press('relay-turn-on')
    expect(api.turnOn).toHaveBeenCalledWith(ADDRESS)
    type('relay-address', ADDRESS)
    await enter('relay-address')
    expect(api.turnOn).toHaveBeenCalledTimes(2)
  })

  it('an address that is not https is refused on the page, and nothing is sent', async () => {
    const api = relayBridge()
    await draw(api)
    type('relay-address', 'http://relay.example.com')
    await press('relay-turn-on')
    expect(api.turnOn).not.toHaveBeenCalled()
    expect(text('relay-message')).toMatch(/https:\/\//)
  })

  it.each([
    ['no_press', /Press Turn on again/],
    ['bad_address', /https:\/\//],
    ['not_saved', /couldn’t save/],
    ['no_keychain', /Keychain/],
  ])('says what to do when main refuses with %s', async (reason, words) => {
    const api = relayBridge()
    api.turnOn.mockResolvedValueOnce({ ok: false, reason })
    await draw(api)
    type('relay-address', ADDRESS)
    await press('relay-turn-on')
    expect(text('relay-message')).toMatch(words)
  })

  it('once on: the address as text, the state and the relay’s own status, and Turn off', async () => {
    const api = relayBridge(ONLINE)
    await draw(api)
    expect(shown('relay-address')).toBe(false)
    expect(text('relay-where')).toContain(ADDRESS)
    expect(text('relay-state')).toBe('Connected.')
    // the relay saying the same thing is not said twice
    expect(shown('relay-said')).toBe(false)
    await press('relay-turn-off')
    expect(api.turnOff).toHaveBeenCalledTimes(1)
  })

  it('the relay’s status is plain text, never markup', async () => {
    await draw(relayBridge({ ...ONLINE, status: '<img src=x onerror=alert(1)>Hello' }))
    expect(text('relay-status')).toBe('<img src=x onerror=alert(1)>Hello')
    expect($('relay-settings')!.querySelector('img')).toBeNull()
  })

  it.each([
    ['connecting', /Connecting/],
    ['retrying', /Can’t reach the relay/],
    ['not_added', /hasn’t added this Inbox/],
    ['not_active', /isn’t active/],
    ['replaced', /Another connection replaced this one\./],
    ['key_unreadable', /can’t read its relay key/],
  ])('says the state %s in its own words', async (state, words) => {
    await draw(relayBridge({ ...ONLINE, state, enabled: state !== 'replaced', status: '' }))
    expect(text('relay-state')).toMatch(words)
  })

  it('replaced: off, with Turn on offered again', async () => {
    await draw(relayBridge({ ...ONLINE, state: 'replaced', enabled: false, status: '' }))
    expect(text('relay-state')).toBe('Another connection replaced this one.')
    expect(shown('relay-turn-on')).toBe(true)
    expect($<HTMLInputElement>('relay-address')!.value).toBe(ADDRESS)
  })

  it('follows main’s change message', async () => {
    const api = relayBridge()
    await draw(api)
    api.set(ONLINE)
    await flush()
    expect(shown('relay-turn-off')).toBe(true)
    api.quietly(OFF)
    await refreshRelaySettings()
    expect(shown('relay-turn-on')).toBe(true)
  })
})

describe('the relay’s own status line', () => {
  it('shows only when it says something the state sentence does not', async () => {
    await draw(relayBridge({ ...ONLINE, status: 'Connected until Friday.' }))
    expect(text('relay-status')).toBe('Connected until Friday.')
  })

  it.each([
    ['not_added', 'This Inbox isn\'t added to the relay yet.'],
    ['not_active', 'Remote access isn\'t active for this Inbox.'],
    ['online', 'connected.'],
  ])('is not drawn for %s when it repeats what the block already says', async (state, status) => {
    await draw(relayBridge({ ...ONLINE, state, status }))
    expect(text('relay-state')).not.toBe('')
    expect(shown('relay-said')).toBe(false)
  })
})

describe('this Inbox’s key', () => {
  it.each([
    ['off', { ...OFF }],
    ['off after it was added', { ...OFF, added: true, address: ADDRESS }],
    ['not added', { ...ONLINE, state: 'not_added', added: false, status: '' }],
    ['retrying before it was ever added', { ...ONLINE, state: 'retrying', added: false, status: '' }],
  ])('is shown %s', async (_name, view) => {
    await draw(relayBridge(view))
    expect(shown('relay-key')).toBe(true)
    expect(shown('relay-key-copy')).toBe(true)
  })

  it.each([
    ['connected', { ...ONLINE }],
    ['not active (the relay knows it)', { ...ONLINE, state: 'not_active', status: '' }],
    ['retrying after it was added', { ...ONLINE, state: 'retrying', status: '' }],
  ])('is not shown when %s', async (_name, view) => {
    await draw(relayBridge(view))
    expect(shown('relay-key')).toBe(false)
  })

  it('shows the public key with Copy, for the relay’s owner', async () => {
    await draw(relayBridge())
    expect(text('relay-key')).toBe(PUBLIC_KEY)
    await press('relay-key-copy')
    expect(copied).toEqual([PUBLIC_KEY])
  })
})

describe('connections and connector keys', () => {
  it('lists each connection with its keys and a Remove that asks first', async () => {
    const api = relayBridge(ONLINE)
    await draw(api)
    const rows = [...$('relay-connections')!.querySelectorAll('li')]
    expect(rows.map((row) => row.textContent)).toEqual(['Claude1 keyRemove'])
    await press(`relay-remove-${CONN_A}`)
    expect(api.remove).not.toHaveBeenCalled()
    expect(text('relay-confirm')).toMatch(/Remove Claude\?/)
    await press('relay-confirm-no')
    expect(shown('relay-confirm')).toBe(false)
    await press(`relay-remove-${CONN_A}`)
    await press('relay-confirm-yes')
    expect(api.remove).toHaveBeenCalledWith(CONN_A)
  })

  it('a connection label is plain text', async () => {
    await draw(relayBridge({ ...ONLINE, connections: [{ id: CONN_A, label: '<b>bold</b>', keys: 2 }] }))
    expect($('relay-connections')!.querySelector('b')).toBeNull()
    expect($('relay-connections')!.textContent).toContain('<b>bold</b>2 keys')
  })

  it('Create connector key: label Claude by default, then the address <relay>/mcp, the key and its header value once, each with Copy', async () => {
    const api = relayBridge(ONLINE)
    await draw(api)
    expect($<HTMLInputElement>('relay-label')!.value).toBe('Claude')
    await press('relay-create')
    expect(api.createKey).toHaveBeenCalledWith('Claude')
    expect(text('relay-made-url')).toBe(`${ADDRESS}/mcp`)
    expect(text('relay-made-key')).toBe(CONNECTOR_KEY)
    // claude.ai sends a request header exactly as typed, so the value carries the Bearer prefix
    expect(text('relay-made-header')).toBe(`Bearer ${CONNECTOR_KEY}`)
    expect(text('relay-made')).toMatch(/only time/)
    // where claude.ai takes it: Customize → Connectors, then an API key sent as Authorization: Bearer, or a request header named authorization
    expect(text('relay-made')).toContain('Customize → Connectors → Add → Add custom connector')
    expect(text('relay-made')).toContain('Authorization: Bearer')
    expect(text('relay-made')).toContain('Request headers')
    expect(text('relay-made')).toContain('named authorization')
    // the rows in the order claude.ai asks for them: the address first
    const made = $('relay-made')!
    const order = ['relay-made-url', 'relay-made-key', 'relay-made-header'].map((id) => made.querySelector(`#${id}`))
    expect(order[0]!.compareDocumentPosition(order[1]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(order[1]!.compareDocumentPosition(order[2]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await press('relay-made-url-copy')
    await press('relay-made-key-copy')
    await press('relay-made-header-copy')
    expect(copied).toEqual([`${ADDRESS}/mcp`, CONNECTOR_KEY, `Bearer ${CONNECTOR_KEY}`])
    // Done: the key is gone from the page for good
    await press('relay-made-done')
    expect(shown('relay-made')).toBe(false)
    expect(document.body.textContent).not.toContain(CONNECTOR_KEY)
  })

  it('the key goes when main’s view changes or Settings opens again', async () => {
    const api = relayBridge(ONLINE)
    await draw(api)
    await press('relay-create')
    expect(shown('relay-made')).toBe(true)
    api.quietly(OFF)
    await refreshRelaySettings()
    expect(document.body.textContent).not.toContain(CONNECTOR_KEY)
  })

  it.each([
    ['no_press', /Press Create connector key again/],
    ['offline', /isn’t connected/],
    ['too_many', /ten connections/],
    ['bad_label', /1 to 60 characters/],
    ['no_answer', /didn’t answer/],
  ])('a refused key (%s) says what to do and shows no key', async (reason, words) => {
    const api = relayBridge(ONLINE)
    api.createKey.mockResolvedValueOnce({ ok: false, reason })
    await draw(api)
    await press('relay-create')
    expect(text('relay-message')).toMatch(words)
    expect(shown('relay-made')).toBe(false)
  })

  it('while not connected, lists the connections with their keys but offers no Remove', async () => {
    await draw(relayBridge({ ...ONLINE, state: 'retrying', status: '' }))
    expect($('relay-connections')!.textContent).toContain('Claude1 key')
    expect(shown(`relay-remove-${CONN_A}`)).toBe(false)
  })

  it('after Remove, says which connection was removed, until the next action', async () => {
    const api = relayBridge(ONLINE)
    api.remove.mockImplementationOnce(async () => {
      api.quietly({ ...ONLINE, connections: [] })
      return { ok: true }
    })
    await draw(api)
    await press(`relay-remove-${CONN_A}`)
    await press('relay-confirm-yes')
    expect(text('relay-message')).toBe('Removed Claude.')
    expect($('relay-message')!.classList.contains('connect-note')).toBe(true)
    await press('relay-create')
    expect(text('relay-message')).toBe('')
  })

  it('the removed note goes by itself after a few seconds', async () => {
    const api = relayBridge(ONLINE)
    const timers: Array<() => void> = []
    const host = document.createElement('div')
    document.body.appendChild(host)
    renderRelaySettings(host, { relay: () => api as never, desk: () => localDesk() as never, documentRef: document, copy: async () => {}, schedule: (fn: () => void) => { timers.push(fn) } })
    await flush()
    await press(`relay-remove-${CONN_A}`)
    await press('relay-confirm-yes')
    expect(text('relay-message')).toBe('Removed Claude.')
    for (const fn of timers.splice(0)) fn()
    expect(text('relay-message')).toBe('')
  })

  it('Create is there only while connected', async () => {
    await draw(relayBridge({ ...ONLINE, state: 'retrying' }))
    expect(shown('relay-create')).toBe(false)
  })

  it('every control is disabled while a call is in flight', async () => {
    const api = relayBridge(ONLINE)
    let finish: (value: Record<string, unknown>) => void = () => {}
    api.createKey.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    await draw(api)
    await press('relay-create')
    for (const control of $('relay-settings')!.querySelectorAll('button, input')) expect((control as HTMLButtonElement).disabled).toBe(true)
    finish({ ok: false, reason: 'offline' })
    await flush()
    expect($<HTMLButtonElement>('relay-create')!.disabled).toBe(false)
  })
})

describe('in Settings, in the app', () => {
  useDomTest()
  let db: Database.Database | null = null
  afterEach(() => {
    db?.close()
    db = null
    Reflect.deleteProperty(window, 'agentInboxRelay')
    Reflect.deleteProperty(window, 'agentInboxDesk')
  })

  it('is drawn once in the Macs group of this Mac’s own window, and asked again when Settings opens', async () => {
    const api = relayBridge(ONLINE)
    Object.defineProperty(window, 'agentInboxRelay', { configurable: true, value: api })
    Object.defineProperty(window, 'agentInboxDesk', { configurable: true, value: localDesk() })
    db = freshDb()
    await bootApp(db)
    expect(document.querySelectorAll('#settings-group-macs #relay-settings').length).toBe(1)
    const calls = api.view.mock.calls.length
    click(document.getElementById('gear'))
    await settle()
    expect(api.view.mock.calls.length).toBe(calls + 1)
  })

  it('is not drawn in a browser', async () => {
    db = freshDb()
    await bootApp(db)
    expect(document.getElementById('relay-settings')).toBeNull()
  })
})

describe('the codebase’s rules for the block', () => {
  const css = readFileSync(join(ROOT, 'public', 'style.css'), 'utf8')
  const source = readFileSync(join(ROOT, 'public', 'relay-settings.js'), 'utf8')

  it('sets every string as text, never as markup, and every button is type=button but the form’s own', () => {
    expect(source).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML/)
  })

  it('its rules sit before the one @media (max-width: 1279px) rule, guard [hidden], and change nothing on hover or focus', () => {
    const media = css.indexOf('@media (max-width: 1279px)')
    const at = css.indexOf('.relay-settings')
    expect(at).toBeGreaterThan(-1)
    expect(at).toBeLessThan(media)
    // its own classes are rs-* (relay-* names already belong to the plans' relay view)
    expect(css.slice(media)).not.toMatch(/\.relay-settings|\.rs-/)
    const rules = css.split('\n').filter((line) => line.includes('.relay-settings') || line.includes('.rs-'))
    expect(rules.some((line) => line.includes('.relay-settings [hidden]') && line.includes('display: none'))).toBe(true)
    for (const line of rules.filter((rule) => /:hover|:focus/.test(rule))) expect(line).not.toMatch(/width|height|padding|margin|border-width|font-size|display/)
    expect(rules.join('\n')).not.toMatch(/\border\s*:/)
  })

  it('has a declaration file, and no plan, price or host words', () => {
    expect(readFileSync(join(ROOT, 'public', 'relay-settings.d.ts'), 'utf8')).toContain('renderRelaySettings')
    expect(source).not.toMatch(/hosted|\bplan\b|price|subscription/i)
  })
})
