// #693: the token counter in its own thread, as the viewer runs it. Its totals match the counter's; a thread that
// fails or runs out of memory ends counting for this run ("not counted") and never takes the viewer down.
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createChatUsageThread, USAGE_THREAD_LIMITS } from '../src/chat-usage-thread.js'
import { createChatUsage } from '../src/chat-usage.js'
import type { ChatUsageCounter } from '../src/chat-usage.js'
import { openDb } from '../src/store.js'
import { createViewer } from '../src/viewer.js'
import { buildCorpus } from './usage-corpus.js'
import { removeScratchDirs, scratchDir } from './scratch.js'
import { COPILOT_CHAT, copilotChat, opencodeDb } from './usage-tools-fixture.js'

afterEach(() => removeScratchDirs())

const DAY = 86_400_000
const HOUR = 3_600_000
const fixture = (name: string) => new URL(`./fixtures/usage-thread/${name}`, import.meta.url)
const untilDone = async (c: ChatUsageCounter) => {
  for (let i = 0; i < 100 && !(await c.pass()).done; i++) { /* until every chat is counted */ }
}

describe('the counter thread (#693)', () => {
  it('sends Copilot\'s chats and both tools\' windows and timeline parts across, numbers only (release 2)', async () => {
    const dir = scratchDir('usage-thread-')
    const now = Date.now()
    copilotChat(dir, COPILOT_CHAT, [[now - 2 * HOUR, 400, 40]])
    const db = opencodeDb(join(dir, 'data', 'opencode', 'opencode.db'), [['ses_a', '/w/garden', now - HOUR, 30, 3]])
    const c = createChatUsageThread({ home: dir, opencodeDb: db })
    try {
      await untilDone(c)
      expect(c.copilotChat!(COPILOT_CHAT)).toMatchObject({ state: 'counted', in: 400, out: 40 })
      expect(c.tools!(now).copilot.week).toEqual({ in: 400, out: 40 })
      expect(c.tools!(now).opencode.week).toEqual({ in: 30, out: 3 })
      const t = await c.timeline(now - 3 * HOUR, now, HOUR, new Map(), new Map([[COPILOT_CHAT, 'garden']]))
      expect(t.copilot?.total).toEqual({ in: 400, out: 40 })
      expect(Object.keys(t.opencode?.projects ?? {})).toEqual(['/w/garden'])
    } finally {
      await c.close()
    }
  })

  it('looks for OpenCode\'s database under the home it counts, unless told where', async () => {
    const dir = scratchDir('usage-thread-')
    opencodeDb(join(dir, '.local', 'share', 'opencode', 'opencode.db'), [['ses_a', '/w/garden', Date.now() - HOUR, 30, 3]])
    const c = createChatUsageThread({ home: dir })
    try {
      await untilDone(c)
      expect(c.tools!(Date.now()).opencode.chats).toBe(1)
    } finally {
      await c.close()
    }
  })

  it('counts the corpus in its own thread to the same totals, and sends numbers only', async () => {
    const dir = scratchDir('usage-thread-')
    const expected = buildCorpus(dir, 0.002, Date.now())
    const c = createChatUsageThread({ home: dir, limits: { sliceBytes: 64 * 1024 } })
    try {
      await untilDone(c)
      for (const [id, want] of Object.entries(expected.chats)) expect(c.chat(id), id).toMatchObject({ state: 'counted', ...want })
      expect(c.work().bytesRead).toBe(expected.bytes)
      expect(c.counts().chats).toBe(expected.mainFiles)
      expect(c.summary(Date.now()).counting).toBe(false)
      expect(c.chat('00000000-0000-4000-8000-000000000000')).toBeNull()
    } finally {
      await c.close()
    }
    expect(USAGE_THREAD_LIMITS).toEqual({ maxYoungGenerationSizeMb: 4, maxOldGenerationSizeMb: 128 })
  }, 60_000)

  it("answers a timeline in its own thread with the counter's own buckets", async () => {
    const dir = scratchDir('usage-thread-')
    const now = Date.now()
    const expected = buildCorpus(dir, 0.002, now)
    const projectOf = new Map(Object.keys(expected.chats).map((id) => [id, 'garden'] as const))
    const own = createChatUsage({ home: dir, now: () => now })
    while (!(await own.pass()).done) { /* until every chat is counted */ }
    const c = createChatUsageThread({ home: dir, now: () => now, limits: { sliceBytes: 64 * 1024 } })
    try {
      await untilDone(c)
      const got = await c.timeline(now - 30 * DAY, now, 2 * HOUR, projectOf)
      expect(got).toEqual(await own.timeline(now - 30 * DAY, now, 2 * HOUR, projectOf))
      expect(got.total.in).toBeGreaterThan(0)
      expect(JSON.stringify(got)).not.toMatch(/SECRET|msg_/)
    } finally {
      await c.close()
    }
  }, 60_000)

  it('answers two timelines at once, each its own', async () => {
    const dir = scratchDir('usage-thread-')
    const now = Date.now()
    const expected = buildCorpus(dir, 0.002, now)
    const projectOf = new Map(Object.keys(expected.chats).map((id) => [id, 'garden'] as const))
    const c = createChatUsageThread({ home: dir, now: () => now })
    try {
      await untilDone(c)
      const [hours, days] = await Promise.all([c.timeline(now - 3 * DAY, now, HOUR, projectOf), c.timeline(now - 30 * DAY, now, DAY, projectOf)])
      expect(hours.bucketMs).toBe(3_600_000)
      expect(days.bucketMs).toBe(86_400_000)
      expect(hours.projects.garden?.in).toHaveLength(72)
      expect(days.projects.garden?.in).toHaveLength(30)
    } finally {
      await c.close()
    }
  }, 60_000)

  it('refuses a window the counter would refuse, without starting a thread', async () => {
    const c = createChatUsageThread({ home: scratchDir('usage-thread-') })
    await expect(c.timeline(DAY, 0, HOUR, new Map())).rejects.toThrow(RangeError)
    await expect(c.timeline(0, 2000 * HOUR, HOUR, new Map())).rejects.toThrow(RangeError)
    expect(c.work().passes).toBe(0)
  })

  it('shares one pass between two callers', async () => {
    const c = createChatUsageThread({ home: scratchDir('usage-thread-') })
    try {
      const [a, b] = [c.pass(), c.pass()]
      expect(a).toBe(b)
      await a
      expect(c.work().passes).toBe(1)
    } finally {
      await c.close()
    }
  }, 30_000)

  it('closing the thread settles a timeline and a pass still waiting, as not counted', async () => {
    const c = createChatUsageThread({ home: scratchDir('usage-thread-'), entry: fixture('silent.mjs') })
    const timeline = c.timeline(0, DAY, HOUR, new Map())
    const pass = c.pass()
    await new Promise((done) => setTimeout(done, 100))
    await c.close()
    const got = await Promise.race([timeline, new Promise<null>((done) => setTimeout(() => done(null), 5000))])
    expect(got).toMatchObject({ startMs: 0, bucketMs: HOUR, projects: {}, chats: 0, counting: false })
    expect(got!.uncounted).toBeGreaterThanOrEqual(1)
    const stats = await Promise.race([pass, new Promise<null>((done) => setTimeout(() => done(null), 5000))])
    expect(stats).toMatchObject({ done: true, bytesRead: 0 })
  }, 30_000)

  for (const [name, entry, resourceLimits] of [
    ['fails', 'throws.mjs', undefined],
    ['runs out of memory', 'out-of-memory.mjs', { maxYoungGenerationSizeMb: 2, maxOldGenerationSizeMb: 16 }],
  ] as const) {
    it(`a thread that ${name} makes every chat and the panel "not counted", for this run, and the viewer answers on`, async () => {
      const c = createChatUsageThread({ home: scratchDir('usage-thread-'), entry: fixture(entry), ...(resourceLimits ? { resourceLimits } : {}) })
      expect(await c.pass()).toMatchObject({ done: true, bytesRead: 0 })
      expect(c.chat('anything')).toEqual({ state: 'uncounted' })
      const { uncounted, ...failed } = await c.timeline(0, DAY, HOUR, new Map())
      expect(failed).toEqual({ startMs: 0, bucketMs: HOUR, projects: {}, total: { in: 0, out: 0 }, chats: 0, counting: false })
      expect(uncounted).toBeGreaterThanOrEqual(1)
      expect(c.summary(Date.now())).toMatchObject({ counting: false, uncounted: 1, today: { in: 0, out: 0 } })
      for (const ask of [(t: ChatUsageCounter) => t.timeline(0, DAY, HOUR, new Map()), (t: ChatUsageCounter) => Promise.all([t.pass(), t.timeline(0, DAY, HOUR, new Map())]).then(([, got]) => got)]) {
        // a timeline already waiting when the thread fails gets the failed answer, not silence
        const waiting = createChatUsageThread({ home: scratchDir('usage-thread-'), entry: fixture(entry), ...(resourceLimits ? { resourceLimits } : {}) })
        try {
          const { uncounted: n, ...got } = await ask(waiting)
          expect(got).toEqual({ startMs: 0, bucketMs: HOUR, projects: {}, total: { in: 0, out: 0 }, chats: 0, counting: false })
          expect(n).toBeGreaterThanOrEqual(1)
        } finally {
          await waiting.close()
        }
      }
      // no thread starts again this run
      expect(await c.pass()).toMatchObject({ done: true, bytesRead: 0 })
      const app = createViewer(openDb(join(scratchDir('usage-db-'), 'inbox.db')), { agentHome: scratchDir('usage-home-'), setupInfoPath: '/nonexistent', chatUsage: c })
      const res = await app.request('/api/usage')
      expect(res.status).toBe(200)
      expect((await res.json() as { claude: Record<string, unknown> }).claude).toMatchObject({ uncounted: 1, counting: false })
      expect((await app.request('/api/version')).status).toBe(200)
      await c.close()
    }, 60_000)
  }
})
