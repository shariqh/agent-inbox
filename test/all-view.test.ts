// #787 All view, Task 5.1: the page's mode, its gate secret and the URL rewrite (public/all-view.js), and
// the pure helpers that say which Mac holds a record (public/mac.js). Synthetic values only: the hub
// studio is `ab12cd34`.
import { describe, expect, it } from 'vitest'
import { ALL_READS, installAllView } from '../public/all-view.js'
import { isClosedFor, isThis, macOf, shortId, unprefixed } from '../public/mac.js'

const GATE = 'a'.repeat(64)
const HUB = 'ab12cd34'

type View = { available: boolean; mode?: string; hub?: unknown }

function bridges(view: View | null, gate: unknown = GATE) {
  const listeners: Array<() => void> = []
  let current = view
  const connect = {
    view: async () => {
      if (current === null) return new Promise<never>(() => {})
      return current
    },
    onChange: (fn: () => void) => { listeners.push(fn) },
  }
  return {
    connect,
    shared: { gate: async () => gate },
    change(next: View) {
      current = next
      for (const fn of listeners) fn()
    },
  }
}

const flush = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve()
}

function status(state: string, records: string) {
  return { available: true, reason: null, macs: [{ id: HUB, label: 'studio', state, since: null, version: '3.12.0', clock_offset_ms: 0, records }] }
}

function install(view: View | null, opts: { gate?: unknown; answer?: () => Response } = {}) {
  const b = bridges(view, opts.gate)
  const timers: Array<() => void> = []
  const calls: Array<{ url: string; init: RequestInit | undefined }> = []
  let changes = 0
  const allView = installAllView({
    connect: () => b.connect,
    shared: () => b.shared,
    fetchImpl: async (url: string, init?: RequestInit) => {
      calls.push({ url, init })
      return opts.answer ? opts.answer() : new Response(JSON.stringify(status('online', 'live')), { status: 200 })
    },
    setTimeout: (fn: () => void) => { timers.push(fn) },
    onChange: () => { changes += 1 },
  })
  return { allView, b, timers, calls, changes: () => changes }
}

const ALL = { available: true, hub: { id: HUB, label: 'studio' }, mode: 'all' }

describe('the page in All (public/all-view.js)', () => {
  it('rewrites only release-1 routes while on', async () => {
    const { allView, b } = install(ALL)
    await allView.ready()
    expect(allView.on()).toBe(true)
    expect(allView.url('/api/items')).toBe('/api/all/items')
    expect(allView.url('/api/boards/plans?ids=a,b')).toBe('/api/all/boards/plans?ids=a,b')
    expect(allView.url('/api/items/x1/reply')).toBe('/api/all/items/x1/reply')
    expect(allView.url('/api/projects/close')).toBe('/api/all/projects/close')
    expect(allView.url('/api/version')).toBe('/api/version')
    expect(allView.url('/api/launches')).toBe('/api/launches')
    expect(allView.url('/api/launches/l1/interrupt')).toBe('/api/launches/l1/interrupt')
    expect(allView.url('/api/usage?range=24h')).toBe('/api/all/usage?range=24h')
    expect(ALL_READS).toHaveLength(16)
    b.change({ available: true, hub: { id: HUB, label: 'studio' }, mode: 'this' })
    await flush()
    expect(allView.on()).toBe(false)
    expect(allView.url('/api/items')).toBe('/api/items')
  })

  it('rewrites the chats read with its query', async () => {
    const { allView, b } = install(ALL)
    await allView.ready()
    expect(allView.url('/api/chats')).toBe('/api/all/chats')
    expect(allView.url('/api/chats?all=1&usage=1')).toBe('/api/all/chats?all=1&usage=1')
    b.change({ available: true, hub: { id: HUB, label: 'studio' }, mode: 'this' })
    await flush()
    expect(allView.url('/api/chats?all=1&usage=1')).toBe('/api/chats?all=1&usage=1')
  })

  it('adds the gate header only to /api/all', async () => {
    const { allView } = install(ALL)
    await allView.ready()
    const merged = allView.init('/api/all/items', { cache: 'no-store', headers: { 'If-None-Match': '"t1"' } })
    const headers = new Headers(merged.headers)
    expect(headers.get('x-agent-inbox-shared')).toBe(GATE)
    expect(headers.get('if-none-match')).toBe('"t1"')
    expect(merged.cache).toBe('no-store')
    const local = { cache: 'no-store' as const }
    expect(allView.init('/api/version', local)).toBe(local)
    expect(new Headers(allView.init('/api/items', {}).headers).get('x-agent-inbox-shared')).toBeNull()
  })

  it('ready resolves after 1 s without an answer', async () => {
    const { allView, timers } = install(null)
    let done = false
    void allView.ready().then(() => { done = true })
    await flush()
    expect(done).toBe(false)
    expect(timers).toHaveLength(1)
    timers[0]!()
    await flush()
    expect(done).toBe(true)
    expect(allView.on()).toBe(false)
  })

  it('resolves at once without a bridge', async () => {
    const allView = installAllView({ connect: () => undefined, shared: () => undefined })
    await allView.ready()
    expect(allView.on()).toBe(false)
  })

  it('drops a gate secret that is not 64 hex', async () => {
    for (const gate of ['A'.repeat(64), 'a'.repeat(63), null, 42]) {
      const { allView } = install(ALL, { gate })
      await allView.ready()
      expect(allView.on()).toBe(false)
      expect(allView.url('/api/items')).toBe('/api/items')
    }
  })

  it('tells the page when All turns on or off, once each', async () => {
    const { allView, b, changes } = install({ available: true, mode: 'this' })
    await allView.ready()
    expect(changes()).toBe(0)
    b.change(ALL)
    await flush()
    expect(allView.on()).toBe(true)
    expect(changes()).toBe(1)
    b.change(ALL)
    await flush()
    expect(changes()).toBe(1)
  })

  it('turns off when the status read is refused', async () => {
    const { allView, calls, changes } = install(ALL, { answer: () => new Response('{"ok":false}', { status: 403 }) })
    await allView.ready()
    expect(await allView.readStatus()).toBeNull()
    expect(calls[0]!.url).toBe('/api/all/status')
    expect(new Headers(calls[0]!.init!.headers).get('x-agent-inbox-shared')).toBe(GATE)
    expect(allView.on()).toBe(false)
    expect(changes()).toBe(1)
  })

  it('keeps the clock offset of each Mac, or null when the status has none', async () => {
    const entry = (extra: Record<string, unknown>) => ({ ...status('online', 'live').macs[0], ...extra })
    let body = { available: true, reason: null, macs: [entry({ clock_offset_ms: -120_000 }), entry({ id: 'ffffffff', clock_offset_ms: 'late' }), entry({ id: 'eeeeeeee', clock_offset_ms: null })] }
    const { allView } = install(ALL, { answer: () => new Response(JSON.stringify(body), { status: 200 }) })
    await allView.ready()
    const read = await allView.readStatus()
    expect(read!.macs.map((mac) => [mac.id, mac.clockOffsetMs])).toEqual([[HUB, -120_000], ['ffffffff', null], ['eeeeeeee', null]])
    body = { available: true, reason: null, macs: [entry({ clock_offset_ms: undefined })] }
    expect((await allView.readStatus())!.macs[0]!.clockOffsetMs).toBeNull()
  })

  it('countable leaves out an offline Mac\'s records and keeps a checking Mac\'s', async () => {
    let body = status('offline', 'stale')
    const { allView } = install(ALL, { answer: () => new Response(JSON.stringify(body), { status: 200 }) })
    await allView.ready()
    const records = [{ id: 'l1', mac: 'this' }, { id: `${HUB}_h1`, mac: HUB }, { id: `${HUB}_h2`, mac: 'this' }]
    await allView.readStatus()
    expect(allView.countable(records).map((r) => r.id)).toEqual(['l1'])
    expect(allView.live(HUB)).toBe(false)
    body = status('checking', 'stale')
    await allView.readStatus()
    expect(allView.countable(records).map((r) => r.id)).toEqual(['l1', `${HUB}_h1`, `${HUB}_h2`])
    expect(allView.live(HUB)).toBe(false)
    body = status('online', 'live')
    await allView.readStatus()
    expect(allView.live(HUB)).toBe(true)
    expect(allView.label('this')).toBe('This Mac')
    expect(allView.label(HUB)).toBe('studio')
    expect(allView.label('ffffffff')).toBeNull()
  })
})

describe('which Mac holds a record (public/mac.js)', () => {
  it('reads the Mac from mac, then from a prefixed id', () => {
    expect(macOf({ id: 'l1' })).toBe('this')
    expect(macOf({ id: 'l1', mac: 'this' })).toBe('this')
    expect(macOf({ id: `${HUB}_x`, mac: HUB })).toBe(HUB)
    expect(macOf({ session: `${HUB}_s` })).toBe(HUB)
    expect(macOf({ board_id: `${HUB}_b` })).toBe(HUB)
  })

  it('isThis is false for a hub id whatever mac says', () => {
    expect(isThis({ id: 'ab12cd34_x', mac: 'this' })).toBe(false)
    expect(isThis({ id: 'ab12cd34_r' })).toBe(false)
    expect(isThis({ id: '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0' })).toBe(true)
  })

  it('shows the Mac\'s own short id', () => {
    expect(shortId('ab12cd34_0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0')).toBe('0f1e2d')
    expect(shortId('0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0')).toBe('0f1e2d')
    expect(unprefixed('ab12cd34_s1')).toBe('s1')
  })

  it('closes a record by its own Mac\'s set', () => {
    const studio = new Set([`${HUB}\u001fgarden`])
    const laptop = new Set(['garden'])
    const hubAsk = { project: 'garden', id: `${HUB}_q`, mac: HUB }
    const laptopAsk = { project: 'garden', id: 'q', mac: 'this' }
    expect(isClosedFor(studio, hubAsk)).toBe(true)
    expect(isClosedFor(studio, laptopAsk)).toBe(false)
    expect(isClosedFor(laptop, hubAsk)).toBe(false)
    expect(isClosedFor(laptop, laptopAsk)).toBe(true)
    expect(isClosedFor(laptop, { project: 'garden' })).toBe(true)
  })
})
