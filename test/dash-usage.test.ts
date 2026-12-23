// #693: when Home's card reads GET /api/usage?range=, and which reply belongs to which range.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { STALL_MS } from '../public/stall.js'
import { COUNTING_EVERY_MS, COUNTING_FOR_MS, REFRESH_EVERY_MS, createDashUsage } from '../public/dash-usage.js'

const body = (counting: boolean, chats = 1) => ({
  timeline: { startMs: 0, bucketMs: 10, projects: { garden: { in: [1, 2], out: [0, 1], uncounted: 0 } }, chats, counting, uncounted: 0 },
})
const ok = (value: unknown) => ({ ok: true, status: 200, json: async () => value })

function rig(initial: string | null = '24h') {
  const urls: string[] = []
  const inits: unknown[] = []
  const times: number[] = []
  const waiting: Array<(reply: unknown) => void> = []
  const failing: Array<(why: unknown) => void> = []
  const base = Date.now()
  const state = { range: initial as string | null, auto: null as null | (() => unknown), changes: 0 }
  const fetch = vi.fn((url: string, init: unknown) => {
    urls.push(url)
    inits.push(init)
    times.push(Date.now() - base)
    if (state.auto) return Promise.resolve(state.auto())
    return new Promise((resolve, reject) => {
      waiting.push(resolve)
      failing.push(reject)
    })
  })
  const usage = createDashUsage({
    fetch,
    now: () => Date.now(),
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimeout: (id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>),
    wanted: () => state.range as '24h' | '7d' | '30d' | null,
    changed: () => { state.changes++ },
  })
  const settle = async (index: number, reply: unknown) => {
    waiting[index]?.(reply)
    await vi.advanceTimersByTimeAsync(0)
  }
  const reject = async (index: number) => {
    failing[index]?.(new Error('offline'))
    await vi.advanceTimersByTimeAsync(0)
  }
  return { usage, state, urls, inits, times, fetch, settle, reject }
}

describe('public/dash-usage.js (#693)', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('says when it reads', () => {
    expect([COUNTING_EVERY_MS, COUNTING_FOR_MS, REFRESH_EVERY_MS]).toEqual([5_000, 120_000, 60_000])
  })

  it('reads once when the card first wants a range, and a repaint reads nothing more', async () => {
    const r = rig()
    r.usage.poke()
    r.usage.poke()
    r.usage.poke()
    expect(r.urls).toEqual(['/api/usage?range=24h'])
    expect(r.inits).toEqual([{ cache: 'no-store', signal: expect.any(AbortSignal) }])
    const before = r.usage.state()
    await r.settle(0, ok(body(false)))
    expect(r.usage.view('24h').timeline?.chats).toBe(1)
    expect(r.usage.view('24h').failed).toBe(false)
    expect(r.usage.state()).toBe(before + 1)
    expect(r.state.changes).toBe(1)
    r.usage.poke()
    expect(r.urls).toHaveLength(1)
  })

  it('reads every 5 s while the reply says counting, for at most 2 minutes, then once a minute', async () => {
    const r = rig()
    r.state.auto = () => ok(body(true))
    r.usage.poke()
    await vi.advanceTimersByTimeAsync(0)
    for (let t = 5_000; t <= 120_000; t += 5_000) await vi.advanceTimersByTimeAsync(5_000)
    expect(r.times).toEqual(Array.from({ length: 25 }, (_, i) => i * 5_000))
    await vi.advanceTimersByTimeAsync(59_999)
    expect(r.times).toHaveLength(25)
    await vi.advanceTimersByTimeAsync(1)
    expect(r.times.at(-1)).toBe(180_000)
    expect(r.times).toHaveLength(26)
  })

  it('reads every 5 s while Copilot\'s or OpenCode\'s part says counting too (#693 release 2)', async () => {
    const r = rig()
    const part = (counting: boolean) => ({ projects: {}, chats: 0, counting, uncounted: 0 })
    r.state.auto = () => ok({ timeline: { ...body(false).timeline, copilot: part(false), opencode: part(true) } })
    r.usage.poke()
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(r.times).toEqual([0, 5_000])
  })

  it('reads once a minute once counting is done', async () => {
    const r = rig()
    r.state.auto = () => ok(body(false))
    r.usage.poke()
    await vi.advanceTimersByTimeAsync(0)
    expect(r.urls).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(59_999)
    expect(r.urls).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(r.urls).toHaveLength(2)
  })

  it('reads nothing while nothing wants it, and the timer stops', async () => {
    const r = rig(null)
    r.usage.poke()
    expect(r.urls).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)

    r.state.range = '24h'
    r.state.auto = () => ok(body(false))
    r.usage.poke()
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(1)
    r.state.range = null
    await vi.advanceTimersByTimeAsync(REFRESH_EVERY_MS)
    expect(r.urls).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps a reply to its own range', async () => {
    const r = rig('24h')
    r.usage.poke()
    r.state.range = '7d'
    r.usage.poke()
    expect(r.urls).toEqual(['/api/usage?range=24h', '/api/usage?range=7d'])
    await r.settle(1, ok(body(false, 7)))
    expect(r.usage.view('7d').timeline?.chats).toBe(7)
    expect(r.usage.view('24h').timeline).toBeNull()
    await r.settle(0, ok(body(false, 2)))
    expect(r.usage.view('24h').timeline?.chats).toBe(2)
    expect(r.usage.view('7d').timeline?.chats).toBe(7)

    const late = rig('24h')
    late.usage.poke()
    late.state.range = '7d'
    late.usage.poke()
    expect(late.usage.view('7d').timeline).toBeNull()
    await late.settle(0, ok(body(false, 2)))
    expect(late.usage.view('7d').timeline).toBeNull()
    expect(late.usage.view('24h').timeline?.chats).toBe(2)
  })

  it('uses a range\'s cached reply when the range comes back within a minute', async () => {
    const r = rig('24h')
    r.state.auto = () => ok(body(false))
    r.usage.poke()
    await vi.advanceTimersByTimeAsync(0)
    r.state.range = '7d'
    r.usage.poke()
    await vi.advanceTimersByTimeAsync(5_000)
    r.state.range = '24h'
    r.usage.poke()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(r.urls).toEqual(['/api/usage?range=24h', '/api/usage?range=7d'])
  })

  it('reset drops replies, timers and a read in flight', async () => {
    const r = rig()
    r.usage.poke()
    r.usage.reset()
    expect(vi.getTimerCount()).toBe(0)
    const before = r.usage.state()
    await r.settle(0, ok(body(false)))
    expect(r.usage.view('24h')).toEqual({ timeline: null, failed: false })
    expect(r.state.changes).toBe(0)
    expect(r.usage.state()).toBe(before)
    r.usage.poke()
    expect(r.urls).toHaveLength(2)
  })

  it('reset after a reply clears it and reads again at once', async () => {
    const r = rig()
    r.state.auto = () => ok(body(false))
    r.usage.poke()
    await vi.advanceTimersByTimeAsync(0)
    expect(r.usage.view('24h').timeline).not.toBeNull()
    r.usage.reset()
    expect(vi.getTimerCount()).toBe(0)
    expect(r.usage.view('24h')).toEqual({ timeline: null, failed: false })
    r.usage.poke()
    expect(r.urls).toHaveLength(2)
  })

  describe('a failed read', () => {
    it.each([
      ['rejects', () => Promise.reject(new Error('offline'))],
      ['answers 500', () => ({ ok: false, status: 500, json: async () => ({}) })],
      ['answers a body nothing can read', () => ok({ timeline: { startMs: 'soon' } })],
      ['answers text that is not JSON', () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('no') } })],
    ])('says failed for its range and is tried again after a minute (%s)', async (_name, answer) => {
      const r = rig()
      r.state.auto = answer as () => unknown
      r.usage.poke()
      await vi.advanceTimersByTimeAsync(0)
      expect(r.usage.view('24h')).toEqual({ timeline: null, failed: true })
      expect(r.state.changes).toBe(1)
      await vi.advanceTimersByTimeAsync(59_999)
      expect(r.urls).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(r.urls).toHaveLength(2)

      r.state.auto = () => ok(body(false))
      await vi.advanceTimersByTimeAsync(60_000)
      expect(r.usage.view('24h').failed).toBe(false)
      expect(r.usage.view('24h').timeline?.chats).toBe(1)
    })

    it('gives up a read that never answers after the stall limit, aborts it and reads again after a minute', async () => {
      const r = rig()
      r.usage.poke()
      await vi.advanceTimersByTimeAsync(STALL_MS - 1)
      expect(r.usage.view('24h')).toEqual({ timeline: null, failed: false })
      const signal = (r.inits[0] as { signal: AbortSignal }).signal
      expect(signal.aborted).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(signal.aborted).toBe(true)
      expect(r.usage.view('24h')).toEqual({ timeline: null, failed: true })
      expect(r.state.changes).toBe(1)
      r.usage.poke()
      expect(r.urls).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(REFRESH_EVERY_MS - 1)
      expect(r.urls).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(r.urls).toHaveLength(2)
      r.state.auto = () => ok(body(false))
      await r.settle(0, ok(body(true, 9)))
      expect(r.usage.view('24h').failed).toBe(true)
    })

    it('gives up a read whose body never arrives', async () => {
      const r = rig()
      r.state.auto = () => ({ ok: true, status: 200, json: () => new Promise(() => {}) })
      r.usage.poke()
      await vi.advanceTimersByTimeAsync(STALL_MS)
      expect(r.usage.view('24h').failed).toBe(true)
    })

    it('leaves no stall timer behind once a read answers', async () => {
      const r = rig()
      r.state.auto = () => ok(body(false))
      r.usage.poke()
      await vi.advanceTimersByTimeAsync(0)
      expect(vi.getTimerCount()).toBe(1)
    })

    it('says failed when fetch throws at once', async () => {
      const r = rig()
      r.fetch.mockImplementationOnce(() => { throw new Error('no network') })
      r.usage.poke()
      await vi.advanceTimersByTimeAsync(0)
      expect(r.usage.view('24h').failed).toBe(true)
    })
  })

  describe('both Macs (#787 All view)', () => {
    const macs = [
      { mac: 'this', added: true, why: null, tokens: { garden: 1_000_000 } },
      { mac: 'ab12cd34', added: false, why: 'update', tokens: null },
    ]

    it('keeps each Mac\'s part of the reply', async () => {
      const r = rig()
      r.state.auto = () => ok({ ...body(false), usage_macs: macs })
      r.usage.poke()
      await vi.advanceTimersByTimeAsync(0)
      const timeline = r.usage.view('24h').timeline as unknown as { macs: unknown; chats: number }
      expect(timeline.macs).toEqual(macs)
      expect(timeline.chats).toBe(1)
    })

    it('keeps no Macs from a reply that names none', async () => {
      const r = rig()
      r.state.auto = () => ok(body(false))
      r.usage.poke()
      await vi.advanceTimersByTimeAsync(0)
      expect((r.usage.view('24h').timeline as unknown as { macs: unknown }).macs).toBeNull()
    })

    it('keeps the Macs null when the reply\'s part is malformed, and the timeline with it', async () => {
      const r = rig()
      r.state.auto = () => ok({ ...body(false), usage_macs: [{ mac: 'studio' }] })
      r.usage.poke()
      await vi.advanceTimersByTimeAsync(0)
      const view = r.usage.view('24h')
      expect(view.failed).toBe(false)
      expect((view.timeline as unknown as { macs: unknown }).macs).toBeNull()
    })
  })
})
