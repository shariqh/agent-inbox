// #693 release 2: Copilot CLI chats' token totals from their session logs (src/copilot-usage.ts). Synthetic logs only,
// in a scratch home: the owner's real ~/.copilot is never read.
import { appendFileSync, mkdirSync, renameSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createCopilotUsage } from '../src/copilot-usage.js'
import type { UsageBudget } from '../src/copilot-usage.js'
import { removeScratchDirs, scratchDir } from './scratch.js'

afterEach(() => removeScratchDirs())

const A = '2a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
const B = '3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
const C = '4a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
const NOW = new Date(2026, 11, 14, 12, 0, 0).getTime()
const HOUR = 3_600_000
const iso = (ms: number) => new Date(ms).toISOString()

const usage = (inputTokens: number, outputTokens: number, cacheReadTokens = 0) => ({ requests: { count: 1, cost: 1 }, usage: { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens: 0 } })
const shutdown = (at: number, inTokens: number, out: number, cacheRead = 0) => JSON.stringify({
  type: 'session.shutdown', id: `s${at}`, parentId: null, timestamp: iso(at),
  data: { shutdownType: 'routine', totalApiDurationMs: 1, sessionStartTime: 0, codeChanges: { filesModified: [], linesAdded: 0, linesRemoved: 0 }, modelMetrics: { 'model-a': usage(inTokens, out, cacheRead) } },
}) + '\n'
const said = (text = 'SECRET prompt', at = NOW - 2 * HOUR) => JSON.stringify({ type: 'user.message', id: 'u', parentId: null, timestamp: iso(at), data: { content: text } }) + '\n'
const compacted = (at: number, success: boolean, envelope: Record<string, unknown> = {}) => JSON.stringify({ type: 'session.compaction_complete', id: `c${at}`, parentId: null, timestamp: iso(at), data: { success, summaryContent: 'SECRET summary', preCompactionTokens: 90_000 }, ...envelope }) + '\n'
const checkpoint = (at: number) => JSON.stringify({ type: 'session.usage_checkpoint', id: 'c', parentId: null, timestamp: iso(at), data: { totalNanoAiu: 5, totalPremiumRequests: 1 } }) + '\n'

const logPath = (h: string, id: string) => join(h, '.copilot', 'session-state', id, 'events.jsonl')
function put(h: string, id: string, text: string): string {
  const path = logPath(h, id)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
  return path
}

function budget(o: { bytes?: number } = {}): UsageBudget {
  const b: UsageBudget = {
    bytes: 0, files: 0,
    out: () => b.bytes >= (o.bytes ?? Infinity),
    yield: async () => {},
    tick: async () => {},
  }
  return b
}
const counter = (h: string, limits: Parameters<typeof createCopilotUsage>[0]['limits'] = {}) => createCopilotUsage({ home: h, limits })
async function full(c: ReturnType<typeof counter>) {
  for (let i = 0; i < 100; i++) if (await c.pass(budget(), NOW)) return
  throw new Error('never done')
}

describe('Copilot token counts (#693 release 2)', () => {
  it('counts a resumed chat once: each leg is its own part, the total is the last cumulative leg', async () => {
    const h = scratchDir('copilot-usage-')
    put(h, A, said() + shutdown(NOW - 3 * HOUR, 1000, 50, 800) + said() + checkpoint(NOW - 2 * HOUR) + shutdown(NOW - HOUR, 2500, 90, 2000))
    const c = counter(h)
    expect(await c.pass(budget(), NOW)).toBe(true)
    expect(c.chat(A)).toEqual({ state: 'counted', readAt: iso(NOW), in: 2500, out: 90, input: 500, cacheWrite: 0, cacheRead: 2000, subagentsIn: 0, subagentsOut: 0 })
    expect(JSON.stringify(c.chat(A))).not.toContain('SECRET')
  })

  it('counts a leg that compacted from its compaction, not from the leg before (its counters were reset)', async () => {
    const h = scratchDir('copilot-usage-')
    put(h, A, said() + shutdown(NOW - 3 * HOUR, 1_000_000, 10_000) + said() + compacted(NOW - 2 * HOUR, true) + checkpoint(NOW - 2 * HOUR) + shutdown(NOW - HOUR, 1_500_000, 15_000))
    put(h, B, said() + shutdown(NOW - 3 * HOUR, 1_000_000, 10_000) + compacted(NOW - 2 * HOUR, false) + shutdown(NOW - HOUR, 1_500_000, 15_000))
    put(h, C, said() + shutdown(NOW - 3 * HOUR, 1_000_000, 10_000) + compacted(NOW - 2 * HOUR, true, { agentId: 'sub-1' }) + shutdown(NOW - HOUR, 1_500_000, 15_000) + compacted(NOW - HOUR / 2, true))
    const c = counter(h, { sliceBytes: 64 })
    await full(c)
    expect(c.chat(A)).toMatchObject({ state: 'counted', in: 2_500_000, out: 25_000 })
    // a failed compaction and a subagent's own one reset nothing: the leg is the difference, as before
    expect(c.chat(B)).toMatchObject({ state: 'counted', in: 1_500_000, out: 15_000 })
    expect(c.chat(C)).toMatchObject({ state: 'counted', in: 1_500_000, out: 15_000 })
    expect(c.summary(NOW)).toMatchObject({ today: { in: 5_500_000, out: 55_000 } })
    expect(JSON.stringify([c.all(), c.summary(NOW)])).not.toContain('SECRET')
  })

  it('takes a compaction on a line too long to parse as none: the leg is the difference, never counted twice', async () => {
    const h = scratchDir('copilot-usage-')
    const long = JSON.stringify({ type: 'session.compaction_complete', id: 'c', parentId: null, timestamp: iso(NOW - 2 * HOUR), data: { success: true, summaryContent: `SECRET ${'z'.repeat(5000)}` } }) + '\n'
    put(h, A, shutdown(NOW - 3 * HOUR, 1_000_000, 10_000) + long + shutdown(NOW - HOUR, 1_500_000, 15_000))
    const c = counter(h, { lineBytes: 4096, sliceBytes: 1024 })
    await full(c)
    expect(c.chat(A)).toMatchObject({ state: 'counted', in: 1_500_000, out: 15_000 })
  })

  it('says pending for a chat with no shutdown yet, and null for one it has not seen', async () => {
    const h = scratchDir('copilot-usage-')
    put(h, A, said() + checkpoint(NOW - HOUR))
    const c = counter(h)
    await full(c)
    expect(c.chat(A)).toEqual({ state: 'pending' })
    expect(c.chat(B)).toBeNull()
  })

  it('says not counted for a shutdown that does not read, and for an overlong line that names one', async () => {
    const h = scratchDir('copilot-usage-')
    put(h, A, said() + '{"type":"session.shutdown","data":{"modelMetrics":{"m":{"usage":{"inputTokens":-4}}}}}\n')
    put(h, B, `{"type":"session.shutdown","data":{"pad":"${'x'.repeat(5000)}"}}\n` + shutdown(NOW - HOUR, 10, 1))
    put(h, C, said(`SECRET ${'y'.repeat(5000)}`) + shutdown(NOW - HOUR, 10, 1))
    const c = counter(h, { lineBytes: 4096, sliceBytes: 1024 })
    await full(c)
    expect(c.chat(A)).toEqual({ state: 'uncounted' })
    expect(c.chat(B)).toEqual({ state: 'uncounted' })
    expect(c.chat(C)).toMatchObject({ state: 'counted', in: 10, out: 1 })
  })

  it('reads only what was appended, and nothing when nothing changed', async () => {
    const h = scratchDir('copilot-usage-')
    const first = said() + shutdown(NOW - 3 * HOUR, 100, 10)
    const path = put(h, A, first)
    const c = counter(h, { sliceBytes: 64 })
    await full(c)
    const before = c.work()
    expect(before.bytesRead).toBe(Buffer.byteLength(first))
    await full(c)
    expect(c.work().bytesRead).toBe(before.bytesRead)
    const more = said() + shutdown(NOW - HOUR, 300, 25)
    appendFileSync(path, more)
    await full(c)
    expect(c.work().bytesRead - before.bytesRead).toBe(Buffer.byteLength(more))
    expect(c.chat(A)).toMatchObject({ state: 'counted', in: 300, out: 25 })
  })

  it('reads a line still being written again once it ends', async () => {
    const h = scratchDir('copilot-usage-')
    const line = shutdown(NOW - HOUR, 100, 10)
    const path = put(h, A, said() + line.slice(0, 40))
    const c = counter(h)
    await full(c)
    expect(c.chat(A)).toEqual({ state: 'pending' })
    appendFileSync(path, line.slice(40))
    await full(c)
    expect(c.chat(A)).toMatchObject({ state: 'counted', in: 100, out: 10 })
  })

  it('counts a file again from zero when it shrank, was replaced, or changed in place', async () => {
    const h = scratchDir('copilot-usage-')
    const path = put(h, A, shutdown(NOW - 2 * HOUR, 100, 10) + shutdown(NOW - HOUR, 200, 20))
    const c = counter(h)
    await full(c)
    expect(c.chat(A)).toMatchObject({ in: 200, out: 20 })
    truncateSync(path, 0)
    appendFileSync(path, shutdown(NOW - HOUR, 7, 1))
    await full(c)
    expect(c.chat(A)).toMatchObject({ in: 7, out: 1 })
    const next = `${path}.new`
    writeFileSync(next, shutdown(NOW - HOUR, 9, 2))
    renameSync(next, path)
    await full(c)
    expect(c.chat(A)).toMatchObject({ in: 9, out: 2 })
    writeFileSync(path, shutdown(NOW - HOUR, 8, 3))
    utimesSync(path, new Date(NOW), new Date(NOW + 5000))
    await full(c)
    expect(c.chat(A)).toMatchObject({ in: 8, out: 3 })
  })

  it('stops at its budget and goes on in the next pass, newest chat first', async () => {
    const h = scratchDir('copilot-usage-')
    const old = put(h, A, said('x'.repeat(4000)) + shutdown(NOW - 5 * HOUR, 1, 1))
    put(h, B, said('x'.repeat(4000)) + shutdown(NOW - HOUR, 2, 2))
    utimesSync(old, new Date(NOW - 5 * HOUR), new Date(NOW - 5 * HOUR))
    const c = counter(h, { sliceBytes: 1024 })
    expect(await c.pass(budget({ bytes: 3000 }), NOW)).toBe(false)
    expect(c.chat(B)).toMatchObject({ state: 'counted', in: 2 })
    expect(c.chat(A)).toEqual({ state: 'counting' })
    await full(c)
    expect(c.chat(A)).toMatchObject({ state: 'counted', in: 1 })
    expect(c.chat(B)).toMatchObject({ state: 'counted', in: 2 })
  })

  it('stops inside one large log at its budget and goes on from there, to the same total', async () => {
    const h = scratchDir('copilot-usage-')
    let text = ''
    for (let leg = 1; leg <= 10; leg++) text += said('x'.repeat(173)).repeat(5) + shutdown(NOW - (11 - leg) * 60_000, leg * 1000, leg * 10)
    const size = Buffer.byteLength(text)
    put(h, A, text)
    const c = counter(h, { sliceBytes: 1024 })
    expect(await c.pass(budget({ bytes: 3000 }), NOW)).toBe(false)
    // the line under way when the budget ran out is read to its end, and no further
    expect(c.work().bytesRead).toBeLessThan(3000 + 2 * 1024)
    expect(c.chat(A)).toEqual({ state: 'counting' })
    let passes = 1
    while (!(await c.pass(budget({ bytes: 3000 }), NOW))) if (++passes > 100) throw new Error('never done')
    expect(passes).toBeGreaterThan(2)
    expect(c.chat(A)).toMatchObject({ state: 'counted', in: 10_000, out: 100 })
    const whole = counter(h, { sliceBytes: 1024 })
    await full(whole)
    expect(c.chat(A)).toEqual(whole.chat(A))
    expect(whole.work().bytesRead).toBe(size)
  })

  it('never follows a link and skips what is not a chat folder', async () => {
    const h = scratchDir('copilot-usage-')
    const real = put(h, A, shutdown(NOW - HOUR, 5, 5))
    mkdirSync(join(h, '.copilot', 'session-state', B), { recursive: true })
    symlinkSync(real, logPath(h, B))
    symlinkSync(join(h, '.copilot', 'session-state', A), join(h, '.copilot', 'session-state', C))
    mkdirSync(join(h, '.copilot', 'session-state', 'pending-session:x'), { recursive: true })
    writeFileSync(join(h, '.copilot', 'session-state', 'pending-session:x', 'events.jsonl'), shutdown(NOW, 1, 1))
    const c = counter(h)
    await full(c)
    expect(c.chat(A)).toMatchObject({ state: 'counted' })
    expect(c.chat(B)).toBeNull()
    expect(c.chat(C)).toBeNull()
    expect(c.counts().files).toBe(1)
  })

  it('is empty without a Copilot folder', async () => {
    const c = counter(scratchDir('copilot-usage-'))
    expect(await c.pass(budget(), NOW)).toBe(true)
    expect(c.summary(NOW)).toMatchObject({ today: { in: 0, out: 0 }, week: { in: 0, out: 0 }, chats: 0, counting: false, uncounted: 0 })
  })

  it('puts each leg\'s part on the day and the bucket its shutdown is in', async () => {
    const h = scratchDir('copilot-usage-')
    const day = 24 * HOUR
    put(h, A, shutdown(NOW - 3 * day, 100, 10) + shutdown(NOW - HOUR, 250, 15))
    put(h, B, shutdown(NOW - 10 * day, 999, 9))
    put(h, C, '{"type":"session.shutdown","data":{}}\n')
    const c = counter(h)
    await full(c)
    expect(c.summary(NOW)).toMatchObject({ today: { in: 150, out: 5 }, week: { in: 250, out: 15 }, chats: 1, counting: false, uncounted: 1, readAt: iso(NOW) })
    const t = c.timeline(NOW - 4 * day, NOW, day, new Map([[A, 'garden'], [B, 'garden'], [C, 'kitchen']]))
    expect(t.projects['garden']).toEqual({ in: [0, 100, 0, 150], out: [0, 10, 0, 5], uncounted: 0 })
    expect(t.projects['kitchen']).toEqual({ in: [0, 0, 0, 0], out: [0, 0, 0, 0], uncounted: 1 })
    expect(t).toMatchObject({ total: { in: 250, out: 15 }, chats: 1, counting: false, uncounted: 1 })
    expect(c.timeline(NOW - 4 * day, NOW, day, new Map()).projects).toEqual({})
  })

  it('says counting in the timeline while a chat in the window is not read yet', async () => {
    const h = scratchDir('copilot-usage-')
    put(h, A, said('x'.repeat(4000)) + shutdown(NOW - HOUR, 1, 1))
    const c = counter(h, { sliceBytes: 1024 })
    await c.pass(budget({ bytes: 0 }), NOW)
    expect(c.timeline(NOW - 2 * HOUR, NOW, HOUR, new Map([[A, 'garden']])).counting).toBe(true)
    expect(c.summary(NOW).counting).toBe(true)
  })

  it('keeps no text: a planted SECRET never comes back in any answer', async () => {
    const h = scratchDir('copilot-usage-')
    put(h, A, said() + shutdown(NOW - HOUR, 10, 2))
    const c = counter(h)
    await full(c)
    const all = JSON.stringify([c.all(), c.summary(NOW), c.timeline(NOW - 2 * HOUR, NOW, HOUR, new Map([[A, 'garden']])), c.counts()])
    expect(all).not.toContain('SECRET')
  })
})
