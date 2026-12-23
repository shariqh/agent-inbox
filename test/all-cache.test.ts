// #787 All view, PR 2: the viewer's copy of the hub's lists, which never makes a read wait once it holds one.
import { describe, expect, it, vi } from 'vitest'
import allChannelModule from '../electron/all-channel.cjs'
import type { AllChannelHolder } from '../electron/all-channel.cjs'
import { ALL_CHANNEL_KEY, takeAllChannel } from '../src/all-channel.js'
import type { AllChannel, AllMac, ReadResult } from '../src/all-channel.js'
import { createHubCache, recordsOf } from '../src/all-cache.js'

const HUB = 'ab12cd34'
const ITEMS = 'GET /api/items'
const BOARDS = 'GET /api/boards'
const TAGS = 'GET /api/boards/tags'
const PLANS = 'GET /api/boards/plans'
const ARCHIVED = 'GET /api/boards/archived/plans'
const HISTORY = 'GET /api/activity/history'
const T = Date.UTC(2026, 11, 19, 9, 42)
const any = () => true
const { createAllChannel } = allChannelModule

// main's holder and the viewer's type are one shape
const fromMain: AllChannel = null as unknown as AllChannelHolder
const toMain: AllChannelHolder = null as unknown as AllChannel
void fromMain
void toMain

type Request = Parameters<AllChannel['read']>[0]

/** A channel whose reads wait until the test answers them, and a clock the test moves. */
function rig(state: AllMac['state'] = 'online') {
  const mac: AllMac = { id: HUB, label: 'studio', state, since: null, version: '3.11.1', clock_offset_ms: 0 }
  const reads: Array<{ request: Request; answer(result: ReadResult): void }> = []
  let onRead: ((request: Request) => void) | null = null
  const channel: AllChannel = {
    read: (request) => new Promise((resolve) => {
      reads.push({ request, answer: resolve })
      onRead?.(request)
    }),
    act: async () => ({ ok: false, reason: 'route' }),
    status: () => ({ available: true, reason: null, macs: [{ ...mac }] }),
  }
  const clock = { now: T }
  const cache = createHubCache({ channel, now: () => clock.now })
  const ok = (body: unknown, etag: string | null = null, boot = 'boot-1'): ReadResult => ({ ok: true, status: 200, etag, boot, body })
  const notModified = (etag: string, boot = 'boot-1'): ReadResult => ({ ok: true, status: 304, etag, boot, body: null })
  return { mac, reads, clock, cache, ok, notModified, set onRead(fn: ((request: Request) => void) | null) { onRead = fn } }
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve))
const settled = async <T>(promise: Promise<T>): Promise<boolean> => {
  let done = false
  void promise.then(() => { done = true })
  await flush()
  return done
}

/** The cache holds `body` for the route: its first read is answered. */
async function hold(r: ReturnType<typeof rig>, route: string, body: unknown, etag: string | null = null, boot = 'boot-1') {
  const pending = r.cache.half(HUB, route, {}, any)
  await flush()
  r.reads.at(-1)!.answer(r.ok(body, etag, boot))
  return pending
}

describe('which records a Mac\'s state keeps (recordsOf)', () => {
  it('reads each state word', () => {
    const mac = (state: AllMac['state'], since: string | null = null): AllMac => ({ id: HUB, label: 'studio', state, since, version: null, clock_offset_ms: null })
    expect(recordsOf(mac('online'), T)).toBe('live')
    expect(recordsOf(mac('checking'), T)).toBe('stale')
    expect(recordsOf(mac('offline', new Date(T).toISOString()), T + 599_999)).toBe('stale')
    expect(recordsOf(mac('offline', new Date(T).toISOString()), T + 600_000)).toBe('gone')
    expect(recordsOf(mac('offline'), T)).toBe('gone')
    expect(recordsOf(mac('refused'), T)).toBe('gone')
    expect(recordsOf(mac('needs_update'), T)).toBe('gone')
  })
})

describe('the hub half cache', () => {
  it('waits for the first read only', async () => {
    const r = rig()
    const first = r.cache.half(HUB, ITEMS, {}, any)
    expect(await settled(first)).toBe(false)
    expect(r.reads).toHaveLength(1)
    r.reads[0]!.answer(r.ok({ n: 1 }))
    expect(await first).toEqual({ state: 'live', body: { n: 1 }, tag: null })
    const second = await r.cache.half(HUB, ITEMS, {}, any)
    expect(second.body).toEqual({ n: 1 })
    expect(r.reads).toHaveLength(2)
  })

  it('runs one refresh per key at a time', async () => {
    const r = rig()
    await hold(r, ITEMS, { n: 1 })
    for (let n = 0; n < 5; n += 1) await r.cache.half(HUB, ITEMS, {}, any)
    expect(r.reads).toHaveLength(2)
    r.reads[1]!.answer(r.ok({ n: 2 }))
    await flush()
    expect((await r.cache.half(HUB, ITEMS, {}, any)).body).toEqual({ n: 2 })
    expect(r.reads).toHaveLength(3)
    // another route is another key
    void r.cache.half(HUB, BOARDS, {}, any)
    await flush()
    expect(r.reads).toHaveLength(4)
  })

  it('sends the held ETag and keeps the body on a 304', async () => {
    const r = rig()
    await hold(r, ITEMS, { n: 1 }, '"items-1"')
    await r.cache.half(HUB, ITEMS, {}, any)
    expect(r.reads[1]!.request).toEqual({ route: ITEMS, query: {}, ifNoneMatch: '"items-1"' })
    r.reads[1]!.answer(r.notModified('"items-1"'))
    await flush()
    expect(await r.cache.half(HUB, ITEMS, {}, any)).toEqual({ state: 'live', body: { n: 1 }, tag: '"items-1"' })
  })

  it('drops every entry of a Mac whose boot changed', async () => {
    const r = rig()
    await hold(r, ITEMS, { n: 1 })
    await hold(r, BOARDS, [])
    await r.cache.half(HUB, ITEMS, {}, any)
    r.reads.at(-1)!.answer(r.ok({ n: 2 }, null, 'boot-2'))
    await flush()
    // the restarted hub's boards were never read: the next read waits for them
    const reads = r.reads.length
    const boards = r.cache.half(HUB, BOARDS, {}, any)
    expect(await settled(boards)).toBe(false)
    expect(r.reads).toHaveLength(reads + 1)
    r.reads.at(-1)!.answer(r.ok([{ fresh: true }], null, 'boot-2'))
    expect((await boards).body).toEqual([{ fresh: true }])
  })

  it('keeps no read sent before the restart and answered after it', async () => {
    const r = rig()
    await hold(r, ITEMS, { n: 1 })
    await hold(r, BOARDS, [{ old: true }])
    await r.cache.half(HUB, ITEMS, {}, any)
    const items = r.reads.at(-1)!
    await r.cache.half(HUB, BOARDS, {}, any)
    const boards = r.reads.at(-1)!
    items.answer(r.ok({ n: 2 }, null, 'boot-2'))
    await flush()
    boards.answer(r.ok([{ old: 'still' }], null, 'boot-1'))
    await flush()
    expect(await settled(r.cache.half(HUB, BOARDS, {}, any))).toBe(false)
    expect((await r.cache.half(HUB, ITEMS, {}, any)).body).toEqual({ n: 2 })
  })

  it('keeps a 304 that names a new boot, and drops the rest', async () => {
    const r = rig()
    await hold(r, ITEMS, { n: 1 }, '"items-1"')
    await hold(r, BOARDS, [])
    await r.cache.half(HUB, ITEMS, {}, any)
    r.reads.at(-1)!.answer(r.notModified('"items-1"', 'boot-2'))
    await flush()
    expect((await r.cache.half(HUB, ITEMS, {}, any)).body).toEqual({ n: 1 })
    expect(await settled(r.cache.half(HUB, BOARDS, {}, any))).toBe(false)
  })

  it('drops a body that fails validation, for that route only', async () => {
    const r = rig()
    const valid = (body: unknown) => (body as { n?: unknown }).n !== undefined
    const first = r.cache.half(HUB, ITEMS, {}, valid)
    await flush()
    r.reads[0]!.answer(r.ok({ n: 1 }))
    await first
    await hold(r, BOARDS, [])
    await r.cache.half(HUB, ITEMS, {}, valid)
    r.reads.at(-1)!.answer(r.ok({ wrong: true }))
    await flush()
    const again = r.cache.half(HUB, ITEMS, {}, valid)
    await flush()
    r.reads.at(-1)!.answer(r.ok({ wrong: true }))
    expect(await again).toEqual({ state: 'missing', body: null, tag: null })
    expect(await settled(r.cache.half(HUB, BOARDS, {}, any))).toBe(true)
    expect((await r.cache.half(HUB, BOARDS, {}, any)).body).toEqual([])
  })

  it('serves stale while offline, then missing after 10 minutes', async () => {
    const r = rig()
    await hold(r, ITEMS, { n: 1 })
    const reads = r.reads.length
    r.mac.state = 'offline'
    r.mac.since = new Date(T).toISOString()
    r.clock.now = T + 599_999
    expect(await r.cache.half(HUB, ITEMS, {}, any)).toEqual({ state: 'stale', body: { n: 1 }, tag: null })
    expect(r.reads).toHaveLength(reads)
    r.clock.now = T + 600_000
    expect(await r.cache.half(HUB, ITEMS, {}, any)).toEqual({ state: 'missing', body: null, tag: null })
    // the copy is gone: back online, the next read waits for the hub
    r.mac.state = 'online'
    r.mac.since = null
    expect(await settled(r.cache.half(HUB, ITEMS, {}, any))).toBe(false)
  })

  it('answers missing at once when offline and never online this run', async () => {
    const r = rig()
    await hold(r, ITEMS, { n: 1 })
    const reads = r.reads.length
    r.mac.state = 'offline'
    r.mac.since = null
    expect(await r.cache.half(HUB, ITEMS, {}, any)).toEqual({ state: 'missing', body: null, tag: null })
    expect(await r.cache.half(HUB, BOARDS, {}, any)).toEqual({ state: 'missing', body: null, tag: null })
    expect(r.reads).toHaveLength(reads)
  })

  it('serves stale without a timer while checking, and keeps refreshing', async () => {
    const r = rig()
    await hold(r, ITEMS, { n: 1 })
    r.mac.state = 'checking'
    const reads = r.reads.length
    expect(await r.cache.half(HUB, ITEMS, {}, any)).toEqual({ state: 'stale', body: { n: 1 }, tag: null })
    expect(r.reads).toHaveLength(reads + 1)
    r.clock.now = T + 3_600_000
    r.mac.state = 'online'
    r.reads.at(-1)!.answer(r.ok({ n: 2 }))
    await flush()
    expect(await r.cache.half(HUB, ITEMS, {}, any)).toEqual({ state: 'live', body: { n: 2 }, tag: null })
  })

  it('answers missing at once when refused or needs_update', async () => {
    for (const state of ['refused', 'needs_update'] as const) {
      const r = rig()
      await hold(r, ITEMS, { n: 1 })
      const reads = r.reads.length
      r.mac.state = state
      expect(await r.cache.half(HUB, ITEMS, {}, any)).toEqual({ state: 'missing', body: null, tag: null })
      expect(r.reads).toHaveLength(reads)
    }
  })

  it('never waits after dirty', async () => {
    const r = rig()
    await hold(r, ITEMS, { n: 1 })
    r.cache.dirty(HUB)
    const answer = r.cache.half(HUB, ITEMS, {}, any)
    expect(await settled(answer)).toBe(true)
    expect((await answer).body).toEqual({ n: 1 })
    expect(r.reads).toHaveLength(2)
    // written to while that refresh runs: one more read follows it, and no more
    r.cache.dirty(HUB)
    await r.cache.half(HUB, ITEMS, {}, any)
    expect(r.reads).toHaveLength(2)
    r.reads[1]!.answer(r.ok({ n: 1 }))
    await flush()
    expect(r.reads).toHaveLength(3)
    r.reads[2]!.answer(r.ok({ n: 2 }))
    await flush()
    expect(r.reads).toHaveLength(3)
    expect((await r.cache.half(HUB, ITEMS, {}, any)).body).toEqual({ n: 2 })
  })

  it('answers held plans at once and reads the rest in the background', async () => {
    const r = rig()
    const a1 = { id: 'A', v: 1 }
    const a2 = { id: 'A', v: 2 }
    const b = { id: 'B', v: 1 }
    const first = r.cache.plans(HUB, PLANS, ['A'], any)
    await flush()
    r.reads.at(-1)!.answer(r.ok({ plans: [{ tag: 't1', plan: a1 }] }))
    expect(await first).toEqual({ state: 'live', plans: [{ tag: 't1', plan: a1 }] })
    await hold(r, TAGS, { plans: [{ id: 'A', tag: 't2' }, { id: 'B', tag: 'tb' }] })
    const reads = r.reads.length
    const answer = r.cache.plans(HUB, PLANS, ['A', 'B'], any)
    expect(await settled(answer)).toBe(true)
    expect(await answer).toEqual({ state: 'live', plans: [{ tag: 't1', plan: a1 }] })
    expect(r.reads).toHaveLength(reads + 1)
    expect(r.reads.at(-1)!.request).toEqual({ route: PLANS, query: { ids: 'A,B' } })
    r.reads.at(-1)!.answer(r.ok({ plans: [{ tag: 't2', plan: a2 }, { tag: 'tb', plan: b }] }))
    await flush()
    expect(await r.cache.plans(HUB, PLANS, ['A', 'B'], any)).toEqual({ state: 'live', plans: [{ tag: 't2', plan: a2 }, { tag: 'tb', plan: b }] })
  })

  it('reads plans in chunks of 10', async () => {
    const r = rig()
    const ids = Array.from({ length: 12 }, (_, n) => `P${n}`)
    const first = r.cache.plans(HUB, PLANS, ids, any)
    await flush()
    expect(r.reads.map((read) => read.request.query)).toEqual([{ ids: ids.slice(0, 10).join(',') }, { ids: 'P10,P11' }])
    r.reads[0]!.answer(r.ok({ plans: ids.slice(0, 10).map((id) => ({ tag: 't', plan: { id } })) }))
    r.reads[1]!.answer(r.ok({ plans: ids.slice(10).map((id) => ({ tag: 't', plan: { id } })) }))
    expect((await first).plans).toHaveLength(12)
    // held at the tag the tags list names: asked again, nothing is read
    await r.cache.plans(HUB, PLANS, ids, any)
    expect(r.reads).toHaveLength(2)
  })

  it('reads archived plans again with the chunk\'s ETag, and keeps them on a 304', async () => {
    const r = rig()
    const first = r.cache.plans(HUB, ARCHIVED, ['A'], any)
    await flush()
    expect(r.reads[0]!.request.ifNoneMatch).toBeNull()
    r.reads[0]!.answer(r.ok([{ id: 'A', v: 1 }], '"archived-1"'))
    expect((await first).plans.map((entry) => entry.plan)).toEqual([{ id: 'A', v: 1 }])
    const again = await r.cache.plans(HUB, ARCHIVED, ['A'], any)
    expect(again.plans.map((entry) => entry.plan)).toEqual([{ id: 'A', v: 1 }])
    expect(r.reads[1]!.request).toEqual({ route: ARCHIVED, query: { ids: 'A' }, ifNoneMatch: '"archived-1"' })
    r.reads[1]!.answer(r.notModified('"archived-1"'))
    await flush()
    expect((await r.cache.plans(HUB, ARCHIVED, ['A'], any)).plans.map((entry) => entry.plan)).toEqual([{ id: 'A', v: 1 }])
  })

  it('waits for a failed first read once, and answers every later ask at once', async () => {
    const r = rig()
    const first = r.cache.half(HUB, ITEMS, {}, any)
    expect(await settled(first)).toBe(false)
    r.reads.at(-1)!.answer({ ok: false, reason: 'timeout' })
    expect((await first).state).toBe('missing')
    for (let round = 0; round < 3; round += 1) {
      const later = r.cache.half(HUB, ITEMS, {}, any)
      expect(await settled(later), `round ${round}`).toBe(true)
      expect((await later).state).toBe('missing')
      r.reads.at(-1)!.answer({ ok: false, reason: 'timeout' })
      await flush()
    }
    // the background read that succeeds is the next ask's answer
    void r.cache.half(HUB, ITEMS, {}, any)
    await flush()
    r.reads.at(-1)!.answer(r.ok({ n: 1 }))
    await flush()
    expect(await r.cache.half(HUB, ITEMS, {}, any)).toEqual({ state: 'live', body: { n: 1 }, tag: null })
    // the same holds for plans
    const plans = r.cache.plans(HUB, PLANS, ['A'], any)
    await flush()
    r.reads.at(-1)!.answer({ ok: false, reason: 'timeout' })
    expect((await plans).state).toBe('missing')
    expect(await settled(r.cache.plans(HUB, PLANS, ['A'], any))).toBe(true)
  })

  it('answers a list asked across a restart with the restarted hub\'s body', async () => {
    const r = rig()
    await hold(r, ITEMS, { n: 1 })
    await hold(r, BOARDS, { n: 1 })
    await r.cache.half(HUB, ITEMS, {}, any)
    await r.cache.half(HUB, BOARDS, {}, any)
    const [items, boards] = r.reads.slice(-2)
    items!.answer(r.ok({ n: 2 }, null, 'boot-2'))
    await flush()
    const asked = r.cache.half(HUB, BOARDS, {}, any)
    boards!.answer(r.ok({ n: 2 }, null, 'boot-2'))
    await flush()
    // the boards read went out before the restart: it is sent once more
    r.reads.at(-1)!.answer(r.ok({ n: 3 }, null, 'boot-2'))
    expect(await asked).toEqual({ state: 'live', body: { n: 3 }, tag: null })
  })

  it('keeps one copy per list when its query moves', async () => {
    const r = rig()
    const at = (since: string) => r.cache.half(HUB, HISTORY, { since_ms: since }, any)
    const first = at('1000')
    await flush()
    r.reads.at(-1)!.answer(r.ok([{ window: 1 }]))
    await first
    const next = at('2000')
    await flush()
    expect(r.reads.at(-1)!.request).toEqual({ route: HISTORY, query: { since_ms: '2000' }, ifNoneMatch: null })
    r.reads.at(-1)!.answer(r.ok([{ window: 2 }]))
    expect((await next).body).toEqual([{ window: 2 }])
    // the older window's copy was replaced, not kept beside it
    expect(await settled(at('1000'))).toBe(false)
  })

  it('sends at most 5 reads at once, and sends a busy read again', async () => {
    const r = rig()
    const routes = [ITEMS, BOARDS, TAGS, HISTORY, 'GET /api/links', 'GET /api/issues', 'GET /api/messages', 'GET /api/activity', 'GET /api/projects/closed']
    const answers = routes.map((route) => r.cache.half(HUB, route, {}, any))
    await flush()
    expect(r.reads).toHaveLength(5)
    r.reads[0]!.answer({ ok: false, reason: 'busy' })
    await flush()
    // the busy read waits in the queue, behind the lists not sent yet
    expect(r.reads).toHaveLength(5)
    for (let n = 1; n < 5; n += 1) r.reads[n]!.answer(r.ok({ n }))
    await flush()
    // the next read to end sends it again, after the lists that were waiting
    expect(r.reads.slice(5).map((read) => read.request.route)).toEqual([...routes.slice(5), ITEMS])
    for (let n = 5; n < 10; n += 1) r.reads[n]!.answer(r.ok({ n }))
    expect((await Promise.all(answers)).map((answer) => answer.state)).toEqual(routes.map(() => 'live'))
  })

  it('answers a list\'s first ask within 4.5 s behind five held reads, and the next ask once its read lands', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const r = rig()
      const lists = [ITEMS, BOARDS, TAGS, 'GET /api/links', 'GET /api/issues']
      const held = lists.map((route) => r.cache.half(HUB, route, {}, any))
      const sixth = r.cache.half(HUB, 'GET /api/messages', {}, any)
      await flush()
      expect(r.reads).toHaveLength(5)
      await vi.advanceTimersByTimeAsync(4_499)
      expect(await settled(sixth)).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(await sixth).toEqual({ state: 'missing', body: null, tag: null })
      // its read goes on: sent when a slot frees, kept when it lands
      for (const read of r.reads.slice(0, 5)) read.answer(r.ok({ n: 0 }))
      await Promise.all(held)
      await flush()
      expect(r.reads[5]!.request.route).toBe('GET /api/messages')
      r.reads[5]!.answer(r.ok({ open: [], closed: [] }))
      await flush()
      expect(await r.cache.half(HUB, 'GET /api/messages', {}, any)).toEqual({ state: 'live', body: { open: [], closed: [] }, tag: null })
    } finally {
      vi.useRealTimers()
    }
  })

  it('answers a plans first ask within 4.5 s behind five held reads, with the plans that arrived', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const r = rig()
      const lists = [ITEMS, BOARDS, TAGS, 'GET /api/links', 'GET /api/issues']
      const held = lists.map((route) => r.cache.half(HUB, route, {}, any))
      await flush()
      const ids = Array.from({ length: 30 }, (_, n) => `P${n}`)
      const chunk = (from: number) => ({ plans: ids.slice(from, from + 10).map((id) => ({ tag: 't', plan: { id } })) })
      const first = r.cache.plans(HUB, PLANS, ids, any)
      await flush()
      expect(r.reads).toHaveLength(5)
      // one slot frees: the first chunk goes out and lands, the other two wait behind the held lists
      r.reads[0]!.answer(r.ok({ n: 0 }))
      await flush()
      expect(r.reads[5]!.request.query).toEqual({ ids: ids.slice(0, 10).join(',') })
      r.reads[5]!.answer(r.ok(chunk(0)))
      await flush()
      expect(r.reads[6]!.request.query).toEqual({ ids: ids.slice(10, 20).join(',') })
      expect(await settled(first)).toBe(false)
      await vi.advanceTimersByTimeAsync(4_500)
      const partial = await first
      expect(partial.state).toBe('live')
      expect(partial.plans.map((entry) => (entry.plan as { id: string }).id)).toEqual(ids.slice(0, 10))
      // the rest land in the background, and the next ask has them all
      for (const read of r.reads.slice(1, 5)) read.answer(r.ok({ n: 0 }))
      await Promise.all(held)
      r.reads[6]!.answer(r.ok(chunk(10)))
      await flush()
      r.reads[7]!.answer(r.ok(chunk(20)))
      await flush()
      const whole = await r.cache.plans(HUB, PLANS, ids, any)
      expect(whole.plans).toHaveLength(30)
    } finally {
      vi.useRealTimers()
    }
  })

  it('answers a plans first ask missing within 4.5 s when nothing arrived', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const r = rig()
      for (const route of [ITEMS, BOARDS, TAGS, 'GET /api/links', 'GET /api/issues']) void r.cache.half(HUB, route, {}, any)
      await flush()
      const first = r.cache.plans(HUB, PLANS, ['A'], any)
      await vi.advanceTimersByTimeAsync(4_500)
      expect(await first).toEqual({ state: 'missing', plans: [] })
    } finally {
      vi.useRealTimers()
    }
  })

  it('reads nine lists through the real channel, every one answered', async () => {
    const pending: Array<() => void> = []
    let fetched = 0
    const connect = {
      connection: () => ({ mode: 'hub', id: HUB, label: 'studio', state: 'online', reason: null, version: '3.11.1' }),
      storedHub: async () => ({ guest: false }),
      onConnection: () => () => {},
      hubBase: () => 'https://hub.invalid/',
      tick: async () => {},
      hubFetch: () => () => new Promise<Response>((resolve) => {
        fetched += 1
        pending.push(() => resolve(new Response('[]', { status: 200, headers: { 'content-type': 'application/json', 'x-agent-inbox-remote-boundary': 'tailnet-v1', 'x-inbox-boot': 'b1' } })))
      }),
    }
    const made = createAllChannel({ inProcess: () => true })
    made.attach(connect)
    await flush()
    const cache = createHubCache({ channel: made.holder })
    const routes = [ITEMS, TAGS, 'GET /api/boards/archived/summary', 'GET /api/activity', HISTORY, 'GET /api/projects/closed', 'GET /api/links', 'GET /api/issues', 'GET /api/messages']
    const answers = routes.map((route) => cache.half(HUB, route, {}, any))
    for (let round = 0; round < 20 && fetched < routes.length; round += 1) {
      await flush()
      for (const go of pending.splice(0)) go()
    }
    expect(fetched).toBe(routes.length)
    expect((await Promise.all(answers)).map((answer) => answer.state)).toEqual(routes.map(() => 'live'))
  })

  it('waits for plans only on the Mac\'s first plans read', async () => {
    const r = rig()
    const first = r.cache.plans(HUB, PLANS, ['A'], any)
    expect(await settled(first)).toBe(false)
    r.reads.at(-1)!.answer(r.ok({ plans: [{ tag: 't1', plan: { id: 'A' } }] }))
    await first
    const second = r.cache.plans(HUB, PLANS, ['A', 'B'], any)
    expect(await settled(second)).toBe(true)
    expect((await second).plans.map((entry) => (entry.plan as { id: string }).id)).toEqual(['A'])
  })

  it('takeAllChannel takes the hand-over once', () => {
    const slot = globalThis as Record<symbol, unknown>
    const key = Symbol.for(ALL_CHANNEL_KEY)
    const holder = Object.freeze({ read: async () => ({ ok: false, reason: 'route' }), act: async () => ({ ok: false, reason: 'route' }), status: () => ({ available: false, reason: 'not_ready', macs: [] }) })
    slot[key] = holder
    expect(takeAllChannel()).toBe(holder)
    expect(takeAllChannel()).toBeNull()
    expect(key in slot).toBe(false)
    slot[key] = { act: holder.act, status: holder.status }
    expect(takeAllChannel()).toBeNull()
    expect(key in slot).toBe(false)
    expect(ALL_CHANNEL_KEY).toBe('agent-inbox.all-channel')
  })
})

// A write to the hub answers only once the copies the page reads next hold it (src/all-routes.ts write()).
describe('settle after a write', () => {
  const WAIT = 2_500

  it('waits for a list it holds, and the next read has the new body at once', async () => {
    const r = rig()
    await hold(r, ITEMS, { n: 1 }, '"items-1"')
    const settling = r.cache.settle(HUB, [{ route: ITEMS, validate: any }], WAIT)
    expect(await settled(settling)).toBe(false)
    expect(r.reads).toHaveLength(2)
    expect(r.reads[1]!.request).toEqual({ route: ITEMS, query: {}, ifNoneMatch: '"items-1"' })
    r.reads[1]!.answer(r.ok({ n: 2 }, '"items-2"'))
    await settling
    const answer = r.cache.half(HUB, ITEMS, {}, any)
    expect(await settled(answer)).toBe(true)
    expect(await answer).toEqual({ state: 'live', body: { n: 2 }, tag: '"items-2"' })
  })

  it('waits past a read already running at the write for the read after it', async () => {
    const r = rig()
    await hold(r, ITEMS, { n: 1 })
    await r.cache.half(HUB, ITEMS, {}, any)
    expect(r.reads).toHaveLength(2)
    const settling = r.cache.settle(HUB, [{ route: ITEMS, validate: any }], WAIT)
    // the running read sampled the hub before the write
    r.reads[1]!.answer(r.ok({ n: 1 }))
    await flush()
    expect(await settled(settling)).toBe(false)
    expect(r.reads).toHaveLength(3)
    r.reads[2]!.answer(r.ok({ n: 2 }))
    await settling
    expect((await r.cache.half(HUB, ITEMS, {}, any)).body).toEqual({ n: 2 })
  })

  it('waits only for a read still queued at the write, which asks the hub after it', async () => {
    const r = rig()
    await hold(r, ITEMS, { n: 1 })
    for (const route of [BOARDS, TAGS, 'GET /api/links', 'GET /api/issues', 'GET /api/messages']) void r.cache.half(HUB, route, {}, any)
    await r.cache.half(HUB, ITEMS, {}, any)
    await flush()
    expect(r.reads).toHaveLength(6)
    r.cache.dirty(HUB)
    const settling = r.cache.settle(HUB, [{ route: ITEMS, validate: any }], WAIT)
    for (const read of r.reads.slice(1, 6)) read.answer(r.ok({ n: 0 }))
    await flush()
    expect(r.reads[6]!.request.route).toBe(ITEMS)
    r.reads[6]!.answer(r.ok({ n: 2 }))
    await flush()
    expect(await settled(settling)).toBe(true)
    expect((await r.cache.half(HUB, ITEMS, {}, any)).body).toEqual({ n: 2 })
  })

  it('leaves a row\'s plan at the tag the tags list names, so plans() answers it without a read', async () => {
    const r = rig()
    const a1 = { id: 'A', v: 1 }
    const a2 = { id: 'A', v: 2 }
    const first = r.cache.plans(HUB, PLANS, ['A'], any)
    await flush()
    r.reads.at(-1)!.answer(r.ok({ plans: [{ tag: 't1', plan: a1 }] }))
    await first
    await hold(r, TAGS, { plans: [{ id: 'A', tag: 't1' }] })
    const reads = r.reads.length
    const settling = r.cache.settle(HUB, [{ route: TAGS, validate: any }, { route: PLANS, id: 'A', validate: any }, { route: ARCHIVED, id: 'A', validate: any }], WAIT)
    await flush()
    expect(r.reads.slice(reads).map((read) => read.request)).toEqual([
      { route: TAGS, query: {}, ifNoneMatch: null },
      { route: PLANS, query: { ids: 'A' } },
    ])
    r.reads[reads]!.answer(r.ok({ plans: [{ id: 'A', tag: 't2' }] }))
    r.reads[reads + 1]!.answer(r.ok({ plans: [{ tag: 't2', plan: a2 }] }))
    await settling
    const answer = r.cache.plans(HUB, PLANS, ['A'], any)
    expect(await settled(answer)).toBe(true)
    expect(await answer).toEqual({ state: 'live', plans: [{ tag: 't2', plan: a2 }] })
    expect(r.reads).toHaveLength(reads + 2)
  })

  it('reads an archived plan it holds again, so plans() answers the new copy at once', async () => {
    const r = rig()
    const first = r.cache.plans(HUB, ARCHIVED, ['A'], any)
    await flush()
    r.reads.at(-1)!.answer(r.ok([{ id: 'A', v: 1 }], '"archived-1"'))
    await first
    const reads = r.reads.length
    const settling = r.cache.settle(HUB, [{ route: ARCHIVED, id: 'A', validate: any }], WAIT)
    await flush()
    expect(r.reads.slice(reads).map((read) => read.request)).toEqual([{ route: ARCHIVED, query: { ids: 'A' }, ifNoneMatch: '"archived-1"' }])
    r.reads[reads]!.answer(r.ok([{ id: 'A', v: 2 }], '"archived-2"'))
    await settling
    const answer = r.cache.plans(HUB, ARCHIVED, ['A'], any)
    expect(await settled(answer)).toBe(true)
    expect((await answer).plans.map((entry) => entry.plan)).toEqual([{ id: 'A', v: 2 }])
    // an archived plan is read again on every ask: the only read after the settle is that ordinary refresh, not waited for
    expect(r.reads.slice(reads + 1).map((read) => read.request)).toEqual([{ route: ARCHIVED, query: { ids: 'A' }, ifNoneMatch: '"archived-2"' }])
  })

  it('waits for a plans chunk running at the write, and the read after it', async () => {
    const r = rig()
    const first = r.cache.plans(HUB, PLANS, ['A'], any)
    await flush()
    r.reads.at(-1)!.answer(r.ok({ plans: [{ tag: 't1', plan: { id: 'A', v: 1 } }] }))
    await first
    await hold(r, TAGS, { plans: [{ id: 'A', tag: 't2' }, { id: 'B', tag: 'tb' }] })
    void r.cache.plans(HUB, PLANS, ['A', 'B'], any)
    await flush()
    const chunk = r.reads.length - 1
    expect(r.reads[chunk]!.request.query).toEqual({ ids: 'A,B' })
    const settling = r.cache.settle(HUB, [{ route: PLANS, id: 'A', validate: any }], WAIT)
    r.reads[chunk]!.answer(r.ok({ plans: [{ tag: 't2', plan: { id: 'A', v: 2 } }, { tag: 'tb', plan: { id: 'B' } }] }))
    await flush()
    expect(await settled(settling)).toBe(false)
    expect(r.reads.at(-1)!.request.query).toEqual({ ids: 'A,B' })
    r.reads.at(-1)!.answer(r.ok({ plans: [{ tag: 't3', plan: { id: 'A', v: 3 } }, { tag: 'tb', plan: { id: 'B' } }] }))
    await settling
  })

  it('stops waiting at the bound, and the read still lands after it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const r = rig()
      await hold(r, ITEMS, { n: 1 })
      const settling = r.cache.settle(HUB, [{ route: ITEMS, validate: any }], WAIT)
      await vi.advanceTimersByTimeAsync(WAIT - 1)
      expect(await settled(settling)).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(await settled(settling)).toBe(true)
      expect((await r.cache.half(HUB, ITEMS, {}, any)).body).toEqual({ n: 1 })
      r.reads[1]!.answer(r.ok({ n: 2 }))
      await flush()
      expect((await r.cache.half(HUB, ITEMS, {}, any)).body).toEqual({ n: 2 })
    } finally {
      vi.useRealTimers()
    }
  })

  it('reads nothing for a list or a plan it does not hold', async () => {
    const r = rig()
    await hold(r, BOARDS, [])
    const settling = r.cache.settle(HUB, [{ route: ITEMS, validate: any }, { route: TAGS, validate: any }, { route: PLANS, id: 'A', validate: any }, { route: ARCHIVED, id: 'A', validate: any }], WAIT)
    expect(await settled(settling)).toBe(true)
    expect(r.reads).toHaveLength(1)
  })

  it('does not wait while studio cannot be read', async () => {
    for (const state of ['checking', 'offline'] as const) {
      const r = rig()
      await hold(r, ITEMS, { n: 1 })
      r.mac.state = state
      r.mac.since = new Date(T).toISOString()
      const settling = r.cache.settle(HUB, [{ route: ITEMS, validate: any }], WAIT)
      expect(await settled(settling), state).toBe(true)
      expect(r.reads, state).toHaveLength(1)
    }
  })
})

// #787 All view, release 2: chats and usage answer with no ETag, so their copies follow a read-time rule.
describe('the fresh-copy rule (lists with no ETag)', () => {
  const CHATS = 'GET /api/chats'
  const opts = { slot: 'all=1', maxAgeMs: 15_000, waitMs: 11_000 }
  const valid = (body: unknown) => (body as { ok?: boolean } | null)?.ok === true
  const reply = (n: number) => ({ ok: true, n })

  /** The cache holds `body` under the slot, read at the clock's time. */
  async function seed(r: ReturnType<typeof rig>, body: unknown, query: Record<string, string> = { all: '1' }, slot = opts.slot) {
    const pending = r.cache.fresh(HUB, CHATS, query, valid, { ...opts, slot })
    await flush()
    r.reads.at(-1)!.answer(r.ok(body))
    return pending
  }

  it('answers a copy under 15 s old without reading', async () => {
    const r = rig()
    const first = await seed(r, reply(1))
    expect(first).toEqual({ state: 'live', body: reply(1), readAt: T, query: { all: '1' } })
    r.clock.now = T + 14_999
    const second = await r.cache.fresh(HUB, CHATS, { all: '1' }, valid, opts)
    expect(second).toEqual({ state: 'live', body: reply(1), readAt: T, query: { all: '1' } })
    expect(r.reads).toHaveLength(1)
  })

  it('reads again from 15 s and waits for it', async () => {
    const r = rig()
    await seed(r, reply(1))
    r.clock.now = T + 15_000
    const again = r.cache.fresh(HUB, CHATS, { all: '1' }, valid, opts)
    expect(await settled(again)).toBe(false)
    expect(r.reads).toHaveLength(2)
    expect(r.reads[1]!.request).toEqual({ route: CHATS, query: { all: '1' } })
    r.reads[1]!.answer(r.ok(reply(2)))
    expect(await again).toEqual({ state: 'live', body: reply(2), readAt: T + 15_000, query: { all: '1' } })
  })

  it('falls back to the old copy when a fresh read fails or outlasts its wait', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const r = rig()
      await seed(r, reply(1))
      r.clock.now = T + 15_000
      const failing = r.cache.fresh(HUB, CHATS, { all: '1' }, valid, opts)
      await flush()
      r.reads[1]!.answer({ ok: false, reason: 'unreadable' })
      expect(await failing).toEqual({ state: 'live', body: reply(1), readAt: T, query: { all: '1' } })
      // an invalid body is no better than a failure
      r.clock.now = T + 30_000
      const invalid = r.cache.fresh(HUB, CHATS, { all: '1' }, valid, opts)
      await flush()
      r.reads[2]!.answer(r.ok({ ok: false }))
      expect((await invalid).body).toEqual(reply(1))
      // a read that outlasts its wait
      r.clock.now = T + 45_000
      const slow = r.cache.fresh(HUB, CHATS, { all: '1' }, valid, opts)
      await flush()
      await vi.advanceTimersByTimeAsync(10_999)
      expect(await settled(slow)).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(await slow).toEqual({ state: 'live', body: reply(1), readAt: T, query: { all: '1' } })
      // with no copy at all
      const bare = rig()
      const none = bare.cache.fresh(HUB, CHATS, { all: '1' }, valid, opts)
      await flush()
      bare.reads[0]!.answer({ ok: false, reason: 'unreadable' })
      expect(await none).toEqual({ state: 'missing', body: null, readAt: null, query: null })
      const held = bare.cache.fresh(HUB, CHATS, { all: '1' }, valid, opts)
      await flush()
      await vi.advanceTimersByTimeAsync(11_000)
      expect(await held).toEqual({ state: 'missing', body: null, readAt: null, query: null })
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps one copy per slot', async () => {
    const r = rig()
    await seed(r, reply(1), { range: '24h' }, 'range=24h')
    await seed(r, reply(2), {}, '')
    expect(r.reads).toHaveLength(2)
    const third = await r.cache.fresh(HUB, CHATS, { range: '24h' }, valid, { ...opts, slot: 'range=24h' })
    expect(third.body).toEqual(reply(1))
    expect(r.reads).toHaveLength(2)
  })

  it('keeps the query each copy was read with', async () => {
    const r = rig()
    await seed(r, reply(1), { range: '24h', end_ms: 'A' }, 'range=24h')
    r.clock.now = T + 5_000
    const reused = await r.cache.fresh(HUB, CHATS, { range: '24h', end_ms: 'B' }, valid, { ...opts, slot: 'range=24h' })
    expect(reused.query).toEqual({ range: '24h', end_ms: 'A' })
    expect(r.reads).toHaveLength(1)
  })

  it('joins a read already running for the slot', async () => {
    const r = rig()
    const one = r.cache.fresh(HUB, CHATS, { all: '1' }, valid, opts)
    const two = r.cache.fresh(HUB, CHATS, { all: '1' }, valid, opts)
    await flush()
    expect(r.reads).toHaveLength(1)
    r.reads[0]!.answer(r.ok(reply(1)))
    expect((await one).body).toEqual(reply(1))
    expect((await two).body).toEqual(reply(1))
  })

  it('drops fresh copies when the Mac restarts, and when its records are gone', async () => {
    const r = rig()
    await seed(r, reply(1))
    // the restarted hub answers another list: the chats copy goes with every other copy
    await hold(r, ITEMS, { n: 1 }, null, 'boot-1')
    await r.cache.half(HUB, ITEMS, {}, any)
    r.reads.at(-1)!.answer(r.ok({ n: 2 }, null, 'boot-2'))
    await flush()
    const reads = r.reads.length
    const after = r.cache.fresh(HUB, CHATS, { all: '1' }, valid, opts)
    await flush()
    expect(r.reads).toHaveLength(reads + 1)
    r.reads.at(-1)!.answer(r.ok(reply(3), null, 'boot-2'))
    expect((await after).body).toEqual(reply(3))
    // records gone: no copy survives, even when the Mac is back
    r.mac.state = 'offline'
    r.mac.since = new Date(T).toISOString()
    r.clock.now = T + 600_000
    expect(await r.cache.fresh(HUB, CHATS, { all: '1' }, valid, opts)).toEqual({ state: 'missing', body: null, readAt: null, query: null })
    r.mac.state = 'online'
    r.mac.since = null
    const back = r.cache.fresh(HUB, CHATS, { all: '1' }, valid, opts)
    await flush()
    expect(r.reads).toHaveLength(reads + 2)
    r.reads.at(-1)!.answer(r.ok(reply(4), null, 'boot-2'))
    expect((await back).body).toEqual(reply(4))
  })

  it('answers a stale copy without reading while studio is offline', async () => {
    const r = rig()
    await seed(r, reply(1))
    r.mac.state = 'offline'
    r.mac.since = new Date(T).toISOString()
    r.clock.now = T + 60_000
    const reads = r.reads.length
    expect(await r.cache.fresh(HUB, CHATS, { all: '1' }, valid, opts)).toEqual({ state: 'stale', body: reply(1), readAt: T, query: { all: '1' } })
    expect(await r.cache.fresh(HUB, CHATS, { all: '1' }, valid, { ...opts, slot: 'other' })).toEqual({ state: 'missing', body: null, readAt: null, query: null })
    expect(r.reads).toHaveLength(reads)
  })

  it('is not touched by dirty()', async () => {
    const r = rig()
    await seed(r, reply(1))
    r.cache.dirty(HUB)
    r.clock.now = T + 1_000
    expect((await r.cache.fresh(HUB, CHATS, { all: '1' }, valid, opts)).body).toEqual(reply(1))
    expect(r.reads).toHaveLength(1)
  })

  it('is not read again by a dirty() that lands while its read is running', async () => {
    const r = rig()
    const pending = r.cache.fresh(HUB, CHATS, { all: '1' }, valid, opts)
    await flush()
    expect(r.reads).toHaveLength(1)
    r.cache.dirty(HUB)
    r.reads[0]!.answer(r.ok(reply(1)))
    expect((await pending).body).toEqual(reply(1))
    await flush()
    expect(r.reads).toHaveLength(1)
  })
})
