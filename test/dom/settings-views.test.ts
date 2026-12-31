// @vitest-environment jsdom
// test/dom/settings-views.test.ts: Settings as one page on the booted app (release 3). The groups each
// view has (this Mac's eight, the other Mac's three, a guest's two), the lines a browser draws where
// a card's controls live in the app, opening at the top on General with no group kept, the folds
// painted from the settings index and repainted once per frame however many cards change, and the
// arrows left to scroll the page once the index has put focus on a heading. The index on a bare
// host is in settings-groups.test.ts.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { SETTINGS_INDEX, resolve } from '../../public/settings-index.js'
import { insertItem } from '../../src/store.js'
import { createViewer } from '../../src/viewer.js'
import { scratchDir } from '../scratch.js'
import { bootApp, click, freshDb, settle, useDomTest } from './harness.js'

useDomTest()

const SEVEN = ['General', 'Inbox', 'Projects', 'Google Drive', 'Opening files', 'Macs', 'Agents', 'Updates']

let db: Database.Database | null = null
const defined: Array<[object, string, PropertyDescriptor | undefined]> = []

/** Defines a value on `target`, put back after the test: jsdom keeps one window for the whole file. */
function define(target: object, name: string, value: unknown) {
  defined.push([target, name, Object.getOwnPropertyDescriptor(target, name)])
  Object.defineProperty(target, name, { value, configurable: true, writable: true })
}

afterEach(() => {
  db?.close()
  db = null
  for (const name of ['agentInboxDesk', 'agentInboxSetup']) Reflect.deleteProperty(window, name)
  for (const [target, name, was] of defined.splice(0).reverse()) {
    if (was) Object.defineProperty(target, name, was)
    else Reflect.deleteProperty(target, name)
  }
  document.body.replaceChildren()
})

function seed() {
  db = freshDb()
  insertItem(db, { project: 'garden', agent: 'claude', stream: 'main', kind: 'question', title: 'Water it?', detail: 'One ask.' })
  return db
}

/** The other Mac's page: the hub view's bridge, as electron/remote-preload.cjs exposes it. */
function otherMac() {
  Object.defineProperty(window, 'agentInboxDesk', {
    configurable: true,
    value: {
      available: vi.fn(async () => ({ open: false })),
      connection: vi.fn(async () => ({ mode: 'hub', label: 'studio', state: 'online', version: '3.3.1' })),
      onConnection: vi.fn(() => () => {}),
      retry: vi.fn(async () => ({ ok: false })),
    },
  })
}

async function openSettings() {
  click(document.getElementById('gear'))
  await settle()
}

const texts = (selector: string) => [...document.querySelectorAll(`#setup ${selector}`)].map((el) => el.textContent)
const guideLabels = () => [...document.querySelectorAll('#setup .settings-head .guide-link')].map((el) => el.getAttribute('aria-label'))
const entry = (id: string) => document.querySelector<HTMLElement>(`#setup .settings-nav .settings-tab[data-group="${id}"]`)!
const currentGroup = () => document.querySelector<HTMLElement>('#setup .settings-tab[aria-current="true"]')?.dataset.group
const fold = (id: string) => document.querySelector<HTMLDetailsElement>(`#settings-section-${id} .settings-fold`)!

describe('the groups each view has', () => {
  it('this Mac: eight groups in order, each with its heading and Guide link', async () => {
    await bootApp(seed())
    await openSettings()
    expect(texts('.settings-tab')).toEqual(SEVEN)
    expect(texts('.settings-heading')).toEqual(SEVEN)
    expect(guideLabels()).toEqual(SEVEN.map((label) => `Guide: ${label}`))
  })

  it('the other Mac\'s page: General, Inbox and Google Drive, and the closing line under the index', async () => {
    otherMac()
    await bootApp(seed())
    await openSettings()
    const three = ['General', 'Inbox', 'Google Drive']
    expect(texts('.settings-tab')).toEqual(three)
    expect(texts('.settings-heading')).toEqual(three)
    expect(guideLabels()).toEqual(three.map((label) => `Guide: ${label}`))
    expect(document.querySelector('#setup .settings-side')!.lastElementChild!.id).toBe('hub-settings-note')
  })

  it('a guest\'s page: General and Inbox, no Google Drive', async () => {
    const d = seed()
    const viewer = createViewer(d, {
      agentHome: scratchDir('settings-views-guest-'),
      scope: ['garden'],
      guestOf: () => ({ login: 'friend@example.com', name: null, projects: ['garden'], agents: [] }),
    })
    otherMac()
    await bootApp(d, { interceptFetch: async (input, init) => await viewer.request(String(input), init) })
    await openSettings()
    expect(document.documentElement.hasAttribute('data-guest')).toBe(true)
    const two = SEVEN.slice(0, 2)
    expect(texts('.settings-tab')).toEqual(two)
    expect(texts('.settings-heading')).toEqual(two)
    expect(guideLabels()).toEqual(two.map((label) => `Guide: ${label}`))
    expect(document.getElementById('settings-section-drive')).toBeNull()
    expect(document.getElementById('settings-group-drive')).toBeNull()
  })
})

describe('the browser lines (V4)', () => {
  it('in a browser, Macs and Updates say where their controls live', async () => {
    await bootApp(seed())
    await openSettings()
    expect(document.getElementById('settings-macs-hint')!.textContent).toBe('Set up sharing and other Macs in the Agent Inbox app.')
    expect(document.getElementById('settings-macs-hint')!.parentElement!.id).toBe('settings-group-macs')
    expect(document.getElementById('settings-group-updates')!.firstElementChild!.id).toBe('settings-updates-hint')
    expect(document.getElementById('settings-updates-hint')!.textContent).toBe('Check for updates in the Agent Inbox app.')
  })

  it('in the app without an updates bridge, Updates draws no browser line', async () => {
    Object.defineProperty(window, 'agentInboxSetup', { configurable: true, value: { available: vi.fn(async () => false) } })
    await bootApp(seed())
    await openSettings()
    expect(document.getElementById('settings-group-updates')).not.toBeNull()
    expect(document.getElementById('settings-updates-hint')).toBeNull()
  })
})

describe('opening (O1, O2)', () => {
  it('forgets a stored group and opens at the top', async () => {
    localStorage.setItem('agent-inbox-settings-group', 'agents')
    await bootApp(seed())
    expect(localStorage.getItem('agent-inbox-settings-group')).toBeNull()
    define(window, 'scrollY', 500)
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    await openSettings()
    expect(scrollTo).toHaveBeenCalledWith(0, 0)
    expect(currentGroup()).toBe('general')
  })

  it('closing gives the page under Settings its own scroll back, and another place starts at the top (WC-3)', async () => {
    await bootApp(seed())
    // the window's scroll, as a browser keeps it: scrollTo moves it
    define(window, 'scrollY', 640)
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(((x: number, y: number) => {
      define(window, 'scrollY', y)
    }) as typeof window.scrollTo)
    await openSettings()
    expect(window.scrollY).toBe(0)
    // the person scrolls Settings down to Updates, then closes it with the gear
    click(entry('updates'))
    define(window, 'scrollY', 1800)
    await openSettings()
    expect(document.getElementById('setup')!.hidden).toBe(true)
    expect(window.scrollY).toBe(640)
    // opened again, Settings is left for another place: that place starts at the top, not at Settings' scroll
    await openSettings()
    define(window, 'scrollY', 1800)
    click(document.querySelector('#tabs .tab[data-tab="boards"]'))
    await settle()
    expect([document.getElementById('setup')!.hidden, window.scrollY]).toEqual([true, 0])
    expect(scrollTo).toHaveBeenCalled()
  })

  it('reopens on General with every fold closed after choosing Updates', async () => {
    await bootApp(seed())
    await openSettings()
    click(entry('updates'))
    expect(currentGroup()).toBe('updates')
    fold('agents').open = true
    await openSettings()
    expect(document.getElementById('setup')!.hidden).toBe(true)
    await openSettings()
    expect(document.getElementById('setup')!.hidden).toBe(false)
    expect(currentGroup()).toBe('general')
    expect(document.querySelectorAll('#setup .settings-fold[open]')).toHaveLength(0)
  })
})

describe('the settings index on the page and the folds (F6 to F8)', () => {
  it('the General and Inbox settings resolve on the page', async () => {
    await bootApp(seed())
    await openSettings()
    const setup = document.getElementById('setup')!
    const entries = SETTINGS_INDEX.filter((e) => e.group === 'general' || e.group === 'inbox')
    expect(entries.length).toBeGreaterThan(0)
    for (const e of entries) expect(resolve(setup, e), e.id).not.toBeNull()
  })

  it('paints the folds as Settings opens, before any frame or card change', async () => {
    await bootApp(seed())
    expect(fold('agents').hidden).toBe(true)
    // no settle(): the observer's frame has not run, so only the paint in showPanel can show it
    click(document.getElementById('gear'))
    expect(document.getElementById('setup')!.hidden).toBe(false)
    expect(fold('agents').hidden).toBe(false)
    expect(fold('agents').querySelector('summary')!.textContent).toBe('1 more that shows in other states')
    await settle()
  })

  it('the Agents fold names Old runtimes, and drops it when old runtimes appear', async () => {
    await bootApp(seed())
    await openSettings()
    expect(fold('agents').hidden).toBe(false)
    expect(fold('agents').querySelector('summary')!.textContent).toBe('1 more that shows in other states')
    expect([...fold('agents').querySelectorAll<HTMLElement>('.settings-fold-row')].map((row) => row.dataset.setting)).toEqual(['agents.runtimes'])
    const runtimes = document.createElement('section')
    runtimes.className = 'runtimes-status'
    document.getElementById('settings-group-agents')!.append(runtimes)
    await settle()
    expect(fold('agents').hidden).toBe(true)
  })

  it('in a browser only Projects and Agents fold, and Google Drive is unavailable', async () => {
    await bootApp(seed())
    await openSettings()
    expect(document.getElementById('shared-settings')!.dataset.state).toBe('unavailable')
    const shown = [...document.querySelectorAll('#setup .settings-fold:not([hidden])')]
    expect(shown.map((f) => f.closest('section.settings-group')!.id)).toEqual(['settings-section-projects', 'settings-section-agents'])
    // garden draws letters, so Use letters is the one Projects control in another state
    expect([...fold('projects').querySelectorAll<HTMLElement>('.settings-fold-row')].map((row) => row.dataset.setting)).toEqual(['projects.letters'])
  })

  it("Google Drive's fold names nothing of the state it is in (B-4)", async () => {
    await bootApp(seed())
    await openSettings()
    const drive = document.getElementById('shared-settings')!
    const body = drive.querySelector<HTMLElement>('.shared-body')!
    const rows = () => [...fold('drive').querySelectorAll<HTMLElement>('.settings-fold-row')].map((row) => row.dataset.setting)
    // drawn as shared-settings.js paints a connected Drive while Disconnect waits for its confirm
    drive.dataset.state = 'connected'
    body.innerHTML = '<div class="settings-row shared-account-row"><p class="settings-row-label shared-account">Connected</p></div>' +
      '<p>Disconnect Google Drive?</p><div class="shared-actions"><button data-shared-focus="disconnect-confirm">Disconnect</button></div>' +
      '<div class="shared-projects"></div>'
    await settle()
    expect(fold('drive').hidden).toBe(false)
    expect(rows()).not.toContain('drive.open-folder')
    expect(rows()).not.toContain('drive.disconnect')
    // and as it paints Google asking to sign in again on a build that cannot sign in
    drive.dataset.state = 'needs_reconnect'
    body.innerHTML = '<p>This build can’t connect to Google Drive. The released Mac app can.</p>' +
      '<div class="shared-actions"><button data-shared-focus="disconnect">Disconnect</button></div><div class="shared-projects"></div>'
    await settle()
    expect(rows()).toContain('drive.open-folder')
    expect(rows()).not.toContain('drive.connect-again')
  })

  it('asks for one fold paint per frame however many cards change', async () => {
    await bootApp(seed())
    await openSettings()
    const summary = fold('agents').querySelector('summary')
    expect(summary).not.toBeNull()
    // app.js calls the bare global the fake timers replaced, so the spy goes on globalThis
    const frame = vi.spyOn(globalThis, 'requestAnimationFrame')
    for (const id of ['general', 'inbox', 'agents']) document.getElementById(`settings-group-${id}`)!.append(document.createElement('div'))
    await Promise.resolve()
    expect(frame).toHaveBeenCalledTimes(1)
    await settle()
    expect(fold('agents').querySelector('summary')).toBe(summary)
  })
})

describe('the keys on Settings (P18)', () => {
  it('an index press, then ArrowDown, leaves the page to scroll', async () => {
    await bootApp(seed())
    await openSettings()
    click(entry('inbox'))
    const heading = document.getElementById('settings-heading-inbox')!
    expect(document.activeElement).toBe(heading)
    const down = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
    heading.dispatchEvent(down)
    expect(down.defaultPrevented).toBe(false)
  })
})
