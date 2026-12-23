// #787 All view, release 2 PR 4: GET /api/all/usage adds studio's token figures to the laptop's on one window, or says why not.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { allRoutes } from '../src/all-routes.js'
import type { AllMac } from '../src/all-channel.js'
import { ALL_GATE, HUB, fakeChannel, fakeUsage, freshDb, gated, viewerOf } from './all-fixtures.js'
import type { FakeFigures } from './all-fixtures.js'

type Rec = Record<string, any>
const USAGE = 'GET /api/usage'
const LAPTOP: FakeFigures = { projects: { garden: { in: [1, 2], out: [0, 0] } } }
const STUDIO: FakeFigures = { projects: { garden: { in: [10, 20], out: [1, 1] } }, copilot: { projects: { orchard: { in: [5], out: [5] } } } }
const json = async (response: Response | Promise<Response>): Promise<Rec> => (await response).json()
const usageReads = (channel: { reads: string[] }) => channel.reads.filter((route) => route === USAGE).length
const endOf = (clock: { now: number }) => Math.ceil(clock.now / 1000) * 1000

afterEach(() => {
  vi.useRealTimers()
})

const STALLED = { projects: {}, chats: 0, uncounted: 1 }

type Counter = ReturnType<typeof fakeUsage>
/** A laptop counter that answers each ask from the next of `answers` (the last one again after that): a fake per ask. */
function nthUsage(answers: FakeFigures[]): Counter {
  const fakes = answers.map((figures) => fakeUsage(figures))
  const asks: Counter['asks'] = []
  return {
    ...fakes[0]!,
    asks,
    async timeline(startMs, endMs, bucketMs, ...rest) {
      const fake = fakes[Math.min(asks.length, fakes.length - 1)]!
      asks.push({ startMs, endMs, bucketMs })
      return fake.timeline(startMs, endMs, bucketMs, ...rest)
    },
  }
}

function usageApp(opts: { laptop?: FakeFigures; laptopUsage?: Counter; studio?: FakeFigures; studioIgnoresEnd?: boolean; mac?: Partial<AllMac>; hub?: Hono; clock?: { now: number } } = {}) {
  const clock = opts.clock ?? { now: Date.now() }
  const laptopUsage = opts.laptopUsage ?? fakeUsage(opts.laptop ?? LAPTOP)
  const hubUsage = fakeUsage(opts.studio ?? STUDIO, { ignoresEnd: opts.studioIgnoresEnd })
  const hub = opts.hub ?? viewerOf(freshDb('all-hub-'), { chatUsage: hubUsage })
  const channel = fakeChannel(hub, { version: '3.15.0', clock_offset_ms: 0, ...opts.mac })
  const app = viewerOf(freshDb('all-laptop-'), { chatUsage: laptopUsage })
  const locals: string[] = []
  allRoutes(app, { channel, gate: ALL_GATE, local: (path, init) => { locals.push(path); return app.request(path, init) }, now: () => clock.now })
  return { app, channel, hub, clock, laptopUsage, hubUsage, locals }
}

describe('GET /api/all/usage?range=', () => {
  it('adds studio\'s figures on one window', async () => {
    const { app, clock } = usageApp()
    const response = await gated(app, '/api/all/usage?range=24h')
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.timeline.projects.garden.in).toHaveLength(288)
    expect(body.timeline.projects.garden.in.slice(0, 3)).toEqual([11, 22, 0])
    expect(body.timeline.projects.garden.out.slice(0, 3)).toEqual([1, 1, 0])
    expect(body.timeline.copilot.projects.orchard.in[0]).toBe(5)
    expect(body.timeline.startMs).toBe(endOf(clock) - 86_400_000)
    expect(body.usage_macs).toEqual([
      { mac: 'this', added: true, why: null, tokens: { garden: 3 } },
      { mac: HUB, added: true, why: null, tokens: { garden: 32, orchard: 10 } },
    ])
    // the laptop's own body rides along
    expect(body.claude).toBeDefined()
  })

  it('asks studio and the laptop with the same end', async () => {
    const { app, channel, clock, locals, laptopUsage, hubUsage } = usageApp()
    clock.now += 123
    await json(gated(app, '/api/all/usage?range=7d'))
    const end = String(Math.ceil(clock.now / 1000) * 1000)
    expect(channel.paths).toEqual([`/api/usage?range=7d&end_ms=${end}`])
    expect(locals).toEqual([`/api/usage?range=7d&end_ms=${end}`])
    expect(hubUsage.asks.map((ask) => ask.endMs)).toEqual([Number(end)])
    expect(laptopUsage.asks.map((ask) => ask.endMs)).toEqual([Number(end)])
  })

  it('adds a reused studio copy on its own window', async () => {
    const { app, channel, clock, locals, laptopUsage } = usageApp()
    const first = endOf(clock)
    const one = await json(gated(app, '/api/all/usage?range=24h'))
    clock.now += 10_000
    const two = await json(gated(app, '/api/all/usage?range=24h'))
    expect(usageReads(channel)).toBe(1)
    expect(locals.at(-1)).toBe(`/api/usage?range=24h&end_ms=${first}`)
    // the second call counts the laptop on its own end while studio is read, then on the copy's
    expect(laptopUsage.asks.map((ask) => ask.endMs)).toEqual([first, first + 10_000, first])
    expect(two.usage_macs[1]).toMatchObject({ added: true, why: null })
    expect(two.timeline.startMs).toBe(one.timeline.startMs)
    expect(two.timeline.projects.garden.in.slice(0, 2)).toEqual([11, 22])
  })

  it('does not ask a studio below its floor', async () => {
    const { app, channel } = usageApp({ mac: { version: '3.13.1' } })
    const body = await json(gated(app, '/api/all/usage?range=24h'))
    expect(channel.reads).toEqual([])
    expect(body.usage_macs).toEqual([
      { mac: 'this', added: true, why: null, tokens: { garden: 3 } },
      { mac: HUB, added: false, why: 'update', tokens: null },
    ])
    expect(body.timeline.projects.garden.in.slice(0, 2)).toEqual([1, 2])
    expect(body.timeline.copilot).toBeUndefined()
  })

  it('treats a studio that ignored end_ms as below its floor', async () => {
    const { app, channel, laptopUsage, clock } = usageApp({ mac: { version: null }, studioIgnoresEnd: true })
    const body = await json(gated(app, '/api/all/usage?range=24h'))
    expect(usageReads(channel)).toBe(1)
    expect(body.usage_macs[1]).toEqual({ mac: HUB, added: false, why: 'update', tokens: null })
    expect(body.timeline.projects.garden.in.slice(0, 2)).toEqual([1, 2])
    expect(laptopUsage.asks.map((ask) => ask.endMs)).toEqual([endOf(clock)])
  })

  it('does not add studio to a laptop whose own count gave up, and keeps saying it was not counted', async () => {
    const { app, laptopUsage } = usageApp({ laptop: STALLED })
    const body = await json(gated(app, '/api/all/usage?range=24h'))
    expect(laptopUsage.asks).toHaveLength(1)
    expect(body.usage_macs[1]).toEqual({ mac: HUB, added: false, why: 'not_counted', tokens: null })
    expect(body.timeline).toMatchObject({ projects: {}, chats: 0, uncounted: 1 })
    expect(body.timeline.copilot).toBeUndefined()
  })

  it('asks the laptop while studio is still being read, not after', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { app, channel, laptopUsage } = usageApp()
    const release = channel.hang()
    let answered: Response | null = null
    void gated(app, '/api/all/usage?range=24h').then((response) => { answered = response })
    await vi.advanceTimersByTimeAsync(1)
    expect(answered).toBeNull()
    expect(laptopUsage.asks).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(11_000)
    expect(answered).not.toBeNull()
    release()
  })

  it('does not count the laptop again for a reused copy that cannot be added', async () => {
    const gaveUp = new Hono()
    gaveUp.get('/api/usage', (c) => c.json({ claude: { today: {}, week: {}, chats: 0, counting: false, uncounted: 1 }, models: {}, timeline: { startMs: Number(c.req.query('end_ms')) - 86_400_000, bucketMs: 300_000, ...STALLED, total: { in: 0, out: 0 }, counting: false } }))
    const { app, clock, laptopUsage, channel } = usageApp({ hub: gaveUp })
    const first = endOf(clock)
    await json(gated(app, '/api/all/usage?range=24h'))
    clock.now += 10_000
    const two = await json(gated(app, '/api/all/usage?range=24h'))
    expect(usageReads(channel)).toBe(1)
    expect(two.usage_macs[1]).toEqual({ mac: HUB, added: false, why: 'not_counted', tokens: null })
    expect(laptopUsage.asks.map((ask) => ask.endMs)).toEqual([first, endOf(clock)])
  })

  it('counts the laptop on a reused copy\'s end, and returns this window when that copy cannot be added', async () => {
    const laptopUsage = nthUsage([LAPTOP, { projects: { garden: { in: [4, 0], out: [0, 0] } } }, STALLED])
    const { app, clock } = usageApp({ laptopUsage })
    const first = endOf(clock)
    await json(gated(app, '/api/all/usage?range=24h'))
    clock.now += 10_000
    const second = endOf(clock)
    const two = await json(gated(app, '/api/all/usage?range=24h'))
    // this call, then the copy's own end; the copy's count stalled, so the figures are this call's own window
    expect(laptopUsage.asks.map((ask) => ask.endMs)).toEqual([first, second, first])
    expect(two.usage_macs[1]).toEqual({ mac: HUB, added: false, why: 'not_counted', tokens: null })
    expect(two.timeline.startMs).toBe(second - 86_400_000)
    expect(two.timeline.projects.garden.in.slice(0, 2)).toEqual([4, 0])
    expect(two.usage_macs[0]).toEqual({ mac: 'this', added: true, why: null, tokens: { garden: 4 } })
  })

  it('does not count the laptop on a reused copy of a studio that ignored end_ms', async () => {
    const { app, clock, laptopUsage } = usageApp({ mac: { version: null }, studioIgnoresEnd: true })
    const first = endOf(clock)
    await json(gated(app, '/api/all/usage?range=24h'))
    clock.now += 10_000
    const two = await json(gated(app, '/api/all/usage?range=24h'))
    expect(two.usage_macs[1]).toEqual({ mac: HUB, added: false, why: 'update', tokens: null })
    expect(laptopUsage.asks.map((ask) => ask.endMs)).toEqual([first, endOf(clock)])
  })

  it('says not_counted for a studio body the page would not read, and keeps this Mac\'s figures', async () => {
    const odd = new Hono()
    odd.get('/api/usage', async (c) => {
      const real = await usageApp({ studio: STUDIO }).hub.request(c.req.url.replace(/^https?:\/\/[^/]+/, ''))
      const body = await real.json() as Rec
      body.timeline.projects.orchard = { in: [1], out: [1] }
      return c.json(body)
    })
    const { app } = usageApp({ hub: odd })
    const body = await json(gated(app, '/api/all/usage?range=24h'))
    expect(body.usage_macs[1]).toEqual({ mac: HUB, added: false, why: 'not_counted', tokens: null })
    expect(body.timeline.projects.garden.in.slice(0, 2)).toEqual([1, 2])
  })

  it('does not ask when the clocks are near or past 5 minutes apart', async () => {
    for (const offset of [290_001, -290_001, 300_001]) {
      const { app, channel } = usageApp({ mac: { clock_offset_ms: offset } })
      const body = await json(gated(app, '/api/all/usage?range=24h'))
      expect(channel.reads, String(offset)).toEqual([])
      expect(body.usage_macs[1], String(offset)).toEqual({ mac: HUB, added: false, why: 'not_counted', tokens: null })
      expect(body.timeline.projects.garden.in.slice(0, 2)).toEqual([1, 2])
    }
    for (const offset of [289_999, -289_999, 290_000, null]) {
      const { app, channel } = usageApp({ mac: { clock_offset_ms: offset } })
      const body = await json(gated(app, '/api/all/usage?range=24h'))
      expect(usageReads(channel), String(offset)).toBe(1)
      expect(body.usage_macs[1], String(offset)).toMatchObject({ added: true, why: null })
    }
  })

  it('says not_counted for an unreadable body, a read past 11 s and a count that gave up', async () => {
    const unreadable = new Hono()
    unreadable.get('/api/usage', (c) => c.json({ claude: 'no' }))
    const bad = await json(gated(usageApp({ hub: unreadable }).app, '/api/all/usage?range=24h'))
    expect(bad.usage_macs[1]).toEqual({ mac: HUB, added: false, why: 'not_counted', tokens: null })
    expect(bad.timeline.projects.garden.in.slice(0, 2)).toEqual([1, 2])

    const gaveUp = await json(gated(usageApp({ studio: { projects: {}, chats: 0, uncounted: 1 } }).app, '/api/all/usage?range=24h'))
    expect(gaveUp.usage_macs[1]).toEqual({ mac: HUB, added: false, why: 'not_counted', tokens: null })

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const slow = usageApp()
    const release = slow.channel.hang()
    let answered: Response | null = null
    void gated(slow.app, '/api/all/usage?range=24h').then((response) => { answered = response })
    await vi.advanceTimersByTimeAsync(10_999)
    expect(answered).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    expect(answered).not.toBeNull()
    const late = await (answered as unknown as Response).json()
    expect(late.usage_macs[1]).toEqual({ mac: HUB, added: false, why: 'not_counted', tokens: null })
    release()
  })

  it('says away while studio is checking, offline or gone, and asks nothing', async () => {
    const now = Date.now()
    const cases: Array<[string, Partial<AllMac>]> = [
      ['checking', { state: 'checking' }],
      ['offline', { state: 'offline', since: new Date(now).toISOString() }],
      // offline for more than 10 minutes: its records are gone
      ['gone', { state: 'offline', since: new Date(now - 600_001).toISOString() }],
    ]
    for (const [name, mac] of cases) {
      const { app, channel } = usageApp({ mac, clock: { now } })
      const body = await json(gated(app, '/api/all/usage?range=24h'))
      expect(channel.reads, name).toEqual([])
      expect(body.usage_macs[1], name).toEqual({ mac: HUB, added: false, why: 'away', tokens: null })
      expect(body.timeline.projects.garden.in.slice(0, 2), name).toEqual([1, 2])
    }
  })

  it('says not_counted when a copy kept past 5 minutes can no longer be counted on the laptop', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-22T12:00:00.500Z'))
    const { app, channel, clock, locals, laptopUsage } = usageApp({ clock: { now: Date.now() } })
    const first = endOf(clock)
    expect((await json(gated(app, '/api/all/usage?range=24h'))).usage_macs[1].added).toBe(true)
    // studio stops answering; its copy is kept, but its end is now past the laptop's own limit
    const broken = new Hono()
    broken.get('/api/usage', (c) => c.json({ ok: false }, 500))
    channel.set({ hub: broken })
    vi.setSystemTime(Date.now() + 301_000)
    clock.now = Date.now()
    const body = await json(gated(app, '/api/all/usage?range=24h'))
    expect(body.usage_macs[1]).toEqual({ mac: HUB, added: false, why: 'not_counted', tokens: null })
    expect(locals.slice(1)).toEqual([`/api/usage?range=24h&end_ms=${endOf(clock)}`, `/api/usage?range=24h&end_ms=${first}`])
    expect(laptopUsage.asks.at(-1)?.endMs).toBe(endOf(clock))
    expect(body.timeline.projects.garden.in.slice(0, 2)).toEqual([1, 2])
  })

  it('drops an end_ms the page sends', async () => {
    const { app, channel, clock, locals, hubUsage, laptopUsage } = usageApp()
    const response = await gated(app, '/api/all/usage?range=24h&end_ms=1&since_ms=5')
    expect(response.status).toBe(200)
    const end = endOf(clock)
    expect(channel.paths).toEqual([`/api/usage?range=24h&end_ms=${end}`])
    expect(locals).toEqual([`/api/usage?range=24h&end_ms=${end}`])
    expect(hubUsage.asks.map((ask) => ask.endMs)).toEqual([end])
    expect(laptopUsage.asks.map((ask) => ask.endMs)).toEqual([end])
  })

  it('answers a bad range as the laptop route does', async () => {
    const { app, channel } = usageApp()
    for (const path of ['/api/all/usage?range=1h', '/api/all/usage?range=', '/api/all/usage?range=__proto__']) {
      const response = await gated(app, path)
      expect(response.status, path).toBe(400)
      expect(await response.json()).toEqual({ ok: false, error: 'expected ?range=24h, 7d or 30d' })
    }
    expect(channel.reads).toEqual([])
  })

  it('keeps the card\'s and the panel\'s studio copies apart', async () => {
    const { app, channel, clock } = usageApp()
    await json(gated(app, '/api/all/usage?range=24h'))
    clock.now += 1_000
    await json(gated(app, '/api/all/usage'))
    clock.now += 1_000
    await json(gated(app, '/api/all/usage?range=24h'))
    expect(usageReads(channel)).toBe(2)
    expect(channel.paths).toEqual([`/api/usage?range=24h&end_ms=${Math.ceil((clock.now - 2_000) / 1000) * 1000}`, '/api/usage'])
  })

  it('answers no-store and no ETag, and nothing without the gate secret', async () => {
    const { app } = usageApp()
    for (const path of ['/api/all/usage', '/api/all/usage?range=24h']) {
      const response = await gated(app, path, { 'If-None-Match': '*' })
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(response.headers.get('etag')).toBeNull()
      const refused = await app.request(path)
      expect(refused.status).toBe(403)
    }
  })
})

describe('GET /api/all/usage with no range', () => {
  it('answers the panel with studio\'s own body', async () => {
    const { app, hub, channel } = usageApp()
    const body = await json(gated(app, '/api/all/usage'))
    const own = await json(hub.request('/api/usage'))
    const plain = (value: Rec): Rec => ({ ...value, models: { ...value['models'], readAt: null } })
    expect(body.hubs).toHaveLength(1)
    expect(body.hubs[0]).toMatchObject({ mac: HUB, state: 'live', why: null })
    expect(plain(body.hubs[0].body)).toEqual(plain(own))
    expect(body.claude).toBeDefined()
    expect(body.hubs).toBeDefined()
    expect(channel.paths).toEqual(['/api/usage'])

    const old = usageApp({ mac: { version: '3.8.0' } })
    const below = await json(gated(old.app, '/api/all/usage'))
    expect(below.hubs).toEqual([{ mac: HUB, state: 'live', why: 'update', body: null }])
    expect(old.channel.reads).toEqual([])
  })

  it('says not_counted for a body it cannot read, keeps a greyed copy and leaves out a Mac that is gone', async () => {
    const bad = new Hono()
    bad.get('/api/usage', (c) => c.json({ nope: true }))
    const unreadable = await json(gated(usageApp({ hub: bad }).app, '/api/all/usage'))
    expect(unreadable.hubs).toEqual([{ mac: HUB, state: 'live', why: 'not_counted', body: null }])

    const clock = { now: Date.now() }
    const { app, channel } = usageApp({ clock })
    await json(gated(app, '/api/all/usage'))
    channel.set({ state: 'offline', since: new Date(clock.now).toISOString() })
    clock.now += 60_000
    const grey = await json(gated(app, '/api/all/usage'))
    expect(grey.hubs).toMatchObject([{ mac: HUB, state: 'stale', why: null }])
    expect(grey.hubs[0].body.claude).toBeDefined()
    clock.now += 600_000
    expect((await json(gated(app, '/api/all/usage'))).hubs).toEqual([])
  })
})
