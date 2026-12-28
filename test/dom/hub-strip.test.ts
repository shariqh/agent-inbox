// @vitest-environment jsdom
// test/dom/hub-strip.test.ts — #617 PR 3c: the strip this Mac's own page draws while another Mac's
// Inbox is on screen. The hub's page controls every pixel of its view and chooses its own label, so
// what says whose Inbox is on screen is drawn here, in the top inset electron/hub-view.cjs leaves
// free, never by the hub's page. Values are synthetic: `mbp.example.ts.net`, `MBP`.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import hubViewModule from '../../electron/hub-view.cjs'
import { HUB_STRIP_HEIGHT, installHubStrip } from '../../public/hub-strip.js'
import { bootApp, freshDb, settle, useDomTest } from './harness.js'

const ID = '0123abcd'
const ORIGIN = 'https://mbp.example.ts.net'

type State = 'online' | 'retrying' | 'refused' | null
interface Hub { id: string; label: string; origin: string; machine: string | null; state: State; reason: string | null; scope?: string[] | null }
interface View { available: boolean; keychain?: boolean; hub?: Hub | null; problem?: string | null; showing?: string | null }

const hub = (state: State = 'online', reason: string | null = null, extra: Partial<Hub> = {}): Hub =>
  ({ id: ID, label: 'MBP', origin: ORIGIN, machine: 'MBP', state, reason, ...extra })
const view = (showing: string | null, h: Hub | null = hub()): View => ({ available: true, keychain: true, hub: h, problem: null, showing })

function connectBridge(start: View) {
  let current: View = structuredClone(start)
  const listeners = new Set<() => void>()
  const api = {
    view: vi.fn(async (): Promise<View> => structuredClone(current)),
    connect: vi.fn(async () => ({ ok: false, reason: 'failed' })),
    forget: vi.fn(async () => ({ ok: true })),
    show: vi.fn(async (id: string | null): Promise<Record<string, unknown>> => ({ ok: true, showing: id })),
    onChange: vi.fn((callback: () => void) => {
      listeners.add(callback)
      return () => listeners.delete(callback)
    }),
  }
  return Object.assign(api, {
    set(next: View) {
      current = structuredClone(next)
      for (const listener of [...listeners]) listener()
    },
  })
}
const localDesk = () => ({ connection: async () => ({ mode: 'local' }), onConnection: () => () => {}, available: async () => ({ open: false }) })

const flush = async () => {
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}
const strip = () => document.getElementById('hubStrip')
const back = () => strip()?.querySelector<HTMLButtonElement>('button') ?? null

let uninstall: (() => void) | null = null
// the strip's own timers, run by hand: the back-off after a read that did not answer
let timers: Array<{ fn: () => void; ms: number; cleared: boolean }> = []
const runTimers = async () => {
  const due = timers.filter((t) => !t.cleared)
  timers = []
  for (const t of due) t.fn()
  await flush()
}
function install(api: ReturnType<typeof connectBridge> | null, desk: unknown = localDesk(), onShowing?: (id: string | null) => void) {
  const handle = installHubStrip({
    connect: () => api as never,
    desk: () => desk as never,
    documentRef: document,
    ...(onShowing === undefined ? {} : { onShowing }),
    setTimeout: (fn: () => void, ms: number) => { const t = { fn, ms, cleared: false }; timers.push(t); return t },
    clearTimeout: (t: unknown) => { if (t) (t as { cleared: boolean }).cleared = true },
  })
  uninstall = handle ? handle.stop : null
  return handle
}
// what the preload answers for any failed call (electron/setup-preload.cjs, connectCall)
const OFF = { available: false }

describe('the strip that says whose Inbox is on screen', () => {
  beforeEach(() => {
    document.body.innerHTML = '<main><p>This Mac’s page</p><button id="hidden-control">Resolve</button></main><aside id="already-inert" inert></aside>'
    timers = []
  })
  afterEach(() => {
    uninstall?.()
    uninstall = null
    document.body.replaceChildren()
  })

  it('is exactly as tall as the inset electron/hub-view.cjs leaves above the hub’s view', () => {
    expect(HUB_STRIP_HEIGHT).toBe(hubViewModule.HUB_STRIP_HEIGHT)
  })

  it('is fixed to the top of the window, above the page underneath (style.css, which jsdom does not lay out)', () => {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'public', 'style.css'), 'utf8')
    const at = css.indexOf('\n.hub-strip {')
    expect(at).toBeGreaterThan(0)
    const body = css.slice(at, css.indexOf('}', at))
    expect(body).toMatch(/position: fixed;/)
    expect(body).toMatch(/top: 0;/)
    expect(body).toMatch(/left: 0;/)
    expect(body).toMatch(/right: 0;/)
    expect(body).toMatch(/box-sizing: border-box;/)
    expect(body).not.toMatch(/height:/)
  })

  it('is not drawn with no stored Mac, and the page is left exactly as it was', async () => {
    const before = document.body.innerHTML
    install(connectBridge(view(null, null)))
    await flush()
    expect(strip()).toBeNull()
    expect(document.body.innerHTML).toBe(before)
    expect(document.body.className).toBe('')
  })

  // #787, after the owner tried 3.13.0: with another Mac connected the switch stays at the top on This Mac too
  it('is drawn as a bar while This Mac is on screen with a stored Mac: This Mac pressed, nothing inert, no key stopped', async () => {
    const api = connectBridge(view(null))
    install(api)
    await flush()
    expect(strip()).not.toBeNull()
    expect(document.body.firstElementChild).toBe(strip())
    expect(document.body.classList.contains('hub-strip-bar')).toBe(true)
    expect(back()?.textContent).toBe('This Mac')
    expect(back()?.getAttribute('aria-pressed')).toBe('true')
    expect(strip()?.querySelector('.hub-strip-hub')?.getAttribute('aria-pressed')).toBe('false')
    expect(strip()?.querySelector('.hub-strip-hub')?.textContent).toBe('MBP')
    expect(strip()?.querySelector('.hub-strip-all')?.getAttribute('aria-pressed')).toBe('false')
    expect(strip()?.querySelector('.hub-strip-state')?.textContent).toBe('')
    expect(strip()?.style.height).toBe(`${HUB_STRIP_HEIGHT}px`)
    // the page is live: only what was inert before still is, and a key aimed at the page is not stopped
    expect([...document.querySelectorAll('[inert]')].map((el) => el.id)).toEqual(['already-inert'])
    const event = new KeyboardEvent('keydown', { key: 'j', bubbles: true, cancelable: true })
    let reached = false
    document.getElementById('hidden-control')!.addEventListener('keydown', () => { reached = true })
    document.getElementById('hidden-control')!.dispatchEvent(event)
    expect(reached).toBe(true)
    expect(event.defaultPrevented).toBe(false)
  })

  it('is not drawn while This Mac is on screen and the stored Mac has refused this Mac', async () => {
    const before = document.body.innerHTML
    install(connectBridge(view(null, hub('refused', 'refused'))))
    await flush()
    expect(strip()).toBeNull()
    expect(document.body.innerHTML).toBe(before)
    expect(document.body.className).toBe('')
  })

  it('goes when the stored Mac refuses this Mac while This Mac is on screen, and comes back when it connects', async () => {
    const api = connectBridge(view(null))
    install(api)
    await flush()
    expect(strip()).not.toBeNull()
    api.set(view(null, hub('refused', 'refused')))
    await flush()
    expect(strip()).toBeNull()
    expect(document.body.classList.contains('hub-strip-bar')).toBe(false)
    api.set(view(null, hub('online')))
    await flush()
    expect(strip()).not.toBeNull()
  })

  it('keeps exactly one strip from This Mac to All to This Mac, and the page live throughout', async () => {
    const api = connectBridge({ ...view(null), mode: 'this' } as View)
    api.show.mockImplementation(async (to: string | null) => {
      api.set({ ...view(to === 'all' ? null : to), mode: to === 'all' ? 'all' : to === null ? 'this' : 'hub' } as View)
      return { ok: true }
    })
    install(api)
    await flush()
    const first = strip()
    expect(document.querySelectorAll('#hubStrip').length).toBe(1)
    const pressedNow = () => [...strip()!.querySelectorAll('button')].filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.className)
    expect(pressedNow()).toEqual(['hub-strip-back'])
    api.set({ ...view(null), mode: 'all' } as View)
    await flush()
    expect(document.querySelectorAll('#hubStrip').length).toBe(1)
    expect(strip()).toBe(first)
    expect(pressedNow()).toEqual(['hub-strip-all'])
    expect(document.body.classList.contains('hub-strip-bar')).toBe(true)
    api.set({ ...view(null), mode: 'this' } as View)
    await flush()
    expect(document.querySelectorAll('#hubStrip').length).toBe(1)
    expect(strip()).toBe(first)
    expect(pressedNow()).toEqual(['hub-strip-back'])
    expect(document.body.classList.contains('hub-strip-bar')).toBe(true)
    expect([...document.querySelectorAll('[inert]')].map((el) => el.id)).toEqual(['already-inert'])
  })

  it('goes from This Mac to the hub and back: the page is covered, then uncovered, and the bar stays', async () => {
    const api = connectBridge(view(null))
    api.show.mockImplementation(async (id) => {
      api.set(view(id))
      return { ok: true, showing: id }
    })
    install(api)
    await flush()
    expect(document.body.classList.contains('hub-strip-bar')).toBe(true)
    api.set(view(ID))
    await flush()
    expect(strip()?.querySelector('.hub-strip-hub')?.getAttribute('aria-pressed')).toBe('true')
    // the page keeps its 36 px under the hub's view, so coming back moves nothing
    expect(document.body.classList.contains('hub-strip-bar')).toBe(true)
    expect(document.getElementById('hidden-control')?.closest('main')?.hasAttribute('inert')).toBe(true)
    back()!.click()
    await flush()
    expect(api.show).toHaveBeenCalledWith(null)
    expect(document.querySelectorAll('#hubStrip').length).toBe(1)
    expect(back()?.getAttribute('aria-pressed')).toBe('true')
    expect(document.body.classList.contains('hub-strip-bar')).toBe(true)
    expect([...document.querySelectorAll('[inert]')].map((el) => el.id)).toEqual(['already-inert'])
  })

  it('reads All’s status again every few seconds while This Mac is on screen, and stops when it is not', async () => {
    const api = connectBridge(view(null))
    const allStatus = vi.fn(async () => null)
    const handle = installHubStrip({
      connect: () => api as never,
      desk: () => localDesk() as never,
      documentRef: document,
      allStatus,
      setTimeout: (fn: () => void, ms: number) => { const t = { fn, ms, cleared: false }; timers.push(t); return t },
      clearTimeout: (t: unknown) => { if (t) (t as { cleared: boolean }).cleared = true },
    })
    uninstall = handle ? handle.stop : null
    await flush()
    expect(allStatus).toHaveBeenCalledTimes(1)
    expect(timers.filter((t) => !t.cleared).map((t) => t.ms)).toEqual([3000])
    await runTimers()
    expect(allStatus).toHaveBeenCalledTimes(2)
    expect(timers.filter((t) => !t.cleared)).toHaveLength(1)
    // the hub's view on top: no more reads of its own
    api.set(view(ID))
    await flush()
    expect(timers.filter((t) => !t.cleared)).toHaveLength(0)
    api.set(view(null))
    await flush()
    expect(timers.filter((t) => !t.cleared)).toHaveLength(1)
    uninstall?.()
    uninstall = null
    expect(timers.filter((t) => !t.cleared)).toHaveLength(0)
  })

  it('pressing This Mac while it is on screen asks main for This Mac and changes nothing visible', async () => {
    const api = connectBridge(view(null))
    install(api)
    await flush()
    const first = strip()
    const html = document.body.innerHTML
    back()!.click()
    await flush()
    expect(api.show).toHaveBeenCalledWith(null)
    expect(strip()).toBe(first)
    expect(document.body.innerHTML).toBe(html)
    expect(back()?.getAttribute('aria-pressed')).toBe('true')
  })

  // #617: the page forgets "go back to the other Mac's Inbox when Settings close" once that Inbox is on top again
  it('says which Inbox is on top at each answer from main, and nothing for an answer that is not one', async () => {
    const seen: Array<string | null> = []
    // whether the page was still covered when the listener heard: This Mac is told only once it is not
    const covered: boolean[] = []
    const api = connectBridge(view(null))
    install(api, localDesk(), (id) => { seen.push(id); covered.push(document.querySelector('main')!.hasAttribute('inert')) })
    await flush()
    expect(seen).toEqual([null])
    api.set(view(ID))
    await flush()
    api.set(view(null))
    await flush()
    expect(seen).toEqual([null, ID, null])
    expect(covered).toEqual([false, true, false])
    // a stored Mac that is not the one named as showing is This Mac on top
    api.set(view('ffffffff'))
    await flush()
    expect(seen).toEqual([null, ID, null, null])
    api.set(OFF as never)
    await flush()
    expect(seen).toEqual([null, ID, null, null])
    // a listener that throws changes nothing about the strip
    uninstall?.()
    const again = connectBridge(view(ID))
    install(again, localDesk(), () => { throw new Error('boom') })
    await flush()
    expect(strip()).not.toBeNull()
  })

  // #787: the switch This Mac · <label> · All, with no title: the pressed one says whose Inbox is on screen
  it('is drawn while the other Mac’s Inbox is on screen: the switch with its label pressed, and This Mac', async () => {
    install(connectBridge(view(ID)))
    await flush()
    expect(strip()).not.toBeNull()
    expect(strip()?.querySelector('.hub-strip-title')).toBeNull()
    expect(strip()?.querySelector('.hub-strip-hub')?.getAttribute('aria-pressed')).toBe('true')
    expect(strip()?.querySelector('.hub-strip-state')?.textContent).toBe('')
    expect(back()?.textContent).toBe('This Mac')
    expect(back()?.type).toBe('button')
    expect(strip()?.style.height).toBe(`${HUB_STRIP_HEIGHT}px`)
    expect(strip()?.getAttribute('aria-label')).toBe('Whose Inbox is on screen')
  })

  it.each<[State, string | null, string]>([
    // #787: no word while online (picture 01c)
    ['online', null, ''],
    // one word per state, the same in Settings and on the other Mac's page
    ['retrying', 'connecting', 'Connecting…'],
    ['retrying', 'stopped', 'Reconnecting…'],
    ['retrying', null, 'Reconnecting…'],
    ['retrying', 'unreachable', 'Reconnecting…'],
    ['retrying', 'not_running', 'Reconnecting…'],
    ['retrying', 'bad_certificate', 'Reconnecting…'],
    ['refused', 'refused', 'Not connected'],
    ['refused', 'node_changed', 'Not connected'],
    [null, null, 'Checking…'],
  ])('says %s (%s) as “%s”', async (state, reason, word) => {
    install(connectBridge(view(ID, hub(state, reason))))
    await flush()
    expect(strip()?.querySelector('.hub-strip-state')?.textContent).toBe(word)
  })

  // the state word names its state for the stylesheet's mark, and only while it says something
  const mark = () => strip()?.querySelector('.hub-strip-state')?.getAttribute('data-state') ?? null

  it.each<[State, string | null, string | null]>([
    ['online', null, null],
    ['retrying', 'connecting', 'connecting'],
    ['retrying', 'stopped', 'retrying'],
    ['retrying', null, 'retrying'],
    ['retrying', 'unreachable', 'retrying'],
    ['refused', 'refused', 'refused'],
    ['refused', 'node_changed', 'refused'],
    [null, null, 'checking'],
  ])('marks %s (%s) with data-state %s', async (state, reason, expected) => {
    install(connectBridge(view(ID, hub(state, reason))))
    await flush()
    expect(strip()).not.toBeNull()
    expect(mark()).toBe(expected)
  })

  it('drops the mark when the hub is online again', async () => {
    const api = connectBridge(view(ID, hub('retrying', 'unreachable')))
    install(api)
    await flush()
    expect(mark()).toBe('retrying')
    api.set(view(ID, hub('online')))
    await flush()
    expect(strip()?.querySelector('.hub-strip-state')?.textContent).toBe('')
    expect(strip()?.querySelector('.hub-strip-state')?.hasAttribute('data-state')).toBe(false)
  })

  it('sets the label as text', async () => {
    const label = '<img src=x onerror="globalThis.pwned=1">'
    install(connectBridge(view(ID, hub('online', null, { label }))))
    await flush()
    expect(strip()?.querySelector('.hub-strip-hub')?.textContent).toBe(label)
    expect(strip()?.querySelector('img')).toBeNull()
    expect((globalThis as Record<string, unknown>).pwned).toBeUndefined()
  })

  it('This Mac asks main to put This Mac on top, and the strip becomes the bar with This Mac pressed when main says so', async () => {
    const api = connectBridge(view(ID))
    api.show.mockImplementation(async (id) => {
      api.set(view(id))
      return { ok: true, showing: id }
    })
    install(api)
    await flush()
    back()!.click()
    await flush()
    expect(api.show).toHaveBeenCalledWith(null)
    expect(strip()).not.toBeNull()
    expect(back()?.getAttribute('aria-pressed')).toBe('true')
    expect(document.body.classList.contains('hub-strip-bar')).toBe(true)
  })

  it('This Mac always works: while the other Mac can’t be reached, pressed twice, and when a read fails', async () => {
    const api = connectBridge(view(ID, hub('retrying', 'unreachable')))
    install(api)
    await flush()
    expect(back()?.disabled).toBe(false)
    back()!.click()
    back()!.click()
    await flush()
    expect(api.show).toHaveBeenCalledTimes(2)
    expect(api.show).toHaveBeenNthCalledWith(1, null)
    expect(api.show).toHaveBeenNthCalledWith(2, null)
    // a read that fails (the preload answers { available: false }) changes nothing: the strip and its button stay
    api.view.mockResolvedValue(OFF as View)
    api.set(view(ID))
    await flush()
    expect(back()?.disabled).toBe(false)
    back()!.click()
    await flush()
    expect(api.show).toHaveBeenCalledTimes(3)
    // and a show that throws leaves the button working
    api.show.mockRejectedValue(new Error('gone'))
    back()!.click()
    await flush()
    expect(back()?.disabled).toBe(false)
  })

  it('a read that does not answer changes nothing on screen, and the strip reads again, backing off, until one does', async () => {
    const api = connectBridge(view(ID, hub('online')))
    install(api)
    await flush()
    api.view.mockResolvedValue(OFF as View)
    api.set(view(ID))
    await flush()
    expect(strip()?.querySelector('.hub-strip-state')?.textContent).toBe('')
    const delays: number[] = []
    for (let i = 0; i < 7; i += 1) {
      expect(timers.filter((t) => !t.cleared)).toHaveLength(1)
      delays.push(timers[0]!.ms)
      await runTimers()
      expect(strip()).not.toBeNull()
    }
    expect(delays).toEqual([1000, 2000, 4000, 8000, 15000, 30000, 30000])
    // a rejected read is the same
    api.view.mockRejectedValue(new Error('gone'))
    await runTimers()
    expect(strip()).not.toBeNull()
    // a real answer paints, and the reading stops
    api.view.mockResolvedValue(view(ID, hub('retrying', 'unreachable')))
    await runTimers()
    expect(strip()?.querySelector('.hub-strip-state')?.textContent).toBe('Reconnecting…')
    expect(timers.filter((t) => !t.cleared)).toHaveLength(0)
  })

  it('paints the newest answer when two reads cross', async () => {
    const api = connectBridge(view(null))
    const answers: Array<(value: View) => void> = []
    api.view.mockImplementation(() => new Promise((resolve) => answers.push(resolve)))
    install(api)
    await flush()
    api.set(view(ID))
    await flush()
    expect(answers).toHaveLength(2)
    answers[1]!(view(ID))
    await flush()
    answers[0]!(view(null))
    await flush()
    // the older answer (This Mac) is dropped: the hub stays pressed and the page stays covered
    expect(strip()?.querySelector('.hub-strip-hub')?.getAttribute('aria-pressed')).toBe('true')
    expect(back()?.getAttribute('aria-pressed')).toBe('false')
    expect(document.querySelector('main')?.hasAttribute('inert')).toBe(true)
  })

  it('is the first thing on the page', async () => {
    install(connectBridge(view(ID)))
    await flush()
    expect(document.body.firstElementChild).toBe(strip())
    back()!.focus()
    expect(document.activeElement).toBe(back())
  })

  // #617 PR 3c fix round: this Mac's page is hidden under the other Mac's view, and acts only through the strip
  it('makes everything else on the page inert while it shows, and gives it back as it was when it goes', async () => {
    const api = connectBridge(view(ID))
    install(api)
    await flush()
    const others = [...document.body.children].filter((el) => el !== strip())
    expect(others.length).toBe(2)
    for (const el of others) expect(el.hasAttribute('inert'), el.outerHTML).toBe(true)
    expect(strip()!.hasAttribute('inert')).toBe(false)
    // a part of the page added while it shows is inert too
    const late = document.createElement('div')
    document.body.appendChild(late)
    await flush()
    expect(late.hasAttribute('inert')).toBe(true)
    api.set(view(null))
    await flush()
    expect(document.querySelector('main')!.hasAttribute('inert')).toBe(false)
    expect(late.hasAttribute('inert')).toBe(false)
    // what was inert before stays inert
    expect(document.getElementById('already-inert')!.hasAttribute('inert')).toBe(true)
  })

  it('stops every key before the page’s own handlers, wherever it is aimed, and leaves its own button the browser’s action', async () => {
    const seen: string[] = []
    const pageKeys = (event: KeyboardEvent) => seen.push(`${event.type} ${event.key}`)
    document.addEventListener('keydown', pageKeys, true)
    document.addEventListener('keydown', pageKeys)
    try {
      const api = connectBridge(view(ID))
      install(api)
      await flush()
      for (const key of ['e', 'x', '1', 'j', 'Enter', ' ']) {
        const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
        document.body.dispatchEvent(event)
        expect(event.defaultPrevented, key).toBe(true)
        document.getElementById('hidden-control')!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
      }
      expect(seen).toEqual([])
      // Tab from anywhere outside lands on This Mac, never on a hidden control
      const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
      document.body.dispatchEvent(tab)
      expect(tab.defaultPrevented).toBe(true)
      expect(document.activeElement).toBe(back())
      // a key aimed at the strip's own button reaches no page handler either (with the triage deck open
      // the page acts on a digit whatever has focus), but keeps the browser's action: Enter presses it
      for (const key of ['Enter', ' ', '1', 'j']) {
        const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
        back()!.dispatchEvent(event)
        expect(event.defaultPrevented, key).toBe(false)
      }
      expect(seen).toEqual([])
      // gone: the page has its keys again
      api.set(view(null))
      await flush()
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', bubbles: true, cancelable: true }))
      expect(seen).toEqual(['keydown e', 'keydown e'])
    } finally {
      document.removeEventListener('keydown', pageKeys, true)
      document.removeEventListener('keydown', pageKeys)
    }
  })

  // #617: the Settings shortcut is the app menu's. Kept from the hidden page's own handler, but not
  // cancelled, so the menu item acts on it wherever the keyboard happens to be.
  it('leaves the Settings shortcut to the app menu: the page never sees it, and it is not cancelled', async () => {
    const seen: string[] = []
    const pageKeys = (event: KeyboardEvent) => seen.push(`${event.type} ${event.key}`)
    document.addEventListener('keydown', pageKeys, true)
    document.addEventListener('keydown', pageKeys)
    try {
      install(connectBridge(view(ID)))
      await flush()
      for (const target of [document.body, document.getElementById('hidden-control')!, back()!]) {
        const event = new KeyboardEvent('keydown', { key: ',', metaKey: true, bubbles: true, cancelable: true })
        target.dispatchEvent(event)
        expect(event.defaultPrevented).toBe(false)
      }
      // anything that is not exactly the menu item's key is still stopped and cancelled: Ctrl+, (the
      // menu's key is Cmd+, on a Mac, so nothing would act on it), a held key, other modifiers
      for (const init of [{}, { ctrlKey: true }, { metaKey: true, ctrlKey: true }, { metaKey: true, repeat: true }, { metaKey: true, shiftKey: true }, { metaKey: true, altKey: true }]) {
        const event = new KeyboardEvent('keydown', { key: ',', bubbles: true, cancelable: true, ...init })
        document.body.dispatchEvent(event)
        expect(event.defaultPrevented, JSON.stringify(init)).toBe(true)
      }
      const up = new KeyboardEvent('keyup', { key: ',', metaKey: true, bubbles: true, cancelable: true })
      document.body.dispatchEvent(up)
      expect(up.defaultPrevented).toBe(true)
      expect(seen).toEqual([])
    } finally {
      document.removeEventListener('keydown', pageKeys, true)
      document.removeEventListener('keydown', pageKeys)
    }
  })

  it('gives way with its status word, then the note, never the switch, in a narrow window (style.css)', () => {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'public', 'style.css'), 'utf8')
    const rule = (selector: string) => {
      const at = css.indexOf(`\n${selector} {`)
      return at < 0 ? '' : css.slice(at, css.indexOf('}', at))
    }
    const note = rule('.hub-strip-note')
    const word = rule('.hub-strip-state')
    const shrink = (body: string) => Number(/flex-shrink: (\d+);/.exec(body)?.[1] ?? NaN)
    expect(shrink(word)).toBeGreaterThan(shrink(note))
    for (const body of [note, word]) {
      expect(body).toMatch(/min-width: 0;/)
      expect(body).toMatch(/overflow: hidden;/)
      expect(body).toMatch(/text-overflow: ellipsis;/)
    }
    expect(rule('.hub-strip-switch')).toMatch(/flex: none;/)
  })

  it('draws once however often main says something changed, and follows each change', async () => {
    const api = connectBridge(view(null))
    install(api)
    await flush()
    api.set(view(ID))
    api.set(view(ID, hub('retrying', 'unreachable')))
    api.set(view(ID))
    await flush()
    expect(document.querySelectorAll('#hubStrip').length).toBe(1)
    expect(strip()?.querySelectorAll('.hub-strip-back').length).toBe(1)
    expect(strip()?.querySelectorAll('button').length).toBe(3)
    api.set(view(ID, hub('refused', 'refused')))
    await flush()
    expect(strip()?.querySelector('.hub-strip-state')?.textContent).toBe('Not connected')
    api.set(view(null))
    await flush()
    expect(document.querySelectorAll('#hubStrip').length).toBe(1)
    expect(back()?.getAttribute('aria-pressed')).toBe('true')
    api.set(view(null, null))
    await flush()
    expect(strip()).toBeNull()
    expect(api.onChange).toHaveBeenCalledTimes(1)
  })

  it('is not the hub’s view for an id that is not the stored Mac: This Mac is on screen', async () => {
    install(connectBridge(view('feedc0de')))
    await flush()
    expect(back()?.getAttribute('aria-pressed')).toBe('true')
    expect(strip()?.querySelector('.hub-strip-hub')?.getAttribute('aria-pressed')).toBe('false')
    expect([...document.querySelectorAll('[inert]')].map((el) => el.id)).toEqual(['already-inert'])
  })

  it.each([
    ['without agentInboxConnect', null, localDesk()],
    ['on the hub’s page', 'bridge', { connection: async () => ({ mode: 'hub', label: 'MBP', state: 'online', version: null }) }],
    ['without agentInboxDesk', 'bridge', null],
  ])('is never drawn %s', async (_name, bridge, desk) => {
    const api = connectBridge(view(ID))
    install(bridge === null ? null : api, desk)
    await flush()
    expect(strip()).toBeNull()
    if (bridge !== null) expect(api.view).not.toHaveBeenCalled()
  })
})

describe('the strip in the app', () => {
  useDomTest()
  let db: Database.Database | null = null
  afterEach(() => {
    db?.close()
    db = null
    Reflect.deleteProperty(window, 'agentInboxConnect')
    Reflect.deleteProperty(window, 'agentInboxDesk')
  })

  it('is drawn by this Mac’s page whenever a Mac is stored, covering the page only while its Inbox is on screen', async () => {
    const api = connectBridge(view(null))
    api.show.mockImplementation(async (id) => {
      api.set(view(id))
      return { ok: true, showing: id }
    })
    Object.defineProperty(window, 'agentInboxConnect', { configurable: true, value: api })
    Object.defineProperty(window, 'agentInboxDesk', { configurable: true, value: localDesk() })
    db = freshDb()
    await bootApp(db)
    expect(strip()?.querySelector('.hub-strip-back')?.getAttribute('aria-pressed')).toBe('true')
    expect(document.querySelector('.app-shell')?.hasAttribute('inert')).toBe(false)
    api.set(view(ID))
    await settle()
    expect(strip()?.querySelector('.hub-strip-title')).toBeNull()
    expect(strip()?.querySelector('.hub-strip-hub')?.getAttribute('aria-pressed')).toBe('true')
    expect(document.body.firstElementChild).toBe(strip())
    strip()!.querySelector('button')!.click()
    await settle()
    expect(api.show).toHaveBeenCalledWith(null)
    expect(strip()?.querySelector('.hub-strip-back')?.getAttribute('aria-pressed')).toBe('true')
    expect(document.querySelector('.app-shell')?.hasAttribute('inert')).toBe(false)
  })
})

// #701 slice 5: a hub that shares some of its projects with this Mac says so in the strip (#787: in a note beside the switch)
describe('the strip for a hub that shares projects with this Mac', () => {
  it.each([
    [['garden'], 'shared with you, garden'],
    [['garden', 'kitchen'], 'shared with you, 2 projects'],
    [[], 'nothing shared with you right now'],
    [null, ''],
  ])('reads %j as %s', async (scope, words) => {
    install(connectBridge(view(ID, hub('online', null, { scope }))))
    await flush()
    expect(strip()?.querySelector('.hub-strip-note')?.textContent).toBe(words)
  })
})

// release 4, pull request 2: the launcher's Mac rows read the strip's choices and show one
describe('the strip\'s choices, for the launcher\'s Mac rows', () => {
  beforeEach(() => {
    document.body.innerHTML = '<main><p>This Mac’s page</p></main>'
    timers = []
  })
  afterEach(() => {
    uninstall?.()
    uninstall = null
    document.body.replaceChildren()
  })
  const ALL_OK = { available: true, reason: null, macs: [{ id: ID, state: 'online' }] } as never
  const button = (className: string) => strip()!.querySelector<HTMLButtonElement>(`.${className}`)!

  it('no strip, no choices', async () => {
    const api = connectBridge(view(null, null))
    const handle = install(api)
    await flush()
    expect(strip()).toBeNull()
    expect(handle!.choices()).toEqual([])
    await handle!.show(null)
    expect(api.show).not.toHaveBeenCalled()
  })

  it('choices mirror the buttons', async () => {
    const api = connectBridge(view(null))
    const handle = install(api)
    await flush()
    handle!.status(ALL_OK)
    await flush()
    expect(handle!.choices()).toEqual([
      { to: null, label: 'This Mac', disabled: false, current: true },
      { to: ID, label: 'MBP', disabled: false, current: false },
      { to: 'all', label: 'All', disabled: false, current: false },
    ])
    const buttons = ['hub-strip-back', 'hub-strip-hub', 'hub-strip-all'].map(button)
    expect(handle!.choices().map((c) => [c.disabled, c.current])).toEqual(
      buttons.map((b) => [b.disabled, b.getAttribute('aria-pressed') === 'true']),
    )
    // the pressed one moves with the view
    api.set({ ...view(null), mode: 'all' } as View)
    await flush()
    expect(handle!.choices().map((c) => c.current)).toEqual([false, false, true])
  })

  it('All disabled as the strip disables it', async () => {
    const api = connectBridge(view(null))
    const handle = install(api)
    await flush()
    expect(button('hub-strip-all').disabled).toBe(true)
    expect(handle!.choices().map((c) => [c.to, c.disabled])).toEqual([[null, false], [ID, false], ['all', true]])
    await handle!.show('all')
    expect(api.show).not.toHaveBeenCalled()
  })

  it('a hub that removed this Mac offers This Mac only', async () => {
    const api = connectBridge(view(null))
    const handle = install(api)
    await flush()
    api.set({ ...view(null), mode: 'all' } as View)
    handle!.status({ available: true, reason: null, macs: [{ id: ID, state: 'refused' }] } as never)
    await flush()
    expect(button('hub-strip-hub').hidden).toBe(true)
    expect(button('hub-strip-all').hidden).toBe(true)
    expect(handle!.choices()).toEqual([{ to: null, label: 'This Mac', disabled: false, current: false }])
    await handle!.show(ID)
    expect(api.show).not.toHaveBeenCalled()
  })

  it('show runs the button\'s own path', async () => {
    // the same calls in the same order: the bridge's show, then a fresh read of the view
    const trail = async (press: (handle: NonNullable<ReturnType<typeof install>>) => Promise<unknown> | void) => {
      const api = connectBridge(view(null))
      const calls: string[] = []
      const read = api.view.getMockImplementation()!
      api.view.mockImplementation(async () => { calls.push('view'); return read() })
      api.show.mockImplementation(async (id: string | null) => { calls.push(`show:${id}`); return { ok: true, showing: id } })
      const handle = install(api)!
      await flush()
      calls.length = 0
      await press(handle)
      await flush()
      uninstall?.()
      uninstall = null
      document.body.replaceChildren()
      return { calls, shown: api.show.mock.calls }
    }
    const byShow = await trail((handle) => handle.show(ID))
    const byClick = await trail(() => { button('hub-strip-hub').click() })
    expect(byShow.shown).toEqual([[ID]])
    expect(byShow.calls).toEqual([`show:${ID}`, 'view'])
    expect(byShow.calls).toEqual(byClick.calls)
    expect(byShow.shown).toEqual(byClick.shown)
    // a place the strip does not offer sends nothing
    const api = connectBridge(view(null))
    const handle = install(api)!
    await flush()
    await handle.show('elsewhere')
    expect(api.show).not.toHaveBeenCalled()
  })
})
