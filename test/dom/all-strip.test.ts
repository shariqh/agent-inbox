// @vitest-environment jsdom
// #787 All view, Task 7.1: the strip's three-way switch (pictures 01, 01b and 01c of the review gallery).
// The strip has no title, only the switch This Mac · studio · All with the one on screen pressed, and on
// its left the hub's state word while it is not online. In the hub view it covers this Mac's page as
// before; in All the page under it is live: nothing is inert and no key is stopped. Presses are real
// input events. Synthetic values: studio `ab12cd34`; projects garden, kitchen.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { HUB, ask, freshDb } from '../all-fixtures.js'
import { installHubStrip } from '../../public/hub-strip.js'
import type { AllViewMac, AllViewStatus } from '../../public/all-view.js'
import { advanceClock, pollTick, rows, settle, useDomTest } from './harness.js'
import { bootAll, press, useAllBridges } from './all-page.js'

useDomTest()
useAllBridges()

const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
const strip = () => document.getElementById('hubStrip')
const word = () => strip()?.querySelector('.hub-strip-state')?.textContent ?? null
const mark = () => strip()?.querySelector('.hub-strip-state')?.getAttribute('data-state') ?? null
const choice = (name: 'back' | 'hub' | 'all') => strip()?.querySelector<HTMLButtonElement>(`.hub-strip-${name}`) ?? null
const pressed = () => ['back', 'hub', 'all'].filter((name) => choice(name as 'back')?.getAttribute('aria-pressed') === 'true')

function seed() {
  const laptop = freshDb()
  const studio = freshDb()
  ask(laptop, { project: 'garden', title: 'Pick a tomato variety' })
  advanceClock()
  ask(laptop, { project: 'kitchen', title: 'Print new labels for the spice rack?' })
  advanceClock()
  ask(studio, { project: 'garden', title: 'Order the new drip line now?' })
  return { laptop, studio }
}

describe('the strip in All', () => {
  it('switches This Mac, studio and All', async () => {
    const { laptop, studio } = seed()
    const { connect } = await bootAll(laptop, studio, { mode: 'hub' })
    connect.show.mockImplementation(async (to: unknown) => {
      connect.set(to === null ? 'this' : to === 'all' ? 'all' : 'hub')
      return { ok: true }
    })
    await settle()
    expect(pressed()).toEqual(['hub'])
    press(choice('all'))
    await settle()
    expect(pressed()).toEqual(['all'])
    expect(document.body.classList.contains('hub-strip-bar')).toBe(true)
    press(choice('hub'))
    await settle()
    expect(pressed()).toEqual(['hub'])
    // the page keeps its 36 px under the hub's view, so coming back moves nothing
    expect(document.body.classList.contains('hub-strip-bar')).toBe(true)
    press(choice('back'))
    await settle()
    // This Mac keeps the bar: pressed, the page live
    expect(strip()).not.toBeNull()
    expect(pressed()).toEqual(['back'])
    expect(document.body.classList.contains('hub-strip-bar')).toBe(true)
    expect(document.querySelector('[inert]:not(#askMeasure)')).toBeNull()
    expect(connect.show.mock.calls.map(([to]) => to)).toEqual(['all', HUB, null])
  })

  it('leaves the page live in All', async () => {
    const { laptop, studio } = seed()
    await bootAll(laptop, studio)
    await settle()
    expect(strip()).not.toBeNull()
    expect(document.querySelector('[inert]:not(#askMeasure)')).toBeNull()
    const event = new KeyboardEvent('keydown', { key: 'j', bubbles: true, cancelable: true })
    document.dispatchEvent(event)
    await settle()
    expect(event.defaultPrevented).toBe(true)
    expect(rows()).toContain(document.activeElement)
  })

  it('has no title text', async () => {
    const { laptop, studio } = seed()
    await bootAll(laptop, studio)
    await settle()
    expect(strip()?.querySelector('.hub-strip-title')).toBeNull()
    expect([...strip()!.querySelectorAll('button')].map((el) => el.textContent)).toEqual(['This Mac', 'studio', 'All'])
    expect(word()).toBe('')
    expect(choice('all')?.disabled).toBe(false)
    expect(choice('all')?.hasAttribute('title')).toBe(false)
  })

  it('says offline since 9:42', async () => {
    const { laptop, studio } = seed()
    const { channel } = await bootAll(laptop, studio)
    const since = new Date().toISOString()
    channel.set({ state: 'offline', since })
    await pollTick()
    expect(word()).toBe(`studio offline since ${clock(since)}`)
    channel.set({ state: 'online', since: null })
    await pollTick()
    expect(word()).toBe('')
  })

  it('says offline with no time when studio was never online', async () => {
    const { laptop, studio } = seed()
    const { channel } = await bootAll(laptop, studio)
    channel.set({ state: 'offline', since: null })
    await pollTick()
    expect(word()).toBe('studio offline')
  })

  it('says checking', async () => {
    const { laptop, studio } = seed()
    const { channel } = await bootAll(laptop, studio)
    channel.set({ state: 'checking' })
    await pollTick()
    expect(word()).toBe('checking')
    expect(choice('all')?.disabled).toBe(false)
  })

  it('says studio needs update', async () => {
    const { laptop, studio } = seed()
    const { channel } = await bootAll(laptop, studio)
    channel.set({ state: 'needs_update', reason: 'needs_update' })
    await pollTick()
    expect(word()).toBe('studio needs update')
    expect(choice('all')?.disabled).toBe(true)
    expect(choice('all')?.title).toBe('studio needs update.')
  })

  it.each([
    [{ state: 'offline', since: null }, 'offline'],
    [{ state: 'checking' }, 'checking'],
    [{ state: 'needs_update', reason: 'needs_update' }, 'needs-update'],
    [{ state: 'refused', reason: 'refused' }, null],
  ] as const)('marks the word in All for %o as %s', async (studioState, expected) => {
    const { laptop, studio } = seed()
    const { channel } = await bootAll(laptop, studio)
    channel.set(studioState)
    await pollTick()
    expect(strip()).not.toBeNull()
    expect(mark()).toBe(expected)
  })

  it('drops the mark in All when studio is online again', async () => {
    const { laptop, studio } = seed()
    const { channel } = await bootAll(laptop, studio)
    channel.set({ state: 'offline', since: new Date().toISOString() })
    await pollTick()
    expect(mark()).toBe('offline')
    channel.set({ state: 'online', since: null })
    await pollTick()
    expect(word()).toBe('')
    expect(mark()).toBeNull()
  })

  // the same words beside the switch while This Mac is on screen (public/hub-strip.js allWord)
  describe('on This Mac', () => {
    it('has no word while studio is online, and This Mac pressed', async () => {
      const { laptop, studio } = seed()
      await bootAll(laptop, studio, { mode: 'this' })
      await settle()
      expect(pressed()).toEqual(['back'])
      expect(word()).toBe('')
      expect(choice('all')?.disabled).toBe(false)
      expect(choice('all')?.hasAttribute('title')).toBe(false)
      expect(document.querySelector('[inert]:not(#askMeasure)')).toBeNull()
    })

    it('says offline since 9:42, as in All', async () => {
      const { laptop, studio } = seed()
      const { channel } = await bootAll(laptop, studio, { mode: 'this' })
      const since = new Date().toISOString()
      channel.set({ state: 'offline', since })
      await pollTick()
      expect(word()).toBe(`studio offline since ${clock(since)}`)
      channel.set({ state: 'online', since: null })
      await pollTick()
      expect(word()).toBe('')
    })

    it('says checking, as in All', async () => {
      const { laptop, studio } = seed()
      const { channel } = await bootAll(laptop, studio, { mode: 'this' })
      channel.set({ state: 'checking' })
      await pollTick()
      expect(word()).toBe('checking')
      expect(choice('all')?.disabled).toBe(false)
    })

    it('says studio needs update and keeps All off with the reason, as in All', async () => {
      const { laptop, studio } = seed()
      const { channel } = await bootAll(laptop, studio, { mode: 'this' })
      channel.set({ state: 'needs_update', reason: 'needs_update' })
      await pollTick()
      expect(word()).toBe('studio needs update')
      expect(choice('all')?.disabled).toBe(true)
      expect(choice('all')?.title).toBe('studio needs update.')
    })

    it('marks the word on This Mac as in All', async () => {
      const { laptop, studio } = seed()
      const { channel } = await bootAll(laptop, studio, { mode: 'this' })
      await settle()
      expect(mark()).toBeNull()
      channel.set({ state: 'offline', since: null })
      await pollTick()
      expect(mark()).toBe('offline')
      channel.set({ state: 'needs_update', reason: 'needs_update' })
      await pollTick()
      expect(mark()).toBe('needs-update')
    })

    it('shows a guest’s shared note, with All off', async () => {
      const { laptop, studio } = seed()
      const { channel, connect } = await bootAll(laptop, studio, { mode: 'this', hub: { scope: ['garden'] } })
      channel.set({ reason: 'guest' })
      connect.setHub({})
      await settle()
      expect(strip()?.querySelector('.hub-strip-note')?.textContent).toBe('shared with you, garden')
      expect(choice('all')?.disabled).toBe(true)
      expect(document.querySelector('[inert]:not(#askMeasure)')).toBeNull()
    })

    it('draws no strip once studio has refused this Mac', async () => {
      const { laptop, studio } = seed()
      const { connect } = await bootAll(laptop, studio, { mode: 'this' })
      await settle()
      expect(strip()).not.toBeNull()
      connect.setHub({ state: 'refused', reason: 'refused' })
      await settle()
      expect(strip()).toBeNull()
      expect(document.body.classList.contains('hub-strip-bar')).toBe(false)
    })
  })

  it('offers This Mac only after studio refuses', async () => {
    const { laptop, studio } = seed()
    const { channel } = await bootAll(laptop, studio)
    channel.set({ state: 'refused', reason: 'refused' })
    await pollTick()
    const visible = [...strip()!.querySelectorAll('button')].filter((el) => !el.hidden).map((el) => el.textContent)
    expect(visible).toEqual(['This Mac'])
    expect(word()).toBe('')
  })

  it('a guest’s hub view still says shared with you, garden', async () => {
    const { laptop, studio } = seed()
    const { channel, connect } = await bootAll(laptop, studio, { mode: 'hub', hub: { scope: ['garden'] } })
    channel.set({ reason: 'guest' })
    connect.setHub({})
    await settle()
    expect(strip()?.querySelector('.hub-strip-note')?.textContent).toBe('shared with you, garden')
    expect(choice('all')?.disabled).toBe(true)
    expect(choice('all')?.title).toBe('All is for your own Macs.')
    // the hub's view covers this page as before
    expect(document.querySelector('.app-shell')?.hasAttribute('inert')).toBe(true)
  })
})

// #787 Task 7.3, through the page: Settings → Macs reads All's status as the strip does
describe('Settings → Macs in the app', () => {
  it('offers Show all Inboxes, and says All is on', async () => {
    const { laptop, studio } = seed()
    const { connect } = await bootAll(laptop, studio, { mode: 'this' })
    await settle()
    const all = document.getElementById('connect-all') as HTMLButtonElement
    expect(all.hidden).toBe(false)
    expect(all.disabled).toBe(false)
    press(all)
    await settle()
    expect(connect.show).toHaveBeenCalledWith('all')
    connect.set('all')
    await settle()
    expect(document.getElementById('connect-all-line')?.textContent).toBe('On now: all Inboxes, This Mac’s and studio’s together.')
  })

  it('keeps it off with the reason when studio needs update', async () => {
    const { laptop, studio } = seed()
    const { channel, connect } = await bootAll(laptop, studio, { mode: 'this' })
    channel.set({ state: 'needs_update', reason: 'needs_update' })
    connect.setHub({})
    await settle()
    expect((document.getElementById('connect-all') as HTMLButtonElement).disabled).toBe(true)
    expect(document.getElementById('connect-all-line')?.textContent).toBe('studio needs update.')
  })
})

describe('the strip’s status reads', () => {
  it('keeps the page’s newer status when an older read of its own lands late', async () => {
    const mac = (state: AllViewMac['state']): AllViewMac => ({ id: HUB, label: 'studio', state, records: 'live', since: null, version: '3.11.1' })
    let land = (_value: AllViewStatus | null) => {}
    const view = { available: true, hub: { id: HUB, label: 'studio', state: 'online', reason: null }, showing: null, mode: 'all' }
    const strip = installHubStrip({
      connect: () => ({ view: async () => view, show: async () => ({ ok: true }), onChange: () => () => {} }) as never,
      desk: () => ({ connection: async () => ({ mode: 'local' }) }) as never,
      documentRef: document,
      allStatus: () => new Promise((resolve) => { land = resolve }),
    })!
    await settle()
    expect(word()).toBe('')
    strip.status({ available: true, reason: null, macs: [mac('offline')] })
    expect(word()).toBe('studio offline')
    land({ available: true, reason: null, macs: [mac('online')] })
    await settle()
    expect(word()).toBe('studio offline')
    strip.stop()
  })
})

describe('the strip’s place on the page (style.css, which jsdom does not lay out)', () => {
  const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'public', 'style.css'), 'utf8')
  const rule = (selector: string) => {
    const at = css.indexOf(`\n${selector} {`)
    return at < 0 ? '' : css.slice(at, css.indexOf('}', at))
  }

  it('still sets no height on the strip', () => {
    expect(rule('.hub-strip')).not.toBe('')
    expect(rule('.hub-strip')).not.toMatch(/height:/)
  })

  it('gives the root the strip height too, so the window’s scroll padding clears strip and bar (F1)', () => {
    // a custom property inherits down, never up: html's scroll-padding-top reads --hub-strip-h only
    // when a rule sets it on the root itself
    const style = document.createElement('style')
    style.textContent = css
    document.head.append(style)
    const onRoot = () => getComputedStyle(document.documentElement).getPropertyValue('--hub-strip-h').trim()
    try {
      expect(onRoot()).toBe('')
      document.body.classList.add('hub-strip-bar')
      expect(onRoot()).toBe('36px')
    } finally {
      document.body.classList.remove('hub-strip-bar')
      style.remove()
    }
  })

  it('moves every fixed or sticky offset down by the strip bar, in All and on This Mac', () => {
    expect(rule('body.hub-strip-bar')).toMatch(/--hub-strip-h: 36px;/)
    // release 2: the rail of marks scrolls inside the fixed rail and is no longer placed from the top (F17)
    // release 5 (S9): the session page is in flow, not sticky
    // release 6: the inspector's resizer is gone (L15), and the ask in front sits in row 1, never placed from the
    // window's top (L2)
    for (const selector of ['#topbar', '.sidebar-shell', '.guide-sheet']) {
      // every rule for it, at the top level, that places it from the top of the window
      const placing: string[] = []
      for (let at = css.indexOf(`\n${selector} {`); at >= 0; at = css.indexOf(`\n${selector} {`, at + 1)) {
        const body = css.slice(at, css.indexOf('}', at))
        if (/(^|[\s;{])(top|inset|--card-max):/.test(body) && !/top: auto/.test(body)) placing.push(body)
      }
      expect(placing.length, selector).toBeGreaterThan(0)
      for (const body of placing) expect(body, selector).toMatch(/var\(--hub-strip-h/)
    }
  })

  it('moves a nested full-window rule of those selectors down too (inside @media and @container)', () => {
    // release 5 (S9): the session page is in flow, not sticky
    const listed = /(?:^|\s)(?:#topbar|\.sidebar-shell|\.nrow-card|\.guide-sheet)$/
    const fromTheTop: string[] = []
    for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const name = selector!.replace(/\s+/g, ' ').trim()
      if (!name.split(',').some((part) => listed.test(part.trim()))) continue
      // placed from the window's top edge: inset or top of 0
      if (!/(?:^|[\s;])(?:inset|top):\s*0(?:px)?[\s;]/.test(body!)) continue
      // release 6 (L2): the ask in front is placed inside row 1 (position: absolute), not from the window's top
      if (/position:\s*absolute/.test(body!)) continue
      fromTheTop.push(name)
      expect(body, name).toMatch(/var\(--hub-strip-h/)
    }
    // the guide sheet, at least (release 6: the ask in front is in row 1 at every width, L2)
    expect(fromTheTop).toEqual(expect.arrayContaining(['.guide-sheet']))
  })
})

describe('the strip’s look (style.css)', () => {
  const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'public', 'style.css'), 'utf8')
  const rule = (selector: string) => {
    const at = css.indexOf(`\n${selector} {`)
    return at < 0 ? '' : css.slice(at, css.indexOf('}', at))
  }
  // the strip's rules with comments taken out first, since a comment before a selector would otherwise join it
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const strips = [...plain.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, s]) => /hub-strip|hub-reconnecting/.test(s!))

  it('sits on the page ground with a hairline below, in meta-size words', () => {
    expect(rule('.hub-strip')).toMatch(/background: var\(--app-bg\);/)
    expect(rule('.hub-strip')).toMatch(/border-bottom: 1px solid var\(--app-border\);/)
    expect(rule('.hub-strip')).toMatch(/font-size: var\(--fs-meta\);/)
    expect(rule('.hub-strip')).toMatch(/z-index: 3000;/)
  })

  it('cuts the switch to 28 px with a 22 px chosen part at radius 10 and 7', () => {
    const track = rule('.hub-strip-switch')
    expect(track).toMatch(/height: 28px;/)
    expect(track).toMatch(/box-sizing: border-box;/)
    expect(track).toMatch(/padding: calc\(var\(--sp-1\) - 1px\);/)
    expect(track).toMatch(/border-radius: var\(--radius-small\);/)
    expect(track).toMatch(/background: var\(--app-switch-track\);/)
    expect(track).not.toMatch(/(?:^|[\s;{])border:|overflow: hidden/)
    const part = rule('.hub-strip-switch button')
    expect(part).toMatch(/height: 22px;/)
    expect(part).toMatch(/border: 0;/)
    expect(part).toMatch(/border-radius: var\(--radius-hint\);/)
    expect(part).toMatch(/font-size: var\(--fs-meta\);/)
    expect(css).not.toContain('\n.hub-strip-switch button + button {')
  })

  it('raises the chosen part in ink, with no accent, no amber and no removed name anywhere in the strip', () => {
    const chosen = rule('.hub-strip-switch button[aria-pressed="true"]')
    expect(chosen).toMatch(/background: var\(--app-switch-chosen\);/)
    expect(chosen).toMatch(/color: var\(--app-text\);/)
    expect(chosen).toMatch(/box-shadow: var\(--app-switch-chosen-shadow\);/)
    for (const [, selector, body] of strips) {
      expect(body, selector).not.toMatch(/--app-(?:accent|attention|warning|elevated|soft|surface)\b/)
    }
  })

  it('hovers only a part that is not chosen', () => {
    expect(rule('.hub-strip-switch button:hover:not(:disabled):not([aria-pressed="true"])')).toMatch(/background: var\(--app-hover\);/)
    expect(css).not.toContain('\n.hub-strip-switch button:hover:not(:disabled) {')
  })

  it('marks an offline or retrying Mac with a red ring, and any other state with an ink3 dot', () => {
    const dot = rule('.hub-strip-state:not(:empty)::before')
    expect(dot).toMatch(/width: 7px;/)
    expect(dot).toMatch(/height: 7px;/)
    expect(dot).toMatch(/border-radius: 50%;/)
    expect(dot).toMatch(/background: var\(--app-text-soft\);/)
    const RING = '.hub-strip-state[data-state="offline"]::before, .hub-strip-state[data-state="retrying"]::before'
    expect(rule(RING)).toMatch(/background: transparent;/)
    expect(rule(RING)).toMatch(/box-shadow: inset 0 0 0 1\.5px var\(--app-danger\);/)
    // equal specificity, so the ring must come after the dot
    expect(css.indexOf(`\n${RING} {`)).toBeGreaterThan(css.indexOf('\n.hub-strip-state:not(:empty)::before {'))
  })
})
