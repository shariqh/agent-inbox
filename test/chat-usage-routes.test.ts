// #693 release 1: the two routes that count tokens, GET /api/chats?usage=1 and GET /api/usage, and the plain
// GET /api/chats, which Resume and the launch controller also read and which never counts.
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs'
import { once } from 'node:events'
import { request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createChatIndex } from '../src/chat-index.js'
import type { ChatIndex } from '../src/chat-index.js'
import { createChatUsage } from '../src/chat-usage.js'
import type { ChatUsageCounter } from '../src/chat-usage.js'
import { openDb } from '../src/store.js'
import { createViewer } from '../src/viewer.js'
import { startLocalViewer } from '../src/viewer-network.js'
import { removeScratchDirs, scratchDir } from './scratch.js'
import { COPILOT_CHAT, copilotChat, opencodeDb } from './usage-tools-fixture.js'

afterEach(() => {
  vi.useRealTimers()
  removeScratchDirs()
})

const A = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
const C = '2a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
const put = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}
const asst = (id: string, u: [number, number, number, number], at = new Date().toISOString()) => JSON.stringify({
  type: 'assistant', timestamp: at, isSidechain: false,
  message: { id, role: 'assistant', model: 'claude-x', content: [{ type: 'text', text: 'SECRET reply' }], usage: { input_tokens: u[0], cache_creation_input_tokens: u[1], cache_read_input_tokens: u[2], output_tokens: u[3] } },
}) + '\n'

function rig() {
  const h = scratchDir('usage-routes-')
  const cwd = join(h, 'garden')
  mkdirSync(cwd)
  put(join(h, '.claude', 'projects', '-garden', `${A}.jsonl`),
    JSON.stringify({ type: 'user', cwd, entrypoint: 'cli', timestamp: new Date().toISOString(), message: { role: 'user', content: 'SECRET prompt' } }) + '\n' +
    asst('msg_A', [10, 2000, 0, 5]) + asst('msg_B', [3, 100, 2010, 40]))
  put(join(h, '.claude', 'projects', '-garden', A, 'subagents', 'agent-x.jsonl'), asst('msg_C', [50, 900, 0, 120]))
  put(join(h, '.copilot', 'session-state', C, 'workspace.yaml'), `id: ${C}\ncwd: ${cwd}\nname: Garden chat\nuser_named: true\nclient_name: github/cli\n`)
  put(join(h, '.copilot', 'session-state', C, 'events.jsonl'), '{}\n')
  const counter = createChatUsage({ home: h })
  let passes = 0
  const chatUsage: ChatUsageCounter = { ...counter, pass: () => { passes++; return counter.pass() } }
  const app = createViewer(openDb(join(scratchDir('usage-db-'), 'inbox.db')), {
    agentHome: h, setupInfoPath: join(h, 'none.json'), chatIndex: createChatIndex({ home: h }), chatUsage,
  })
  return { h, app, counter, passes: () => passes }
}

describe('the usage routes (#693)', () => {
  it('a plain /api/chats never counts: no pass, no transcript byte read by the counter', async () => {
    const { app, counter, passes } = rig()
    for (const url of ['/api/chats', '/api/chats?all=1']) {
      const res = await app.request(url)
      expect(res.status).toBe(200)
      const body = await res.json() as { chats: Array<Record<string, unknown>> }
      // a scratch home is a temp folder, so its chats show with ?all=1 only
      expect(body.chats.length).toBe(url.endsWith('all=1') ? 2 : 0)
      for (const chat of body.chats) expect(chat).not.toHaveProperty('usage')
    }
    expect(passes()).toBe(0)
    expect(counter.work()).toEqual({ passes: 0, filesRead: 0, bytesRead: 0 })
  })

  it('?usage=1 counts once and gives each Claude Code chat its tokens; a Copilot chat with no shutdown yet is pending', async () => {
    const { app, counter } = rig()
    const res = await app.request('/api/chats?all=1&usage=1')
    expect(res.headers.get('cache-control')).toBe('no-store')
    const body = await res.json() as { chats: Array<Record<string, any>> }
    const claude = body.chats.find((c) => c['tool'] === 'claude')!
    const copilot = body.chats.find((c) => c['tool'] === 'copilot')!
    expect(claude['usage']).toMatchObject({ state: 'counted', in: 5073, out: 165, input: 63, cacheWrite: 3000, cacheRead: 2010, subagentsIn: 950, subagentsOut: 120 })
    // #693 release 2: Copilot chats now carry usage; this one's log holds no shutdown, so its tokens come when it ends
    expect(copilot['usage']).toEqual({ state: 'pending' })
    expect(counter.work().passes).toBe(1)
    expect(JSON.stringify(body)).not.toMatch(/SECRET|msg_/)
    expect((await app.request('/api/chats?usage=yes')).status).toBe(400)
    expect((await app.request('/api/chats?usage=0')).status).toBe(400)
  })

  it('/api/usage sums the day windows and says the model servers are off without the mesh', async () => {
    const { app } = rig()
    const res = await app.request('/api/usage')
    expect(res.headers.get('cache-control')).toBe('no-store')
    const body = await res.json() as Record<string, any>
    expect(body['claude']).toMatchObject({ today: { in: 5073, out: 165 }, week: { in: 5073, out: 165 }, chats: 1, counting: false, uncounted: 0 })
    expect(typeof body['claude']['readAt']).toBe('string')
    expect(body['models']).toMatchObject({ on: false })
    expect(JSON.stringify(body)).not.toMatch(/SECRET|msg_|garden/)
  })

  it('stays behind the local boundary: a foreign Host or a hostile Origin is refused before anything is counted', async () => {
    const { app, counter } = rig()
    const server = startLocalViewer(app, 0)
    if (!server.listening) await once(server, 'listening')
    const { port } = server.address() as AddressInfo
    const send = (path: string, headers: Record<string, string>) => new Promise<number>((resolve, reject) => {
      const req = request({ hostname: '127.0.0.1', port, path, headers }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode ?? 0)) })
      req.on('error', reject)
      req.end()
    })
    try {
      for (const path of ['/api/usage', '/api/usage?range=24h', '/api/chats?usage=1']) {
        for (const headers of <Array<Record<string, string>>>[
          { host: `inbox.attacker.example:${port}` },
          { host: `127.0.0.1:${port}`, origin: 'https://attacker.example', 'sec-fetch-site': 'cross-site' },
          { host: `127.0.0.1:${port}`, origin: 'null', 'sec-fetch-site': 'cross-site' },
        ]) expect(await send(path, headers), `${path} ${JSON.stringify(headers)}`).toBe(403)
      }
      expect(counter.work().passes).toBe(0)
      expect(await send('/api/usage', { host: `127.0.0.1:${port}` })).toBe(200)
      expect(counter.work().passes).toBe(1)
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
    }
  })

  it('never holds the list back for a whole pass: a stuck counter answers within the wait, with counting (A4)', async () => {
    const { h } = rig()
    const stuck: ChatUsageCounter = {
      pass: () => new Promise(() => {}),
      chat: () => null,
      summary: () => ({ today: { in: 0, out: 0 }, week: { in: 0, out: 0 }, chats: 0, counting: true, uncounted: 0, readAt: null }),
      work: () => ({ passes: 0, filesRead: 0, bytesRead: 0 }),
      counts: () => { throw new Error('not used') },
      timeline: () => { throw new Error('not used') },
    }
    const app = createViewer(openDb(join(scratchDir('usage-db-'), 'inbox.db')), {
      agentHome: h, setupInfoPath: join(h, 'none.json'), chatIndex: createChatIndex({ home: h }), chatUsage: stuck,
    })
    const t0 = performance.now()
    const body = await (await app.request('/api/chats?all=1&usage=1')).json() as { chats: Array<Record<string, any>> }
    expect(body.chats.find((c) => c['tool'] === 'claude')!['usage']).toEqual({ state: 'counting' })
    expect((await (await app.request('/api/usage')).json() as Record<string, any>)['claude']).toMatchObject({ counting: true })
    expect(performance.now() - t0).toBeLessThan(5000)
  })
})

describe("the timeline on /api/usage (#693, Home's card)", () => {
  it('adds a timeline for each range, with its bucket size and count', async () => {
    const { app } = rig()
    for (const [range, bucketMs, count] of [['24h', 300_000, 288], ['7d', 1_800_000, 336], ['30d', 7_200_000, 360]] as const) {
      const res = await app.request(`/api/usage?range=${range}`)
      expect(res.headers.get('cache-control')).toBe('no-store')
      const body = await res.json() as Record<string, any>
      const t = body['timeline']
      expect(t.bucketMs).toBe(bucketMs)
      expect(t.projects.garden.in.length).toBe(count)
      expect(t.projects.garden.out.length).toBe(count)
      const span = { '24h': 86_400_000, '7d': 604_800_000, '30d': 2_592_000_000 }[range]
      expect(Math.abs(t.startMs + span - Date.now())).toBeLessThan(1000)
    }
  })

  it('lays the window on whole seconds, so a record keeps the bucket its millisecond belongs to (now 123 ms past a second)', async () => {
    const T0 = Date.UTC(2026, 11, 15, 12, 0, 0) + 123
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    const { app, h } = rig()
    const B = 300_000
    const unaligned = T0 - 86_400_000
    const aligned = Math.ceil(T0 / 1000) * 1000 - 86_400_000
    // a record 400 ms after a bucket edge of the window as asked from now, and of the window on whole seconds
    const at = [unaligned + 100 * B + 400, aligned + 100 * B + 400, aligned + 200 * B - 1, aligned + 86_400_000 - 1, aligned + 86_400_000]
    const tokens = [1_000_000, 2_000_000, 4_000_000, 8_000_000, 16_000_000]
    put(join(h, '.claude', 'projects', '-garden', '3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d.jsonl'),
      JSON.stringify({ type: 'user', cwd: join(h, 'garden'), entrypoint: 'cli', timestamp: new Date(T0).toISOString(), message: { role: 'user', content: 'x' } }) + '\n' +
      at.map((ms, i) => asst(`msg_E${i}`, [tokens[i]!, 0, 0, 1], new Date(ms).toISOString())).join(''))
    const t = (await (await app.request('/api/usage?range=24h')).json() as Record<string, any>)['timeline']
    expect(t.startMs % 1000).toBe(0)
    expect(t.projects.garden.in).toHaveLength(288)
    const want = new Array<number>(288).fill(0)
    for (const [ms, n] of [[T0, 5073], ...at.slice(0, 4).map((ms, i) => [ms, tokens[i]!] as const)] as Array<readonly [number, number]>) want[Math.floor((ms - t.startMs) / B)]! += n
    expect(t.projects.garden.in).toEqual(want)
    // the record on the window's end is outside it, as with milliseconds
    expect(t.total.in).toBe(5073 + tokens.slice(0, 4).reduce((a, b) => a + b, 0))
  })

  it("puts the garden chat's tokens under garden, and nothing for the Copilot chat", async () => {
    const { app } = rig()
    const t = (await (await app.request('/api/usage?range=24h')).json() as Record<string, any>)['timeline']
    expect(t.total).toEqual({ in: 5073, out: 165 })
    const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
    expect(sum(t.projects.garden.in)).toBe(5073)
    expect(sum(t.projects.garden.out)).toBe(165)
    const all = await (await app.request('/api/chats?all=1')).json() as { chats: Array<Record<string, any>> }
    const claude = all.chats.filter((c) => c['tool'] === 'claude').map((c) => c['project'])
    expect(claude).toEqual(['garden'])
    expect(Object.keys(t.projects)).toEqual(claude)
  })

  it('answers 400 for any other range, before anything is counted', async () => {
    const { app, passes } = rig()
    for (const range of ['1d', '', '24H', '__proto__']) {
      const res = await app.request(`/api/usage?range=${range}`)
      expect(res.status, range).toBe(400)
      expect(await res.json()).toEqual({ ok: false, error: 'expected ?range=24h, 7d or 30d' })
    }
    expect(passes()).toBe(0)
  })

  it('answers not counted when the counter never answers a timeline, within the wait', async () => {
    const h = scratchDir('usage-routes-')
    const stuck: ChatUsageCounter = {
      pass: () => Promise.resolve({ files: 0, filesRead: 0, bytesRead: 0, ms: 0, longestSliceMs: 0, longestSliceCpuMs: 0, done: true }),
      chat: () => null,
      summary: () => ({ today: { in: 0, out: 0 }, week: { in: 0, out: 0 }, chats: 0, counting: false, uncounted: 0, readAt: null }),
      work: () => ({ passes: 0, filesRead: 0, bytesRead: 0 }),
      counts: () => { throw new Error('not used') },
      timeline: () => new Promise(() => {}),
    }
    const app = createViewer(openDb(join(scratchDir('usage-db-'), 'inbox.db')), {
      agentHome: h, setupInfoPath: join(h, 'none.json'), chatIndex: createChatIndex({ home: h }), chatUsage: stuck, usageTimelineWaitMs: 200,
    })
    const t0 = performance.now()
    const res = await app.request('/api/usage?range=7d')
    expect(res.status).toBe(200)
    const body = await res.json() as Record<string, any>
    expect(body['timeline']).toMatchObject({ bucketMs: 1_800_000, projects: {}, total: { in: 0, out: 0 }, chats: 0, counting: false })
    expect(body['timeline'].uncounted).toBeGreaterThanOrEqual(1)
    expect(Math.abs(body['timeline'].startMs + 604_800_000 - Date.now())).toBeLessThan(5000)
    expect(body['claude']).toBeDefined()
    expect(performance.now() - t0).toBeLessThan(3000)
  })

  describe('the chat index behind the timeline', () => {
    const counted = () => {
      const base = rig()
      let reads = 0
      const real = createChatIndex({ home: base.h })
      const index: ChatIndex = { ...real, read: () => { reads++; return real.read() } }
      const app = createViewer(openDb(join(scratchDir('usage-db-'), 'inbox.db')), {
        agentHome: base.h, setupInfoPath: join(base.h, 'none.json'), chatIndex: index, chatUsage: base.counter,
      })
      return { ...base, app, reads: () => reads }
    }
    const timeline = async (app: ReturnType<typeof counted>['app']) => (await (await app.request('/api/usage?range=24h')).json() as Record<string, any>)['timeline']

    it('scans the chat index once for two polls in a row', async () => {
      const { app, reads } = counted()
      const first = await timeline(app)
      const second = await timeline(app)
      expect(reads()).toBe(1)
      expect(second.projects).toEqual(first.projects)
      expect(Object.keys(first.projects)).toEqual(['garden'])
    })

    it('scans again when a chat folder gains a transcript, and the new chat has its project', async () => {
      const { app, reads, h } = counted()
      await timeline(app)
      const kitchen = join(h, 'kitchen')
      mkdirSync(kitchen)
      const dir = join(h, '.claude', 'projects', '-garden')
      put(join(dir, '3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d.jsonl'),
        JSON.stringify({ type: 'user', cwd: kitchen, entrypoint: 'cli', timestamp: new Date().toISOString(), message: { role: 'user', content: 'x' } }) + '\n' +
        asst('msg_K', [7, 0, 0, 3]))
      const later = new Date(Date.now() + 10_000)
      utimesSync(dir, later, later)
      const t = await timeline(app)
      expect(reads()).toBe(2)
      expect(t.projects.kitchen.in.reduce((a: number, b: number) => a + b, 0)).toBe(7)
    })
  })

  it('keeps the reply without range exactly as it was', async () => {
    const { app } = rig()
    const body = await (await app.request('/api/usage')).json() as Record<string, unknown>
    // #693 release 2 adds Copilot's and OpenCode's day windows; still no timeline without a range
    expect(Object.keys(body).sort()).toEqual(['claude', 'copilot', 'models', 'opencode'])
  })
})

describe('Copilot and OpenCode on the usage routes (#693 release 2)', () => {
  const HOUR = 3_600_000
  function tools() {
    const base = rig()
    const now = Date.now()
    // the rig's Copilot chat C has a log with no shutdown; this one ended two legs, in the garden folder
    const garden = join(base.h, 'garden')
    copilotChat(base.h, COPILOT_CHAT, [[now - 3 * HOUR, 1000, 50], [now - HOUR, 2500, 90]], garden)
    put(join(base.h, '.copilot', 'session-state', COPILOT_CHAT, 'workspace.yaml'), `id: ${COPILOT_CHAT}\ncwd: ${garden}\nname: Beds\nuser_named: true\nclient_name: github/cli\n`)
    // OpenCode ran in the garden folder, a worktree of it named after its origin, and an orchard folder
    const worktree = join(base.h, 'garden-wt')
    mkdirSync(join(worktree, '.git'), { recursive: true })
    writeFileSync(join(worktree, '.git', 'config'), '[remote "origin"]\n\turl = https://example.com/owner/garden.git\n')
    const db = opencodeDb(join(base.h, 'oc', 'opencode.db'), [
      ['ses_a', garden, now - HOUR, 100, 10, 5, 1000], ['ses_b', worktree, now - HOUR, 20, 2], ['ses_c', join(base.h, 'orchard'), now - 2 * HOUR, 7, 1],
    ])
    const counter = createChatUsage({ home: base.h, opencodeDb: db })
    const app = createViewer(openDb(join(scratchDir('usage-db-'), 'inbox.db')), {
      agentHome: base.h, setupInfoPath: join(base.h, 'none.json'), chatIndex: createChatIndex({ home: base.h }), chatUsage: counter,
    })
    return { ...base, app, counter }
  }

  it('gives an ended Copilot chat its total, and a live one "pending" whatever its earlier legs', async () => {
    const { app, h } = tools()
    const usageOf = async () => {
      const body = await (await app.request('/api/chats?all=1&usage=1')).json() as { chats: Array<Record<string, any>> }
      return body.chats.find((c) => c['id'] === COPILOT_CHAT)!['usage']
    }
    expect(await usageOf()).toMatchObject({ state: 'counted', in: 2500, out: 90, cacheRead: 0, input: 2500 })
    writeFileSync(join(h, '.copilot', 'session-state', COPILOT_CHAT, `inuse.${process.pid}.lock`), '')
    expect(await usageOf()).toEqual({ state: 'pending' })
  })

  it('/api/usage gives both tools\' day windows beside Claude Code\'s', async () => {
    const { app } = tools()
    const body = await (await app.request('/api/usage')).json() as Record<string, any>
    expect(body['copilot']).toMatchObject({ week: { in: 2500, out: 90 }, chats: 1, counting: false, uncounted: 0 })
    expect(body['opencode']).toMatchObject({ week: { in: 1127, out: 18 }, chats: 3, counting: false, uncounted: 0 })
    expect(JSON.stringify(body)).not.toMatch(/SECRET|ses_|garden|orchard/)
  })

  it('?range= puts Copilot\'s legs under their chat\'s project and OpenCode\'s folders under theirs, a worktree with its repository', async () => {
    const { app } = tools()
    const t = (await (await app.request('/api/usage?range=24h')).json() as Record<string, any>)['timeline']
    const sum = (a: number[]) => a.reduce((x, y) => x + y, 0)
    expect(Object.keys(t.copilot.projects)).toEqual(['garden'])
    expect(sum(t.copilot.projects.garden.in)).toBe(2500)
    expect(t.copilot).toMatchObject({ total: { in: 2500, out: 90 }, chats: 1, counting: false, uncounted: 0 })
    expect(Object.keys(t.opencode.projects).sort()).toEqual(['garden', 'orchard'])
    expect(sum(t.opencode.projects.garden.in)).toBe(1120)
    expect(sum(t.opencode.projects.garden.out)).toBe(17)
    expect(t.opencode.projects.garden.in).toHaveLength(288)
    expect(JSON.stringify(t)).not.toMatch(/SECRET|ses_|\//)
  })
})

describe('end_ms on /api/usage (#787)', () => {
  const END = Date.parse('2026-12-22T10:00:00.000Z')
  const DAY = 86_400_000
  const CEIL = END + 1000
  function spied() {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.parse('2026-12-22T10:00:00.400Z'))
    const base = rig()
    const timeline = vi.fn((...args: Parameters<ChatUsageCounter['timeline']>) => base.counter.timeline(...args))
    const summary = vi.fn((...args: Parameters<ChatUsageCounter['summary']>) => base.counter.summary(...args))
    const chatUsage: ChatUsageCounter = { ...base.counter, timeline, summary }
    const app = createViewer(openDb(join(scratchDir('usage-db-'), 'inbox.db')), {
      agentHome: base.h, setupInfoPath: join(base.h, 'none.json'), chatIndex: createChatIndex({ home: base.h }), chatUsage,
    })
    return { app, timeline, summary }
  }

  it('ends the window at end_ms', async () => {
    const { app, timeline } = spied()
    const res = await app.request(`/api/usage?range=24h&end_ms=${END}`)
    expect(res.status).toBe(200)
    const body = await res.json() as Record<string, any>
    expect(timeline).toHaveBeenCalledTimes(1)
    expect(timeline.mock.calls[0]!.slice(0, 3)).toEqual([END - DAY, END, 300_000])
    expect(body['timeline'].startMs).toBe(END - DAY)
  })

  it('answers as before without end_ms', async () => {
    const { app, timeline } = spied()
    expect((await app.request('/api/usage?range=24h')).status).toBe(200)
    expect(timeline.mock.calls[0]!.slice(0, 3)).toEqual([CEIL - DAY, CEIL, 300_000])
  })

  it('refuses end_ms without range, before counting', async () => {
    const { app, timeline, summary } = spied()
    const res = await app.request(`/api/usage?end_ms=${END}`)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ ok: false, error: 'expected end_ms with range' })
    expect(summary).not.toHaveBeenCalled()
    expect(timeline).not.toHaveBeenCalled()
  })

  it('refuses end_ms that is not a whole second', async () => {
    const { app, timeline, summary } = spied()
    for (const value of [`${END + 1}`, '-1', 'abc', '1.5e12', '1'.padEnd(16, '0')]) {
      const res = await app.request(`/api/usage?range=24h&end_ms=${value}`)
      expect(res.status, value).toBe(400)
      expect(await res.json(), value).toEqual({ ok: false, error: 'expected end_ms on a whole second within 5 minutes' })
    }
    expect(summary).not.toHaveBeenCalled()
    expect(timeline).not.toHaveBeenCalled()
  })

  it("refuses end_ms more than 5 minutes from this Mac's clock", async () => {
    const { app } = spied()
    for (const [ms, status] of [[END + 300_000, 200], [END - 299_000, 200], [END + 301_000, 400], [END - 301_000, 400]] as const) {
      expect((await app.request(`/api/usage?range=24h&end_ms=${ms}`)).status, `${ms - END}`).toBe(status)
    }
  })
})
