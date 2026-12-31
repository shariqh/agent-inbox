// @vitest-environment jsdom
// Release 4, pull request 2: every setting by its label in the launcher (C12, C13, K1, V1, rulings 17, 18, 29 to
// 31). A Settings group and each setting of the view's groups are rows; Enter opens Settings at the control, its
// fold row or its group's heading, with a flash that leaves after 2 seconds. Booted three ways (This Mac, the
// other Mac's page, a guest's) and in All. Synthetic values: studio, laptop, garden, owner@example.com.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { SETTINGS_INDEX, folded, resolve } from '../../public/settings-index.js'
import type { SettingEntry } from '../../public/settings-index.js'
import { insertItem } from '../../src/store.js'
import { createViewer } from '../../src/viewer.js'
import { freshDb as freshAllDb } from '../all-fixtures.js'
import { readRepo, rule, stripComments, topLevel } from '../look-css.js'
import { scratchDir } from '../scratch.js'
import { bootAll, useAllBridges } from './all-page.js'
import { bootApp, click, freshDb, searchFor, settle, useDomTest } from './harness.js'
import { REMOTE_ON, connectSettingsBridge, deskBridge, remoteBridge, updatesBridge } from './settings-bridges.js'

useDomTest()
useAllBridges()

const dbs: Database.Database[] = []
afterEach(async () => {
  for (const dialog of document.querySelectorAll('dialog')) dialog.remove()
  await vi.advanceTimersByTimeAsync(300)
  for (const d of dbs.splice(0)) d.close()
  for (const name of [
    'agentInboxUpdates', 'agentInboxSetup', 'agentInboxLaunch', 'agentInboxLinks', 'agentInboxLinkSettings',
    'agentInboxRemoteEntry', 'agentInboxConnect', 'agentInboxDesk', 'agentInboxShared',
  ]) Reflect.deleteProperty(window, name)
  document.body.replaceChildren()
})

function seed() {
  const db = freshDb()
  dbs.push(db)
  insertItem(db, { project: 'garden', agent: 'claude', stream: 'main', kind: 'question', title: 'Water it?', detail: 'One ask.' })
  return db
}

/**
 * The other Mac's page: the hub view's bridge, as electron/remote-preload.cjs exposes it. `openSettings`, when
 * given, is main's answer to "bring This Mac's Settings forward" (public/this-mac-settings.js): one that says yes
 * leaves this page's Settings closed, so a row that should open this page's own Settings must never ask it.
 */
function otherMac(openSettings?: () => Promise<unknown>) {
  Object.defineProperty(window, 'agentInboxDesk', {
    configurable: true,
    value: {
      available: vi.fn(async () => ({ open: false })),
      connection: vi.fn(async () => ({ mode: 'hub', label: 'studio', state: 'online', version: '3.3.1' })),
      onConnection: vi.fn(() => () => {}),
      retry: vi.fn(async () => ({ ok: false })),
      ...(openSettings ? { openSettings } : {}),
    },
  })
}

type View = 'this' | 'other' | 'guest'
const GROUPS: Record<View, string[]> = {
  this: ['general', 'inbox', 'projects', 'drive', 'files', 'macs', 'agents', 'updates'],
  other: ['general', 'inbox', 'drive'],
  guest: ['general', 'inbox'],
}
const viewEntries = (view: View) => SETTINGS_INDEX.filter((entry) => GROUPS[view].includes(entry.group))

async function boot(view: View, openSettings?: () => Promise<unknown>): Promise<void> {
  if (view === 'this') {
    updatesBridge('current')
    deskBridge()
    remoteBridge(REMOTE_ON)
    connectSettingsBridge(null)
    await bootApp(seed())
    return
  }
  if (view === 'other') {
    otherMac(openSettings)
    await bootApp(seed())
    return
  }
  const d = seed()
  const viewer = createViewer(d, {
    agentHome: scratchDir('launcher-settings-guest-'),
    scope: ['garden'],
    guestOf: () => ({ login: 'owner@example.com', name: null, projects: ['garden'], agents: [] }),
  })
  otherMac(openSettings)
  await bootApp(d, { interceptFetch: async (input, init) => await viewer.request(String(input), init) })
}

const field = () => document.getElementById('launcherInput') as HTMLInputElement
const launcher = () => document.getElementById('launcher')
const optionIds = (kind: string) =>
  [...document.querySelectorAll<HTMLElement>(`#searchResults [data-launcher-kind="${kind}"] [role="option"]`)].map((o) => o.dataset.entry)
const option = (id: string) => document.querySelector<HTMLElement>(`#searchResults [role="option"][data-entry="${CSS.escape(id)}"]`)
const subOf = (id: string) => option(id)?.querySelector('.search-result-context')?.textContent ?? null
const setup = () => document.getElementById('setup')!
const idOf = (label: string) => SETTINGS_INDEX.find((entry) => entry.label === label)!.id

function key(target: EventTarget | null, init: KeyboardEventInit) {
  ;(target ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
}
/** Points at the option `id` and presses Enter in the field; nothing waits after it. */
function chooseNow(id: string) {
  const node = option(id)
  expect(node, `an option ${id}`).not.toBeNull()
  node!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))
  key(field(), { key: 'Enter' })
}
async function escape() {
  if (launcher()) key(field(), { key: 'Escape' })
  await settle()
}
async function openSettings() {
  click(document.getElementById('gear'))
  await settle()
  await vi.advanceTimersByTimeAsync(100)
}

/** Labels Settings draws from data, which no index can list (ruling 16). */
const DRAWN_FROM_DATA = [
  '.agents-status .settings-row-label', // an agent's name
  '.runtimes-row .settings-row-label', // a runtime's version
  '.updates-state', // the build and its state
  '.connect-hub-who', // the other Mac's name
  '.connect-join-project .settings-row-label', // a project's name
  '.shared-account', // the account's address
  '.shared-projects .settings-row-label', // a project's name
  '.link-rule-added .settings-row-label', // a file type the person added
  '.remote-device-list .settings-row-label', // a paired Mac's name and its projects
  '.project-row .settings-row-label', // a project's name, beside its picture (release 7)
]
// the heading of the added file types; its control is "Add a type"
const DRAWN_FROM_DATA_TEXT = ['Other file types']

/** Blocks whose drawing needs a desktop bridge the This Mac boot lacks, by the `within` SETTINGS_INDEX gives them (ruling 17). */
const NEEDS_A_BRIDGE: Record<string, string> = {
  '#launch-settings': 'agentInboxLaunch: launch-settings.js renderLaunchSettings returns null without it',
  '#relay-settings': 'agentInboxRelay: relay-settings.js renderRelaySettings returns null without it',
  '#settings-group-files': 'agentInboxLinkSettings.getTerminal: link-settings.js renderTerminalSettings returns null without it',
}
/** Always-drawn entries in a block the boot draws, whose one control needs a bridge (ruling 17). */
const NEEDS_A_BRIDGE_ROWS: Record<string, string> = {
  'agents.setup': 'its button is drawn only with agentInboxSetup.install; the boot shows "Set up agents in the Agent Inbox app."',
  'macs.login': 'drawn only when the remote view\'s loginItem.available, which REMOTE_ON sets false',
}

const VIEWS: View[] = ['this', 'other', 'guest']

describe('every setting the launcher knows', () => {
  for (const view of VIEWS) {
    it(`every label Settings draws is a setting the launcher knows (${view})`, async () => {
      await boot(view)
      await openSettings()
      const labels = new Set(viewEntries(view).map((entry) => entry.label))
      const fromData = DRAWN_FROM_DATA.join(', ')
      const drawn = [
        ...[...setup().querySelectorAll('.settings-row-label')].filter((el) => !el.matches(fromData)).map((el) => el.textContent ?? ''),
        ...[...setup().querySelectorAll('[role="radiogroup"][aria-label]')].map((el) => el.getAttribute('aria-label') ?? ''),
      ].filter((text) => !DRAWN_FROM_DATA_TEXT.includes(text))
      expect(drawn.length).toBeGreaterThan(0)
      expect(drawn.filter((text) => !labels.has(text))).toEqual([])
    })

    it(`every entry is drawn, folded or switched off in this state (${view})`, async () => {
      await boot(view)
      await openSettings()
      const root = setup()
      const isOff = (entry: SettingEntry) => {
        if (entry.off === undefined) return false
        const within = root.querySelector(entry.within)
        return Boolean(within && (within.matches(entry.off) || within.querySelector(entry.off)))
      }
      const excused = (entry: SettingEntry) => view === 'this' && (entry.within in NEEDS_A_BRIDGE || entry.id in NEEDS_A_BRIDGE_ROWS)
      const missing = viewEntries(view).filter((entry) => {
        if (excused(entry)) return false
        if (resolve(root, entry) || isOff(entry)) return false
        return entry.when === null || !folded(root, entry.group).some((e) => e.id === entry.id)
      }).map((entry) => entry.id)
      expect(missing).toEqual([])
      if (view === 'this') {
        // stale lines fail: an excused block or row that the boot draws after all
        const blocks = viewEntries(view).filter((entry) => entry.within in NEEDS_A_BRIDGE)
        expect(blocks.filter((entry) => resolve(root, entry) || folded(root, entry.group).some((e) => e.id === entry.id)).map((e) => e.id)).toEqual([])
        expect(blocks.map((entry) => entry.id).sort()).toEqual([
          'agents.max-sessions', 'agents.start-sessions', 'agents.worktree', 'files.terminal',
          'macs.relay-address', 'macs.relay-connections', 'macs.relay-key', 'macs.relay-turn-off', 'macs.relay-turn-on',
        ])
        expect(Object.keys(NEEDS_A_BRIDGE_ROWS).filter((id) => resolve(root, SETTINGS_INDEX.find((e) => e.id === id)!))).toEqual([])
      }
    })

    it(`each full label is in its group's first 6 (${view})`, async () => {
      await boot(view)
      for (const entry of viewEntries(view)) {
        await searchFor(entry.label)
        expect(optionIds('Setting').slice(0, 6), entry.label).toContain(`setting:${entry.id}`)
        await escape()
      }
      // one search and Escape per setting, up to 55 of them: about 5 seconds alone, more under a full run's load
    }, 60_000)
  }
})

describe('Enter opens Settings where the setting is', () => {
  it('Settings groups are rows', async () => {
    await boot('this')
    await searchFor('Updates')
    expect(optionIds('Settings group')[0]).toBe('group:updates')
    chooseNow('group:updates')
    await settle()
    expect(setup().hidden).toBe(false)
    expect(document.activeElement?.id).toBe('settings-heading-updates')
  })

  it('Enter opens Settings at the control, with a flash that leaves after 2 seconds', async () => {
    await boot('this')
    expect(setup().hidden).toBe(true)
    await searchFor('Later section for pinned and snoozed asks')
    chooseNow(`setting:${idOf('Later section for pinned and snoozed asks')}`)
    expect(setup().hidden).toBe(false)
    const box = document.querySelector('#settings-group-inbox .later-settings input[type="checkbox"]')
    expect(box).not.toBeNull()
    expect(document.activeElement).toBe(box)
    const row = box!.closest('.settings-row')!
    expect(row.classList.contains('settings-flash')).toBe(true)
    vi.advanceTimersByTime(1999)
    expect(row.classList.contains('settings-flash')).toBe(true)
    vi.advanceTimersByTime(1)
    expect(row.classList.contains('settings-flash')).toBe(false)
    // the stylesheet draws it: grey, the small radius, no motion, and a band past the row's edges on every side (a
    // shadow, so nothing moves) so its words and its switch's focus ring sit inside the grey
    expect(rule(topLevel(stripComments(readRepo('public/style.css'))), '#setup .settings-flash'))
      .toBe('background: var(--app-raise); border-radius: var(--radius-small); box-shadow: 0 0 0 var(--sp-2) var(--app-raise);')
  })

  it('a setting whose block a bridge draws a frame late lands on its control, not the heading (ruling 18)', async () => {
    await boot('this')
    const block = document.querySelector<HTMLElement>('#settings-group-inbox .later-settings')!
    const parent = block.parentElement!
    const next = block.nextSibling
    await searchFor('Later section for pinned and snoozed asks')
    block.remove()
    // drawn on the frame after Settings opens, as a card a bridge answers late
    requestAnimationFrame(() => parent.insertBefore(block, next))
    chooseNow(`setting:${idOf('Later section for pinned and snoozed asks')}`)
    await vi.advanceTimersByTimeAsync(200)
    const box = block.querySelector('input[type="checkbox"]')
    expect(document.activeElement).toBe(box)
    expect(box!.closest('.settings-row')!.classList.contains('settings-flash')).toBe(true)
  })

  it('Settings closed while a setting waits for its block lands nowhere in the closed Settings', async () => {
    await boot('this')
    document.querySelector('#settings-group-inbox .later-settings')!.remove()
    await searchFor('Later section for pinned and snoozed asks')
    chooseNow(`setting:${idOf('Later section for pinned and snoozed asks')}`)
    expect(setup().hidden).toBe(false)
    key(document.activeElement, { key: 'Escape' })
    expect(setup().hidden).toBe(true)
    const before = document.activeElement
    await vi.advanceTimersByTimeAsync(200)
    expect(setup().contains(document.activeElement)).toBe(false)
    expect(document.activeElement).toBe(before)
  })

  it('a landing scrolls its row no further than into view, so the index keeps the setting\'s group chosen', async () => {
    await boot('this')
    await searchFor('Later section for pinned and snoozed asks')
    const calls: Array<[Element, unknown]> = []
    const spy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element, arg?: unknown) {
      calls.push([this, arg])
    })
    try {
      chooseNow(`setting:${idOf('Later section for pinned and snoozed asks')}`)
      await settle()
    } finally {
      spy.mockRestore()
    }
    const row = document.querySelector('#settings-group-inbox .later-settings')!.closest('.settings-row')!
    // the group's start first (the index's own select), then the row only as far as it must: a centred row pulls
    // the group above into the band the index follows, which then names that group (a browser shows it)
    expect(calls.map(([el, arg]) => [el === row ? 'row' : el.id, arg])).toEqual([
      ['settings-section-inbox', { block: 'start' }], ['row', { block: 'nearest' }],
    ])
    expect(document.querySelector('#setup .settings-tab[aria-current="true"]')?.textContent).toBe('Inbox')
  })

  it('a radio setting focuses its chosen radio', async () => {
    await boot('this')
    await searchFor('Appearance')
    chooseNow(`setting:${idOf('Appearance')}`)
    await settle()
    const radios = [...document.querySelectorAll<HTMLInputElement>('#setup .theme-picker input[type="radio"]')]
    const checked = radios.find((radio) => radio.checked)!
    expect(checked.value).toBe('system')
    expect(radios.indexOf(checked)).toBe(2)
    expect(document.activeElement).toBe(checked)
  })

  it('a setting whose card is switched off opens at its group\'s heading', async () => {
    await boot('this')
    expect(document.getElementById('link-settings-hint')?.hidden).toBe(false)
    await searchFor('Web links')
    expect(optionIds('Setting')).toContain('setting:files.web')
    chooseNow('setting:files.web')
    await vi.advanceTimersByTimeAsync(200)
    expect(document.activeElement?.id).toBe('settings-heading-files')
    expect(document.querySelector('.settings-flash')).toBeNull()
  })

  it('a second setting inside the flash moves it', async () => {
    await boot('this')
    await searchFor('Order')
    chooseNow(`setting:${idOf('Order')}`)
    await settle()
    const rowOf = (selector: string) => {
      const control = document.querySelector(`#setup ${selector}`)!
      return control.closest('.settings-row') ?? control
    }
    const order = rowOf('.sort-settings')
    expect(order.classList.contains('settings-flash')).toBe(true)
    await vi.advanceTimersByTimeAsync(900)
    await searchFor('Motion')
    chooseNow(`setting:${idOf('Motion')}`)
    await settle()
    expect([...document.querySelectorAll('.settings-flash')]).toEqual([rowOf('.motion-settings')])
    await vi.advanceTimersByTimeAsync(2000)
    expect(document.querySelectorAll('.settings-flash')).toHaveLength(0)
  })

  it('a setting shown only in another state opens its fold row', async () => {
    await boot('this')
    await searchFor('Install and restart')
    expect(optionIds('Setting')).toContain('setting:updates.install')
    chooseNow('setting:updates.install')
    await settle()
    const fold = document.querySelector<HTMLDetailsElement>('#settings-section-updates details.settings-fold')!
    expect(fold.open).toBe(true)
    const row = fold.querySelector('.settings-fold-row[data-setting="updates.install"]')
    expect(document.activeElement).toBe(row)
    expect(row!.classList.contains('settings-flash')).toBe(true)
  })

  it('a state-only setting ranks below an always-drawn one', async () => {
    await boot('this')
    await searchFor('open')
    const ids = optionIds('Setting')
    expect(ids[0]).toBe('setting:macs.login')
    expect(ids[1]).toBe('setting:drive.open-folder')
  })
})

describe('Guide rows found through a section', () => {
  it('a Guide row found through a section past its first three lists that section first', async () => {
    await boot('this')
    await searchFor('Macs')
    expect(subOf('guide:macs')).toBe('Guide · Let your other Macs use this Inbox, Use another Mac’s Inbox, Remove or test a paired Mac')
    await escape()
    // the row's sub-line cuts at its end: the section that matched comes first, where it is never cut
    await searchFor('Update')
    expect(subOf('guide:macs')).toBe('Guide · Update the other Mac, Let your other Macs use this Inbox, Use another Mac’s Inbox')
  })
})

describe('the other views', () => {
  it('the other Mac\'s view: three groups, opened here, and the Settings row says This Mac’s Settings', async () => {
    const askMain = vi.fn(async () => ({ ok: true }))
    await boot('other', askMain)
    for (const label of ['Check now', 'Terminal for sessions']) {
      await searchFor(label)
      expect(optionIds('Setting'), label).toEqual([])
    }
    await searchFor('Order')
    chooseNow(`setting:${idOf('Order')}`)
    await settle()
    expect(setup().hidden).toBe(false)
    const radios = [...document.querySelectorAll<HTMLInputElement>('#setup .sort-settings input[type="radio"]')]
    expect(document.activeElement).toBe(radios.find((radio) => radio.checked))
    // this page's own Settings: This Mac's main was never asked for its own
    expect(askMain).not.toHaveBeenCalled()
    await searchFor('Settings')
    expect(subOf('go:setup')).toBe('This Mac’s Settings')
  })

  it('the other Mac\'s view: a Settings group row opens this page\'s Settings at its heading', async () => {
    const askMain = vi.fn(async () => ({ ok: true }))
    await boot('other', askMain)
    expect(setup().hidden).toBe(true)
    await searchFor('Inbox')
    chooseNow('group:inbox')
    await settle()
    expect(setup().hidden).toBe(false)
    expect(document.activeElement?.id).toBe('settings-heading-inbox')
    expect(askMain).not.toHaveBeenCalled()
  })

  it('a guest: General and Inbox, no Google Drive', async () => {
    const askMain = vi.fn(async () => ({ ok: true }))
    await boot('guest', askMain)
    expect(document.documentElement.hasAttribute('data-guest')).toBe(true)
    await searchFor('Google Drive')
    expect(optionIds('Settings group')).not.toContain('group:drive')
    expect(optionIds('Setting').filter((id) => id?.startsWith('setting:drive.'))).toEqual([])
    await searchFor('Later section')
    expect(optionIds('Setting')).toContain('setting:inbox.later')
    chooseNow('setting:inbox.later')
    await settle()
    expect(setup().hidden).toBe(false)
    expect(askMain).not.toHaveBeenCalled()
    await searchFor('Settings')
    expect(subOf('go:setup')).toBe('This Mac’s Settings')
  })

  it('All: This Mac\'s Settings', async () => {
    const laptop = freshAllDb()
    const studio = freshAllDb()
    dbs.push(laptop, studio)
    await bootAll(laptop, studio, { mode: 'all' })
    await searchFor('Check now')
    expect(optionIds('Setting')).toContain('setting:updates.check')
  })
})
