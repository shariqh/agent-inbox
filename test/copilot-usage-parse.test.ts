// #693 release 2: the pure rules for a Copilot CLI session log's token totals (src/chat-parse.ts). Copilot writes its
// totals only in `session.shutdown` (per-turn `assistant.usage` is never persisted), once per resume leg.
import { describe, expect, it } from 'vitest'
import { copilotCompacted, copilotLegDeltas, copilotShutdownRecord } from '../src/chat-parse.js'
import type { CopilotLeg } from '../src/chat-parse.js'

const AT = '2026-12-15T10:00:00.000Z'
const usage = (inputTokens: number, outputTokens: number, cacheReadTokens = 0, cacheWriteTokens = 0, reasoningTokens = 0) => ({
  requests: { count: 3, cost: 1 }, totalNanoAiu: 12, usage: { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens },
})
const details = (input: number, output: number, cacheRead = 0, cacheWrite = 0) => ({
  requests: { count: 1 }, tokenDetails: { input: { tokenCount: input }, output: { tokenCount: output }, cache_read: { tokenCount: cacheRead }, cache_write: { tokenCount: cacheWrite } },
})
const shutdown = (data: Record<string, unknown>, envelope: Record<string, unknown> = {}) => JSON.stringify({
  type: 'session.shutdown', id: 'e1', parentId: null, timestamp: AT,
  data: { shutdownType: 'routine', totalApiDurationMs: 1, sessionStartTime: 0, codeChanges: { filesModified: ['/SECRET/path.ts'], linesAdded: 1, linesRemoved: 0 }, currentModel: 'model-a', conversationTokens: 999, ...data },
  ...envelope,
})
const leg = (o: Partial<CopilotLeg>): CopilotLeg => ({ atMs: null, in: 0, out: 0, cacheRead: 0, cacheWrite: 0, subagentsIn: 0, subagentsOut: 0, ...o })

describe('copilotShutdownRecord (#693 release 2)', () => {
  it('sums the top-level modelMetrics: input already holds the cache reads and writes', () => {
    const r = copilotShutdownRecord(shutdown({ modelMetrics: { 'model-a': usage(1000, 50, 800, 100, 7), 'model-b': usage(200, 10) } }))
    expect(r).toEqual(leg({ atMs: Date.parse(AT), in: 1200, out: 60, cacheRead: 800, cacheWrite: 100 }))
    expect(JSON.stringify(r)).not.toContain('SECRET')
  })

  it('adds the cache to an input figure smaller than the cache (an input that left it out)', () => {
    expect(copilotShutdownRecord(shutdown({ modelMetrics: { m: usage(10, 5, 800, 100) } }))).toMatchObject({ in: 910, cacheRead: 800, cacheWrite: 100 })
  })

  it('reads the tokenDetails shape, where input, cache_read and cache_write are apart', () => {
    expect(copilotShutdownRecord(shutdown({ modelMetrics: { m: details(30, 9, 500, 70) } }))).toMatchObject({ in: 600, out: 9, cacheRead: 500, cacheWrite: 70 })
  })

  it('prefers usage when a model has both shapes', () => {
    expect(copilotShutdownRecord(shutdown({ modelMetrics: { m: { ...details(30, 9, 500, 70), ...usage(600, 9, 500, 70) } } }))).toMatchObject({ in: 600, out: 9 })
  })

  it('counts top-level modelMetrics only, never agentMetrics or accountingSnapshot on top, and takes subagents from agentMetrics', () => {
    const r = copilotShutdownRecord(shutdown({
      modelMetrics: { m: usage(1500, 80, 1000, 0) },
      agentMetrics: { main: { modelMetrics: { m: usage(1000, 50, 700, 0) } }, 'helper-9f2c': { modelMetrics: { m: usage(500, 30, 300, 0) } } },
      accountingSnapshot: { modelMetrics: { m: usage(1500, 80, 1000, 0) }, agentMetrics: { main: { modelMetrics: { m: usage(1000, 50, 700, 0) } } } },
    }))
    expect(r).toMatchObject({ in: 1500, out: 80, subagentsIn: 500, subagentsOut: 30 })
  })

  it('counts a shutdown with no models as a leg of nothing', () => {
    expect(copilotShutdownRecord(shutdown({ modelMetrics: {} }))).toEqual(leg({ atMs: Date.parse(AT) }))
  })

  it('is null for a line that is not the session\'s own shutdown', () => {
    for (const line of [
      JSON.stringify({ type: 'session.usage_checkpoint', timestamp: AT, data: { totalNanoAiu: 5 } }),
      JSON.stringify({ type: 'user.message', data: { content: 'what does "session.shutdown" mean?' } }),
      shutdown({ modelMetrics: { m: usage(1, 1) } }, { agentId: 'sub-1' }),
      shutdown({ modelMetrics: { m: usage(1, 1) } }, { checkpoint: true }),
      shutdown({ modelMetrics: { m: usage(1, 1) } }, { ephemeral: true }),
      '', 'null', '[]',
    ]) expect(copilotShutdownRecord(line), line).toBeNull()
  })

  it('is bad for a shutdown whose numbers do not read as expected, so its chat is not counted', () => {
    for (const data of [
      {},
      { modelMetrics: null },
      { modelMetrics: { m: { usage: { inputTokens: -1, outputTokens: 1 } } } },
      { modelMetrics: { m: { usage: { inputTokens: 1.5, outputTokens: 1 } } } },
      { modelMetrics: { m: { usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 'x' } } } },
      { modelMetrics: { m: { requests: { count: 1 } } } },
      { modelMetrics: { m: { tokenDetails: { input: { tokenCount: 1 } } } } },
    ]) expect(copilotShutdownRecord(shutdown(data)), JSON.stringify(data)).toBe('bad')
    expect(copilotShutdownRecord('{"type":"session.shutdown","data":{"modelMetr')).toBe('bad')
  })

  it('keeps no time when the timestamp is not one', () => {
    expect(copilotShutdownRecord(shutdown({ modelMetrics: {} }, { timestamp: 'soon' }))).toMatchObject({ atMs: null })
  })
})

describe('copilotLegDeltas (#693 release 2): one shutdown per resume leg', () => {
  it('takes cumulative legs as the difference from the leg before, so a resumed chat counts once', () => {
    const deltas = copilotLegDeltas([
      leg({ atMs: 1, in: 100, out: 10, cacheRead: 80 }),
      leg({ atMs: 2, in: 250, out: 15, cacheRead: 200 }),
      leg({ atMs: 3, in: 250, out: 15, cacheRead: 200 }),
    ])
    expect(deltas).toEqual([
      leg({ atMs: 1, in: 100, out: 10, cacheRead: 80 }),
      leg({ atMs: 2, in: 150, out: 5, cacheRead: 120 }),
      leg({ atMs: 3 }),
    ])
  })

  it('starts again at a leg whose counters went down (a build that counts per leg, or a reset at compaction)', () => {
    const deltas = copilotLegDeltas([leg({ atMs: 1, in: 100, out: 10 }), leg({ atMs: 2, in: 40, out: 20 }), leg({ atMs: 3, in: 60, out: 25 })])
    expect(deltas.map((d) => [d.in, d.out])).toEqual([[100, 10], [40, 20], [20, 5]])
    expect(deltas.reduce((s, d) => s + d.in, 0)).toBe(160)
  })

  it('never gives a negative part', () => {
    const [, second] = copilotLegDeltas([leg({ in: 100, out: 10, cacheRead: 90, subagentsIn: 50 }), leg({ in: 120, out: 12, cacheRead: 80, subagentsIn: 40 })])
    expect(second).toEqual(leg({ in: 20, out: 2, cacheRead: 0, subagentsIn: 0 }))
  })

  it('is empty for no legs', () => {
    expect(copilotLegDeltas([])).toEqual([])
  })

  // codeburn's Copilot notes (docs/providers/copilot.md, read 2026-12-16): a successful in-session compaction resets the
  // rollup counters, so the leg's count starts at its compaction, not at the leg before
  it('takes a leg with a successful compaction whole, and goes on cumulative from it', () => {
    const deltas = copilotLegDeltas([
      leg({ atMs: 1, in: 1_000_000, out: 10_000 }),
      leg({ atMs: 2, in: 1_500_000, out: 15_000, compacted: true }),
      leg({ atMs: 3, in: 1_600_000, out: 16_000 }),
    ])
    expect(deltas.map((d) => [d.in, d.out])).toEqual([[1_000_000, 10_000], [1_500_000, 15_000], [100_000, 1_000]])
    expect(deltas.reduce((s, d) => s + d.in, 0)).toBe(2_600_000)
  })
})

describe('copilotCompacted (#693 release 2)', () => {
  const compaction = (data: Record<string, unknown>, envelope: Record<string, unknown> = {}) => JSON.stringify({
    type: 'session.compaction_complete', id: 'c1', parentId: null, timestamp: AT,
    data: { summaryContent: 'SECRET summary', preCompactionTokens: 90_000, ...data },
    ...envelope,
  })

  it('is true only for the session\'s own compaction that succeeded', () => {
    expect(copilotCompacted(compaction({ success: true }))).toBe(true)
  })

  it('is false for anything else, so a leg is never taken whole on a guess', () => {
    for (const line of [
      compaction({ success: false, error: 'too long' }),
      compaction({}),
      compaction({ success: 'true' }),
      compaction({ success: true }, { agentId: 'sub-1' }),
      compaction({ success: true }, { checkpoint: true }),
      compaction({ success: true }, { ephemeral: true }),
      JSON.stringify({ type: 'session.compaction_start', data: {} }),
      JSON.stringify({ type: 'user.message', data: { content: '"session.compaction_complete" with "success":true' } }),
      shutdown({ modelMetrics: {} }),
      '{"type":"session.compaction_complete","data":{"success":tr',
      '', 'null', '[]',
    ]) expect(copilotCompacted(line), line).toBe(false)
  })
})
