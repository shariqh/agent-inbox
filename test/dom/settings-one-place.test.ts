// @vitest-environment jsdom
// test/dom/settings-one-place.test.ts — Settings slice 2 (decisions 1 and 3): a Mac that shows another Mac's
// Inbox (the hub) has one Settings, its own, and one set of view preferences.
//
// Decision 1: on the hub's page the Settings button asks This Mac's main to bring This Mac's Settings forward
// (agentInboxDesk.openSettings, electron/remote-preload.cjs). Any refusal, and any app without the member, opens
// the hub page's own Settings, so a press never does nothing. The guard sits in showPanel('setup'), so every way in
// takes it (G S is in settings-one-place-keys.test.ts: the harness keeps a boot's document listeners for the file).
//
// Decision 3: the local page reports its six view preferences to main (agentInboxConnect.setViewPreferences) at
// start and after each Settings change; the hub's page reads them (agentInboxDesk.preferences / onPreferences)
// and applies them as the Settings handlers do. Nothing on the hub's page writes them back.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { insertItem } from '../../src/store.js'
import { bootApp, click, freshDb, settle, useDomTest } from './harness.js'

useDomTest()

let db: Database.Database | null = null
afterEach(() => {
  db?.close()
  db = null
  Reflect.deleteProperty(window, 'agentInboxDesk')
  Reflect.deleteProperty(window, 'agentInboxConnect')
})

function seed() {
  db = freshDb()
  insertItem(db, { project: 'alpha', agent: 'claude', stream: 'main', kind: 'question', title: 'Ship it?', detail: 'One ask.' })
  return db
}

type Prefs = { theme: string; motion: string; sort: string; later: boolean; groupPlans: boolean; copy: boolean }
const PREFS: Prefs = { theme: 'light', motion: 'calm', sort: 'newest', later: false, groupPlans: true, copy: true }

/** The hub view's bridge, as electron/remote-preload.cjs exposes it, with the members a test gives it. */
function hubDesk<T extends Record<string, unknown>>(extra: T = {} as T) {
  const desk = {
    available: vi.fn(async () => ({ open: false })),
    connection: vi.fn(async () => ({ mode: 'hub', label: 'studio', state: 'online', version: '3.4.0' })),
    onConnection: vi.fn(() => () => {}),
    retry: vi.fn(async () => ({ ok: false })),
    ...extra,
  }
  Object.defineProperty(window, 'agentInboxDesk', { configurable: true, value: desk })
  return desk
}

const settingsOpen = () => !(document.getElementById('setup')?.hidden ?? true)
const gear = () => document.getElementById('gear')

describe('decision 1: the hub page’s Settings button opens This Mac’s Settings', () => {
  it('asks main once and leaves the hub page’s own Settings closed when main says yes', async () => {
    const openSettings = vi.fn(async () => ({ ok: true }))
    hubDesk({ openSettings })
    await bootApp(seed())
    click(gear())
    await settle()
    expect(openSettings).toHaveBeenCalledTimes(1)
    expect(openSettings.mock.calls[0]).toEqual([])
    expect(settingsOpen()).toBe(false)
  })

  it.each([
    ['no press (no_gesture)', async () => ({ ok: false, reason: 'no_gesture' })],
    ['unavailable', async () => ({ ok: false, reason: 'unavailable' })],
    ['failed', async () => ({ ok: false, reason: 'failed' })],
    ['an odd answer', async () => 'ok'],
    ['a rejection', async () => { throw new Error('gone') }],
    ['a throw', () => { throw new Error('gone') }],
  ])('falls back to the hub page’s own Settings on %s', async (_label, answer) => {
    const openSettings = vi.fn(answer)
    hubDesk({ openSettings })
    await bootApp(seed())
    click(gear())
    await settle()
    expect(openSettings).toHaveBeenCalledTimes(1)
    expect(settingsOpen()).toBe(true)
    // the hub page's own Settings, as slice 1 left them
    expect(document.getElementById('hub-settings-note')?.textContent).toBe('Other settings for this Inbox are changed on studio itself.')
  })

  it('a second press while main is answering asks nothing more', async () => {
    let answer: (value: unknown) => void = () => {}
    const openSettings = vi.fn(() => new Promise((resolve) => { answer = resolve }))
    hubDesk({ openSettings })
    await bootApp(seed())
    click(gear())
    click(gear())
    await settle()
    expect(openSettings).toHaveBeenCalledTimes(1)
    answer({ ok: true })
    await settle()
    expect(settingsOpen()).toBe(false)
    click(gear())
    await settle()
    expect(openSettings).toHaveBeenCalledTimes(2)
  })

  it('an older paired app (no openSettings) opens the hub page’s own Settings, as before', async () => {
    hubDesk()
    await bootApp(seed())
    click(gear())
    await settle()
    expect(settingsOpen()).toBe(true)
  })

  it('This Mac’s own page never asks: its Settings open in place, even if the member were there', async () => {
    const openSettings = vi.fn(async () => ({ ok: true }))
    Object.defineProperty(window, 'agentInboxDesk', {
      configurable: true,
      value: { available: async () => ({ open: false }), connection: async () => ({ mode: 'local' }), onConnection: () => () => {}, openSettings },
    })
    await bootApp(seed())
    click(gear())
    await settle()
    expect(settingsOpen()).toBe(true)
    expect(openSettings).not.toHaveBeenCalled()
  })

  it('a plain browser (no bridge) opens its own Settings', async () => {
    await bootApp(seed())
    click(gear())
    await settle()
    expect(settingsOpen()).toBe(true)
  })

  it('closing the fallback Settings and pressing again asks main again', async () => {
    const answers = [{ ok: false, reason: 'no_gesture' }, { ok: true }]
    const openSettings = vi.fn(async () => answers.shift())
    hubDesk({ openSettings })
    await bootApp(seed())
    click(gear())
    await settle()
    expect(settingsOpen()).toBe(true)
    // the gear closes what is open
    click(gear())
    await settle()
    expect(settingsOpen()).toBe(false)
    expect(openSettings).toHaveBeenCalledTimes(1)
    click(gear())
    await settle()
    expect(openSettings).toHaveBeenCalledTimes(2)
    expect(settingsOpen()).toBe(false)
  })
})

describe('decision 3: the local page reports this Mac’s six view preferences', () => {
  function localBridges() {
    const setViewPreferences = vi.fn(async () => ({ ok: true }))
    Object.defineProperty(window, 'agentInboxDesk', {
      configurable: true,
      value: { available: async () => ({ open: false }), connection: async () => ({ mode: 'local' }), onConnection: () => () => {} },
    })
    Object.defineProperty(window, 'agentInboxConnect', {
      configurable: true,
      value: { view: async () => ({ available: false }), onChange: () => () => {}, setViewPreferences },
    })
    return setViewPreferences
  }
  const last = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls.at(-1)?.[0] as Prefs | undefined

  it('at start: the stored values, or the page’s defaults', async () => {
    const set = localBridges()
    await bootApp(seed())
    expect(set).toHaveBeenCalledTimes(1)
    expect(last(set)).toEqual({ theme: 'system', motion: 'full', sort: 'priority', later: true, groupPlans: false, copy: false })
  })

  it('at start, from storage', async () => {
    localStorage.setItem('agent-inbox-theme', 'system')
    localStorage.setItem('agent-inbox-motion', 'calm')
    localStorage.setItem('agent-inbox-default-sort', 'oldest')
    localStorage.setItem('agent-inbox-later-section', 'false')
    localStorage.setItem('agent-inbox-group-plans', 'true')
    localStorage.setItem('agent-inbox-copy-on-select', 'true')
    const set = localBridges()
    await bootApp(seed())
    expect(last(set)).toEqual({ theme: 'system', motion: 'calm', sort: 'oldest', later: false, groupPlans: true, copy: true })
  })

  it('after each of the six Settings changes, with every value', async () => {
    const set = localBridges()
    await bootApp(seed())
    click(gear())
    await settle()
    click(document.querySelector('input[name="theme-preference"][value="light"]'))
    expect(last(set)?.theme).toBe('light')
    click(document.querySelector('#setup [role="radiogroup"][aria-label="Motion"] input[value="calm"]'))
    expect(last(set)?.motion).toBe('calm')
    const sort = document.querySelector<HTMLSelectElement>('#setup .sort-settings select')!
    sort.value = 'newest'
    sort.dispatchEvent(new Event('change', { bubbles: true }))
    expect(last(set)?.sort).toBe('newest')
    click(document.querySelector('#setup .later-section-toggle'))
    expect(last(set)?.later).toBe(false)
    click(document.querySelector('#setup .plan-settings input[type="checkbox"]'))
    expect(last(set)?.groupPlans).toBe(true)
    click(document.querySelector('#setup input.copy-on-select-toggle'))
    expect(last(set)).toEqual({ theme: 'light', motion: 'calm', sort: 'newest', later: false, groupPlans: true, copy: true })
    expect(set).toHaveBeenCalledTimes(7)
  })

  it('a bridge that refuses or throws stops nothing on the page', async () => {
    const set = localBridges()
    set.mockImplementation(async () => { throw new Error('gone') })
    await bootApp(seed())
    click(gear())
    await settle()
    click(document.querySelector('input[name="theme-preference"][value="light"]'))
    await settle()
    expect(document.documentElement.dataset.theme).toBe('light')
  })
})

describe('decision 3: the hub’s page follows them, and never writes them back', () => {
  function followingDesk(first: unknown) {
    const listeners = new Set<(value: unknown) => void>()
    const desk = hubDesk({
      openSettings: vi.fn(async () => ({ ok: false, reason: 'no_gesture' })),
      preferences: vi.fn(async () => first),
      onPreferences: vi.fn((callback: (value: unknown) => void) => { listeners.add(callback); return () => listeners.delete(callback) }),
    })
    return Object.assign(desk, { change(value: unknown) { for (const listener of [...listeners]) listener(value) } })
  }
  const root = () => document.documentElement.dataset

  it('applies this Mac’s six at start, through what the Settings handlers do', async () => {
    const desk = followingDesk(PREFS)
    await bootApp(seed())
    await settle()
    expect(desk.preferences).toHaveBeenCalledTimes(1)
    expect(root().theme).toBe('light')
    expect(root().themePreference).toBe('light')
    expect(root().motion).toBe('calm')
    expect(localStorage.getItem('agent-inbox-default-sort')).toBe('newest')
    expect(localStorage.getItem('agent-inbox-later-section')).toBe('false')
    expect(localStorage.getItem('agent-inbox-group-plans')).toBe('true')
    expect(localStorage.getItem('agent-inbox-copy-on-select')).toBe('true')
    // the fallback Settings (no_gesture here) show what was applied
    click(gear())
    await settle()
    expect(document.querySelector<HTMLInputElement>('input[name="theme-preference"][value="light"]')?.checked).toBe(true)
  })

  it('follows a change notice, and ignores an answer with a value off its list', async () => {
    const desk = followingDesk(PREFS)
    await bootApp(seed())
    await settle()
    desk.change({ ...PREFS, theme: 'dark', motion: 'full' })
    await settle()
    expect(root().theme).toBe('dark')
    expect(root().motion).toBe('full')
    desk.change({ ...PREFS, theme: 'sepia' })
    desk.change(null)
    desk.change('light')
    await settle()
    expect(root().theme).toBe('dark')
    expect(localStorage.getItem('agent-inbox-theme')).toBe('dark')
  })

  it('one way: it asks only the two read members, and has no bridge to set them', async () => {
    const desk = followingDesk(PREFS)
    await bootApp(seed())
    await settle()
    expect((window as unknown as Record<string, unknown>).agentInboxConnect).toBeUndefined()
    // a change made in the hub page's own (fallback) Settings stays on that page: nothing is sent anywhere
    click(gear())
    await settle()
    click(document.querySelector('input[name="theme-preference"][value="system"]'))
    await settle()
    expect(root().themePreference).toBe('system')
    const asked = Object.entries(desk).filter(([, fn]) => typeof fn === 'function' && 'mock' in fn && (fn as ReturnType<typeof vi.fn>).mock.calls.length > 0).map(([name]) => name).sort()
    expect(asked).toEqual(['connection', 'onConnection', 'onPreferences', 'openSettings', 'preferences'])
  })

  it('keeps its own values when the bridge has nothing yet, has no preferences member, or refuses', async () => {
    localStorage.setItem('agent-inbox-theme', 'system')
    followingDesk(null)
    await bootApp(seed())
    await settle()
    expect(root().themePreference).toBe('system')
  })

  it('an older paired app (no preferences member) keeps the page’s own values', async () => {
    localStorage.setItem('agent-inbox-motion', 'calm')
    hubDesk()
    await bootApp(seed())
    await settle()
    expect(root().motion).toBe('calm')
    expect(root().themePreference).toBe('system')
  })
})
