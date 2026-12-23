// #787 All view, PR 1: main's channel to the hub for the in-process viewer (electron/all-channel.cjs). The
// viewer names a route from the table; main checks it in the design's order, each refusal with its own word,
// and reads through the connection's hub fetch with its own limits. The connection is a fake shaped like
// electron/remote-connect.cjs; its hubFetch applies the real redirect rule, so a 304 that passes here passes
// in the app. Fixtures are synthetic (hub.example.ts.net, studio).
import { afterEach, describe, expect, it, vi } from 'vitest'
import allChannelModule from '../electron/all-channel.cjs'
import rulesModule from '../electron/remote-connect-rules.cjs'

const { createAllChannel } = allChannelModule
const { discard, isRedirect } = rulesModule

const HUB = 'ab12cd34'
const ORIGIN = 'https://hub.example.ts.net'
const BASE = `${ORIGIN}/`
const DEVICE_HEADER = 'x-agent-inbox-device'
const MARK = { 'x-agent-inbox-remote-boundary': 'tailnet-v1', 'content-type': 'application/json' }
const T0 = Date.parse('2026-12-18T09:42:00.000Z')

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { ...MARK, ...headers } })
const notHub = () => Object.assign(new Error('not the hub'), { code: 'not_hub_origin' })

type Sent = { url: string; method: string; headers: Record<string, string>; body: unknown; signal: AbortSignal | undefined }
type Answer = (url: string, init: RequestInit) => Response | Promise<Response>
type Conn = Record<string, unknown>

function harness(options: { version?: string | null; state?: string; reason?: string | null; guest?: boolean | null; inProcess?: boolean; timers?: boolean } = {}) {
  const clock = { now: T0 }
  const sent: Sent[] = []
  let connection: Conn = {
    mode: 'hub', id: HUB, label: 'studio', state: options.state ?? 'online', reason: options.reason ?? null,
    version: options.version === undefined ? '3.11.1' : options.version,
  }
  const listeners = new Set<(c: Conn) => void>()
  let stored: unknown = options.guest === null ? null : { id: HUB, machine: 'studio', deskCommand: null, shown: false, guest: options.guest === true }
  let answer: Answer = () => json({ ok: true })
  let fetchError: (() => unknown) | null = null // an error to throw, or null to send
  const storedHub = vi.fn(async () => stored)
  const tick = vi.fn(async () => ({ ok: true }))
  const connect = {
    connection: () => ({ ...connection }),
    onConnection: (callback: (c: Conn) => void) => {
      listeners.add(callback)
      return () => listeners.delete(callback)
    },
    storedHub,
    tick,
    hubBase: (id: unknown) => (connection.mode === 'hub' && id === connection.id ? BASE : null),
    hubFetch: () => async (url: string, init: RequestInit = {}) => {
      const error = fetchError ? fetchError() : null
      // the real hubFetch refuses before sending anything while the pairing re-checks
      if (error && (error as { code?: string }).code === 'not_hub_origin') throw error
      const headers = new Headers(init.headers)
      headers.set(DEVICE_HEADER, 'device-secret')
      sent.push({ url, method: init.method ?? 'GET', headers: Object.fromEntries(headers), body: init.body, signal: init.signal ?? undefined })
      if (error) throw error
      if (init.signal?.aborted) throw init.signal.reason
      const response = await answer(url, init)
      // electron/remote-connect.cjs hubFetch's own rule
      if (isRedirect(response)) {
        await discard(response)
        throw Object.assign(new Error('the hub answered with a redirect'), { code: 'redirect' })
      }
      return response
    },
  }
  const channel = createAllChannel({
    now: () => clock.now,
    inProcess: () => options.inProcess !== false,
    ...(options.timers ? { setTimeout, clearTimeout } : {}),
  })
  return {
    channel, holder: channel.holder, connect, sent, clock, storedHub, tick,
    /** attaches, then lets the stored pairing's read settle */
    attach: async () => {
      channel.attach(connect as never)
      await new Promise((resolve) => setImmediate(resolve))
    },
    respond: (fn: Answer) => { answer = fn },
    fail: (fn: (() => unknown) | null) => { fetchError = fn },
    setStored: (value: unknown) => { stored = value },
    /** a new connection answer, told to every listener as remote-connect does */
    set: (next: Partial<Conn>) => {
      connection = { ...connection, ...next }
      for (const listener of [...listeners]) listener({ ...connection })
    },
    setLocal: () => {
      connection = { mode: 'local' }
      for (const listener of [...listeners]) listener({ ...connection })
    },
  }
}

const read = (h: ReturnType<typeof harness>, route = 'GET /api/items', more: Record<string, unknown> = {}) => h.holder.read({ route, ...more } as never)
const act = (h: ReturnType<typeof harness>, route = 'POST /api/items/:id/resolve', params: Record<string, string> = { id: 'i1' }, body = '{}') =>
  h.holder.act({ route, params, body })

const flush = () => new Promise((resolve) => setImmediate(resolve))

afterEach(() => {
  vi.useRealTimers()
})

describe('all channel: before the connection is up', () => {
  it('answers not_ready before attach', async () => {
    const h = harness()
    expect(await read(h)).toEqual({ ok: false, reason: 'not_ready' })
    expect(await act(h)).toEqual({ ok: false, reason: 'not_ready' })
    expect(h.holder.status()).toMatchObject({ available: false, reason: 'not_ready', macs: [] })
    expect(h.channel.status().reason).toBe('not_ready')
    expect(h.sent).toHaveLength(0)
  })

  it('hands over a frozen holder with three functions', () => {
    const h = harness()
    expect(Object.isFrozen(h.holder)).toBe(true)
    expect(Object.keys(h.holder).sort()).toEqual(['act', 'read', 'status'])
  })
})

describe('all channel: the checks, in the design’s order', () => {
  it('checks in the design’s order', async () => {
    type Row = [string, (h: ReturnType<typeof harness>) => void, string, string?]
    const rows: Row[] = [
      ['a route outside the table', () => {}, 'route', 'GET /api/version'],
      ['a POST route read', () => {}, 'route', 'POST /api/items/:id/reply'],
      ['a guest pairing, also offline and old', (h) => { h.setStored({ id: HUB, guest: true }); h.set({ state: 'retrying', reason: 'unreachable', version: '2.0.0' }) }, 'guest'],
      ['a refused connection, also old', (h) => h.set({ state: 'refused', reason: 'device_removed', version: '2.0.0' }), 'refused'],
      ['an offline connection, also old', (h) => { h.set({ state: 'online' }); h.set({ state: 'retrying', reason: 'unreachable', version: '2.0.0' }) }, 'offline'],
      ['an old hub', (h) => h.set({ version: '2.11.9' }), 'needs_update'],
    ]
    for (const [name, arrange, word, route] of rows) {
      const h = harness()
      await h.attach()
      arrange(h)
      expect(await read(h, route ?? 'GET /api/items'), name).toEqual({ ok: false, reason: word })
      expect(h.sent, name).toHaveLength(0)
    }
  })

  it('a route outside the table never calls hubFetch', async () => {
    const h = harness()
    await h.attach()
    for (const route of ['GET /api/version', '/api/items', 'GET /api/items?scope=x', 'POST /api/launches/:id/stop']) {
      expect(await read(h, route), route).toEqual({ ok: false, reason: 'route' })
      expect(await act(h, route), route).toEqual({ ok: false, reason: 'route' })
    }
    expect(await read(h, 'GET /api/items', { query: { scope: 'attention' } })).toEqual({ ok: false, reason: 'route' })
    expect(await read(h, 'GET /api/items', { ifNoneMatch: 'W/"1"\r\nX-Evil: 1' })).toEqual({ ok: false, reason: 'route' })
    expect(await act(h, 'POST /api/items/:id/reply', { id: 'x' }, 'x'.repeat(256 * 1024 + 1))).toEqual({ ok: false, reason: 'route' })
    expect(h.sent).toHaveLength(0)
  })

  it('refuses a guest pairing', async () => {
    const h = harness({ guest: true })
    await h.attach()
    expect(await read(h)).toEqual({ ok: false, reason: 'guest' })
    expect(await act(h)).toEqual({ ok: false, reason: 'guest' })
    expect(h.holder.status()).toMatchObject({ available: false, reason: 'guest' })

    const scoped = harness()
    await scoped.attach()
    scoped.set({ scope: ['garden'] })
    expect(await read(scoped)).toEqual({ ok: false, reason: 'guest' })
    expect(scoped.holder.status()).toMatchObject({ available: false, reason: 'guest' })

    const owner = harness()
    await owner.attach()
    owner.respond(() => json({ needsYou: [] }))
    for (let i = 0; i < 20; i += 1) expect((await read(owner)).ok).toBe(true)
    expect(owner.storedHub).toHaveBeenCalledTimes(1)
    // read again once per connection change
    owner.set({ state: 'retrying', reason: 'unreachable' })
    owner.set({ state: 'online' })
    await read(owner)
    expect(owner.storedHub).toHaveBeenCalledTimes(3)
  })

  it('is not available until the stored pairing has been read', async () => {
    const h = harness()
    h.channel.attach(h.connect as never)
    expect(h.holder.status()).toMatchObject({ available: false, reason: 'not_ready' })
    await new Promise((resolve) => setImmediate(resolve))
    expect(h.holder.status()).toMatchObject({ available: true, reason: null })
  })

  it('settles once the stored pairing for the latest connection change has been read', async () => {
    const h = harness()
    await expect(h.channel.settled()).resolves.toBeUndefined()
    let release = (_value: unknown) => {}
    h.storedHub.mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
    h.channel.attach(h.connect as never)
    let done = false
    void h.channel.settled().then(() => { done = true })
    await flush()
    expect(done).toBe(false)
    expect(h.holder.status()).toMatchObject({ reason: 'not_ready' })
    release({ id: HUB, machine: 'studio', deskCommand: null, shown: false, guest: false })
    await flush()
    expect(done).toBe(true)
    expect(h.holder.status()).toMatchObject({ available: true, reason: null })
    // a stored pairing that cannot be read settles too
    h.storedHub.mockImplementationOnce(async () => { throw new Error('unreadable') })
    h.set({ id: 'cd34ab12' })
    await expect(h.channel.settled()).resolves.toBeUndefined()
    expect(h.holder.status()).toMatchObject({ available: false, reason: 'guest' })
  })

  it('refuses a pairing whose stored hub cannot be read', async () => {
    const h = harness({ guest: null })
    await h.attach()
    expect(await read(h)).toEqual({ ok: false, reason: 'guest' })
    expect(h.sent).toHaveLength(0)
  })

  it('refuses below the floor and a version that is not x.y.z', async () => {
    const old = harness({ version: '2.25.1' })
    await old.attach()
    old.respond(() => json({}))
    expect(await read(old, 'GET /api/boards/tags')).toEqual({ ok: false, reason: 'needs_update' })
    expect(await read(old, 'GET /api/items')).toMatchObject({ ok: true, status: 200 })
    expect(old.holder.status()).toMatchObject({ available: false, reason: 'needs_update', macs: [{ id: HUB, state: 'needs_update', version: '2.25.1' }] })

    const dev = harness({ version: '3.12.0-dev' })
    await dev.attach()
    for (const route of ['GET /api/items', 'GET /api/boards/tags']) expect(await read(dev, route)).toEqual({ ok: false, reason: 'needs_update' })
    expect(await act(dev)).toEqual({ ok: false, reason: 'needs_update' })
    expect(dev.holder.status().macs[0]!.state).toBe('needs_update')
    expect(dev.holder.status().available).toBe(false)
    expect(dev.sent).toHaveLength(0)

    const current = harness({ version: '2.25.2' })
    await current.attach()
    current.respond(() => json({ plans: [] }))
    expect(await read(current, 'GET /api/boards/tags')).toMatchObject({ ok: true })
    expect(current.holder.status()).toMatchObject({ available: true, reason: null })
  })

  it('lets a hub with no version yet through (never online this run)', async () => {
    const h = harness({ version: null })
    await h.attach()
    h.respond(() => json({}))
    expect(await read(h, 'GET /api/boards/tags')).toMatchObject({ ok: true })
  })

  it('reads a bare 403 as needs_update below the floor, else not_paired', async () => {
    const h = harness({ version: null })
    await h.attach()
    h.respond(() => {
      h.set({ version: '2.20.0' })
      return new Response('Forbidden', { status: 403 })
    })
    expect(await read(h, 'GET /api/boards/tags')).toEqual({ ok: false, reason: 'needs_update' })
    const paired = harness()
    await paired.attach()
    paired.respond(() => new Response('Forbidden', { status: 403 }))
    expect(await read(paired)).toEqual({ ok: false, reason: 'not_paired' })
    expect(await act(paired)).toEqual({ ok: false, reason: 'not_paired' })
  })

  it('says why All is not available', async () => {
    const spawned = harness({ inProcess: false })
    await spawned.attach()
    expect(spawned.holder.status()).toMatchObject({ available: false, reason: 'not_in_process' })
    const local = harness()
    await local.attach()
    local.setLocal()
    expect(local.holder.status()).toEqual({ available: false, reason: 'no_hub', macs: [] })
    const refused = harness()
    await refused.attach()
    refused.set({ state: 'refused', reason: 'device_removed' })
    expect(refused.holder.status()).toMatchObject({ available: false, reason: 'refused', macs: [{ state: 'refused' }] })
  })
})

describe('all channel: the hub’s state words', () => {
  it('says checking while the pairing re-checks, and ends it with the next good read', async () => {
    const h = harness()
    const heard: Conn[] = []
    h.connect.onConnection((c) => heard.push(c))
    await h.attach()
    h.respond(() => json({ needsYou: [] }))
    h.fail(notHub)
    expect(await read(h)).toEqual({ ok: false, reason: 'checking' })
    expect(h.holder.status().macs[0]!.state).toBe('checking')
    expect(h.connect.connection().state).toBe('online')
    expect(heard).toHaveLength(0)
    h.fail(null)
    expect(await read(h)).toMatchObject({ ok: true, status: 200 })
    expect(h.holder.status().macs[0]!.state).toBe('online')
  })

  it('ends checking with the next good write too', async () => {
    const h = harness()
    await h.attach()
    h.fail(notHub)
    await read(h)
    expect(h.holder.status().macs[0]!.state).toBe('checking')
    h.fail(null)
    expect(await act(h)).toMatchObject({ ok: true })
    expect(h.holder.status().macs[0]!.state).toBe('online')
  })

  it('says checking, with no since, before the first probe of the run', async () => {
    const h = harness({ state: 'retrying', reason: 'connecting', version: null })
    await h.attach()
    expect(h.holder.status().macs[0]).toMatchObject({ state: 'checking', since: null })
    expect(await read(h)).toEqual({ ok: false, reason: 'checking' })
    h.set({ state: 'retrying', reason: 'unreachable' })
    expect(h.holder.status().macs[0]).toMatchObject({ state: 'offline', since: null })
    expect(h.sent).toHaveLength(0)
  })

  it('records since when the hub goes offline', async () => {
    const h = harness()
    await h.attach()
    expect(h.holder.status().macs[0]).toMatchObject({ state: 'online', since: null })
    h.clock.now = T0 + 5_000
    h.set({ state: 'retrying', reason: 'unreachable' })
    h.clock.now = T0 + 60_000
    h.set({ state: 'retrying', reason: 'not_agent_inbox' })
    expect(h.holder.status()).toMatchObject({
      available: true,
      reason: null,
      macs: [{ id: HUB, label: 'studio', state: 'offline', since: new Date(T0 + 5_000).toISOString(), version: '3.11.1' }],
    })
    // a connecting probe after it had been online is offline, not checking
    h.set({ state: 'retrying', reason: 'connecting' })
    expect(h.holder.status().macs[0]!.state).toBe('offline')
    h.set({ state: 'online', reason: null })
    expect(h.holder.status().macs[0]).toMatchObject({ state: 'online', since: null })
  })

  it('starts over when the connection names another hub', async () => {
    const h = harness()
    await h.attach()
    h.set({ state: 'retrying', reason: 'unreachable' })
    expect(h.holder.status().macs[0]!.since).not.toBeNull()
    h.set({ id: 'cd56ef78', label: 'laptop', state: 'retrying', reason: 'connecting' })
    expect(h.holder.status().macs[0]).toMatchObject({ id: 'cd56ef78', state: 'checking', since: null })
  })
})

describe('all channel: limits', () => {
  it('keeps at most 6 reads in flight', async () => {
    const h = harness()
    await h.attach()
    const held: Array<() => void> = []
    h.respond(() => new Promise((resolve) => { held.push(() => resolve(json({}))) }))
    const reads = Array.from({ length: 6 }, () => read(h))
    await vi.waitFor(() => expect(held).toHaveLength(6))
    expect(await read(h)).toEqual({ ok: false, reason: 'busy' })
    // a write is not counted against reads
    const write = act(h)
    await vi.waitFor(() => expect(held).toHaveLength(7))
    for (const release of held) release()
    expect((await Promise.all(reads)).every((r) => r.ok)).toBe(true)
    expect(await write).toMatchObject({ ok: true })
    h.respond(() => json({}))
    expect(await read(h)).toMatchObject({ ok: true })
  })

  it('keeps at most 4 writes in flight', async () => {
    const h = harness()
    await h.attach()
    const held: Array<() => void> = []
    h.respond(() => new Promise((resolve) => { held.push(() => resolve(json({ ok: true }))) }))
    const writes = Array.from({ length: 4 }, () => act(h))
    await vi.waitFor(() => expect(held).toHaveLength(4))
    expect(await act(h)).toEqual({ ok: false, reason: 'busy' })
    for (const release of held) release()
    await Promise.all(writes)
  })

  it('ends a read at 4.5 s', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const h = harness({ timers: true })
    await h.attach()
    // a hub that never answers, but honours its signal
    h.respond((_url, init) => new Promise((_resolve, reject) => {
      init.signal!.addEventListener('abort', () => reject(init.signal!.reason))
    }))
    const silent = read(h)
    // vi.waitFor would move the faked clock; setImmediate is not faked
    await flush()
    expect(h.sent).toHaveLength(1)
    vi.advanceTimersByTime(4_499)
    expect(h.sent[0]!.signal!.aborted).toBe(false)
    vi.advanceTimersByTime(1)
    expect(await silent).toEqual({ ok: false, reason: 'timeout' })

    // a hub that sends its headers, then stalls the body
    h.respond((_url, init) => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"needsYou":'))
        init.signal!.addEventListener('abort', () => controller.error(init.signal!.reason))
      },
    }), { status: 200, headers: MARK }))
    const stalled = read(h)
    await flush()
    expect(h.sent).toHaveLength(2)
    vi.advanceTimersByTime(4_500)
    expect(await stalled).toEqual({ ok: false, reason: 'timeout' })
  })

  it('ends a usage read at 11 s and every other at 4.5 s', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const h = harness({ timers: true })
    await h.attach()
    h.respond((_url, init) => new Promise((_resolve, reject) => {
      init.signal!.addEventListener('abort', () => reject(init.signal!.reason))
    }))
    const usage = read(h, 'GET /api/usage', { query: { range: '24h' } })
    await flush()
    expect(h.sent).toHaveLength(1)
    vi.advanceTimersByTime(10_999)
    expect(h.sent[0]!.signal!.aborted).toBe(false)
    vi.advanceTimersByTime(1)
    expect(await usage).toEqual({ ok: false, reason: 'timeout' })

    const chats = read(h, 'GET /api/chats')
    await flush()
    expect(h.sent).toHaveLength(2)
    vi.advanceTimersByTime(4_499)
    expect(h.sent[1]!.signal!.aborted).toBe(false)
    vi.advanceTimersByTime(1)
    expect(await chats).toEqual({ ok: false, reason: 'timeout' })
  })

  it('refuses a query below its floor and only that read', async () => {
    const end = { range: '24h', end_ms: '1766397600000' }
    const recent = harness({ version: '3.13.1' })
    await recent.attach()
    recent.respond(() => json({}))
    expect(await read(recent, 'GET /api/usage', { query: end })).toEqual({ ok: false, reason: 'needs_update' })
    expect(recent.sent).toHaveLength(0)
    expect(await read(recent, 'GET /api/usage', { query: { range: '24h' } })).toMatchObject({ ok: true })
    expect(recent.holder.status().macs[0]!.state).toBe('online')

    const older = harness({ version: '3.8.0' })
    await older.attach()
    older.respond(() => json({}))
    expect(await read(older, 'GET /api/chats', { query: { usage: '1' } })).toEqual({ ok: false, reason: 'needs_update' })
    expect(older.sent).toHaveLength(0)
    expect(await read(older, 'GET /api/chats')).toMatchObject({ ok: true })
    expect(await read(older, 'GET /api/usage')).toEqual({ ok: false, reason: 'needs_update' })
    expect(older.holder.status().macs[0]!.state).toBe('online')

    const unknown = harness({ version: null })
    await unknown.attach()
    unknown.respond(() => json({}))
    expect(await read(unknown, 'GET /api/usage', { query: end })).toMatchObject({ ok: true })
    expect(await read(unknown, 'GET /api/chats', { query: { usage: '1' } })).toMatchObject({ ok: true })
    expect(unknown.holder.status().macs[0]!.state).toBe('online')
  })

  it('refuses a body over 8 MB, bad UTF-8 and bad JSON as unreadable', async () => {
    const h = harness()
    await h.attach()
    for (const body of [new Uint8Array(8 * 1024 * 1024 + 1).fill(0x20), new Uint8Array([0x22, 0xff, 0x22]), new TextEncoder().encode('{"a":')]) {
      h.respond(() => new Response(body, { status: 200, headers: MARK }))
      expect(await read(h)).toEqual({ ok: false, reason: 'unreadable' })
    }
    // exactly 8 MB is read
    const padded = new Uint8Array(8 * 1024 * 1024).fill(0x20)
    padded.set(new TextEncoder().encode('{}'))
    h.respond(() => new Response(padded, { status: 200, headers: MARK }))
    expect(await read(h)).toMatchObject({ ok: true, body: {} })
  })

  it('refuses an answer without the hub’s marker, or with a status a read does not take', async () => {
    const h = harness()
    await h.attach()
    h.respond(() => new Response('{}', { status: 200 }))
    expect(await read(h)).toEqual({ ok: false, reason: 'unreadable' })
    h.respond(() => json({ ok: false }, 500))
    expect(await read(h)).toEqual({ ok: false, reason: 'unreadable' })
  })

  it('passes a 304 with the hub’s ETag', async () => {
    const h = harness()
    await h.attach()
    h.respond((_url, init) => (new Headers(init.headers).get('If-None-Match') === '"x"'
      ? new Response(null, { status: 304, headers: { ...MARK, etag: '"x"', 'x-inbox-boot': 'boot-1' } })
      : json({ needsYou: [] }, 200, { etag: '"x"', 'x-inbox-boot': 'boot-1' })))
    expect(await read(h)).toEqual({ ok: true, status: 200, etag: '"x"', boot: 'boot-1', body: { needsYou: [] } })
    expect(await read(h, 'GET /api/items', { ifNoneMatch: '"x"' })).toEqual({ ok: true, status: 304, etag: '"x"', boot: 'boot-1', body: null })
  })

  it('reads a redirect as offline', async () => {
    const h = harness()
    await h.attach()
    h.respond(() => new Response(null, { status: 302, headers: { ...MARK, location: 'https://evil.example/' } }))
    expect(await read(h)).toEqual({ ok: false, reason: 'offline' })
  })

  it('sets clock_offset_ms from the Date header', async () => {
    const h = harness()
    await h.attach()
    expect(h.holder.status().macs[0]!.clock_offset_ms).toBeNull()
    h.respond(() => {
      h.clock.now = T0 + 200
      return json({}, 200, { date: new Date(T0 + 3_000).toUTCString() })
    })
    await read(h)
    // sent at T0, answered at T0 + 200: the midpoint is T0 + 100; the hub's Date has whole seconds
    expect(h.holder.status().macs[0]!.clock_offset_ms).toBe(3_000 - 100)
    h.respond(() => json({}, 200, { date: 'not a date' }))
    await read(h)
    expect(h.holder.status().macs[0]!.clock_offset_ms).toBe(2_900)
  })
})

describe('all channel: what is sent', () => {
  it('never sends what the viewer did not name', async () => {
    const h = harness()
    await h.attach()
    h.respond(() => json({}))
    await read(h, 'GET /api/boards/plans', { query: { ids: 'a,b' }, ifNoneMatch: 'W/"1"' })
    await read(h, 'GET /api/activity/history', { query: { since_ms: '1700000000000', project: 'garden' } })
    await act(h, 'POST /api/boards/:id/rows/:rowId/handled', { id: 'b1', rowId: 'r1' }, '{"note":"x"}')
    expect(h.sent.map((s) => s.url)).toEqual([
      `${BASE}api/boards/plans?ids=a,b`,
      `${BASE}api/activity/history?since_ms=1700000000000&project=garden`,
      `${BASE}api/boards/b1/rows/r1/handled`,
    ])
    expect(h.sent[0]!.headers).toEqual({ 'if-none-match': 'W/"1"', [DEVICE_HEADER]: 'device-secret' })
    expect(h.sent[1]!.headers).toEqual({ [DEVICE_HEADER]: 'device-secret' })
    expect(h.sent[2]).toMatchObject({ method: 'POST', body: '{"note":"x"}' })
    expect(h.sent[2]!.headers).toEqual({ 'content-type': 'application/json', origin: ORIGIN, [DEVICE_HEADER]: 'device-secret' })
    // a read carries its own deadline's signal
    expect(h.sent.slice(0, 2).every((s) => s.signal instanceof AbortSignal)).toBe(true)

    const before = h.sent.length
    expect(await act(h, 'POST /api/items/:id/reply', { id: 'a/b' })).toEqual({ ok: false, reason: 'route' })
    expect(await act(h, 'POST /api/items/:id/reply', { id: '../x' })).toEqual({ ok: false, reason: 'route' })
    expect(await act(h, 'POST /api/items/:id/resolve', { id: '.' })).toEqual({ ok: false, reason: 'route' })
    expect(await act(h, 'POST /api/items/:id/resolve', { id: '..' })).toEqual({ ok: false, reason: 'route' })
    expect(await act(h, 'POST /api/sessions/:session/messages', { session: '..' })).toEqual({ ok: false, reason: 'route' })
    expect(await read(h, 'GET /api/activity/history', { query: { project: 'a\uD800' } })).toEqual({ ok: false, reason: 'route' })
    expect(await read(h, 'GET /api/boards/plans', { query: { ids: 'a/b' } })).toEqual({ ok: false, reason: 'route' })
    expect(h.sent).toHaveLength(before)
  })

  it('passes a marked JSON answer to a write through, whatever its status', async () => {
    const h = harness()
    await h.attach()
    h.respond(() => json({ ok: false, error: 'stale revision' }, 409))
    expect(await act(h)).toEqual({ ok: true, status: 409, body: { ok: false, error: 'stale revision' } })
    h.respond(() => new Response('{}', { status: 200 }))
    expect(await act(h)).toEqual({ ok: false, reason: 'unreadable' })
  })

  it('sends a reply again once after a network error, and no other write', async () => {
    const h = harness()
    await h.attach()
    h.fail(() => new TypeError('fetch failed'))
    expect(await act(h, 'POST /api/items/:id/reply', { id: 'i1' }, '{"text":"yes"}')).toEqual({ ok: false, reason: 'not_sent' })
    expect(h.sent).toHaveLength(2)
    expect(h.sent.map((s) => s.body)).toEqual(['{"text":"yes"}', '{"text":"yes"}'])
    expect(await act(h, 'POST /api/items/:id/resolve', { id: 'i1' })).toEqual({ ok: false, reason: 'not_sent' })
    expect(h.sent).toHaveLength(3)
    // a reply whose second try lands is answered
    let calls = 0
    h.fail(null)
    h.respond(() => {
      calls += 1
      if (calls === 1) throw new TypeError('fetch failed')
      return json({ ok: true })
    })
    expect(await act(h, 'POST /api/items/:id/reply', { id: 'i1' }, '{"text":"yes"}')).toEqual({ ok: true, status: 200, body: { ok: true } })
  })

  it('retries a write refused before sending', async () => {
    const h = harness()
    await h.attach()
    let calls = 0
    h.fail(() => (calls++ === 0 ? notHub() : null))
    h.respond(() => json({ ok: true }))
    expect(await act(h)).toEqual({ ok: true, status: 200, body: { ok: true } })
    expect(h.tick).toHaveBeenCalledTimes(1)
    expect(h.sent).toHaveLength(1)
  })

  it('says checking when a write is refused before sending twice, with nothing sent', async () => {
    const h = harness()
    await h.attach()
    h.fail(notHub)
    expect(await act(h, 'POST /api/items/:id/reply', { id: 'i1' }, '{"text":"yes"}')).toEqual({ ok: false, reason: 'checking' })
    expect(h.tick).toHaveBeenCalledTimes(1)
    expect(h.sent).toHaveLength(0)
    expect(h.holder.status().macs[0]!.state).toBe('checking')
  })

  it('never rejects, and logs nothing about the hub', async () => {
    const h = harness()
    await h.attach()
    h.respond(() => { throw new Error('boom') })
    expect(await read(h)).toEqual({ ok: false, reason: 'offline' })
    expect(await act(h)).toEqual({ ok: false, reason: 'not_sent' })
    expect(await h.holder.read(null as never)).toEqual({ ok: false, reason: 'route' })
    expect(await h.holder.act(undefined as never)).toEqual({ ok: false, reason: 'route' })
  })
})
