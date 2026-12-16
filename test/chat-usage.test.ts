// #693 release 1: the token counter over Claude Code transcripts (src/chat-usage.ts). Synthetic transcripts only.
import { appendFileSync, mkdirSync, renameSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createChatUsage, eachFirstSeen, Recent, TIMELINE_MAX_BUCKETS } from '../src/chat-usage.js'
import type { ChatUsageLimits } from '../src/chat-usage.js'
import { removeScratchDirs, scratchDir } from './scratch.js'
import { COPILOT_CHAT, copilotChat, opencodeDb } from './usage-tools-fixture.js'

afterEach(() => removeScratchDirs())

const S = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
const B = '1a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
const SLUG = '-Users-example-dev-garden'
// local noon, so "today" and "7 days" do not depend on the time zone the test runs in
const NOW = new Date(2026, 11, 14, 12, 0, 0).getTime()
const HOUR = 3_600_000
const iso = (ms: number) => new Date(ms).toISOString()

const asst = (id: string, u: [number, number, number, number], o: { at?: number; block?: string; sidechain?: boolean } = {}) => JSON.stringify({
  parentUuid: null, isSidechain: o.sidechain ?? false, type: 'assistant', timestamp: iso(o.at ?? NOW - HOUR),
  message: {
    id, model: 'claude-x', role: 'assistant', content: [{ type: o.block ?? 'text', text: 'SECRET reply text' }],
    usage: { input_tokens: u[0], cache_creation_input_tokens: u[1], cache_read_input_tokens: u[2], output_tokens: u[3] },
  },
}) + '\n'
const user = (text = 'SECRET prompt', at = NOW - HOUR) => JSON.stringify({ type: 'user', timestamp: iso(at), message: { role: 'user', content: text } }) + '\n'

function put(path: string, text: string): string {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
  return path
}
const main = (h: string, id: string, text: string, slug = SLUG) => put(join(h, '.claude', 'projects', slug, `${id}.jsonl`), text)
const sub = (h: string, id: string, name: string, text: string) => put(join(h, '.claude', 'projects', SLUG, id, 'subagents', `agent-${name}.jsonl`), text)

function counter(h: string, limits: Partial<ChatUsageLimits> = {}) {
  return createChatUsage({ home: h, now: () => NOW, limits })
}
async function full(c: ReturnType<typeof counter>) {
  for (let i = 0; i < 1000; i++) if ((await c.pass()).done) return
  throw new Error('never done')
}

// the design's worked example (docs/superpowers/specs/2026-12-14-token-usage-design.md, "What was confirmed")
function worked(h: string) {
  main(h, S, user() + asst('msg_A', [10, 2000, 0, 5]) + asst('msg_A', [10, 2000, 0, 5], { block: 'tool_use' }) + user() + asst('msg_B', [3, 100, 2010, 40]))
  sub(h, S, 'x', asst('msg_C', [50, 900, 0, 120]))
  main(h, B, asst('msg_A', [10, 2000, 0, 5]) + asst('msg_B', [3, 100, 2010, 40]))
}

describe('chat usage counter (#693)', () => {
  it('counts the design\'s worked example: each id once, subagents in the total and apart', async () => {
    const h = scratchDir('usage-')
    worked(h)
    const c = counter(h)
    const stats = await c.pass()
    expect(stats.done).toBe(true)
    expect(c.chat(S)).toEqual({
      state: 'counted', readAt: iso(NOW), in: 5073, out: 165, input: 63, cacheWrite: 3000, cacheRead: 2010, subagentsIn: 950, subagentsOut: 120,
    })
    // the branch's own total includes the copied history
    expect(c.chat(B)).toMatchObject({ state: 'counted', in: 4123, out: 45, subagentsIn: 0 })
    // across chats each message id counts once
    expect(c.summary(NOW)).toEqual({ today: { in: 5073, out: 165 }, week: { in: 5073, out: 165 }, chats: 2, counting: false, uncounted: 0, readAt: iso(NOW) })
  })

  it('keeps no text and no message id: a SECRET in every record never comes back', async () => {
    const h = scratchDir('usage-')
    worked(h)
    const c = counter(h)
    await c.pass()
    const out = JSON.stringify([c.chat(S), c.chat(B), c.summary(NOW)])
    expect(out).not.toMatch(/SECRET|msg_|claude-x/)
  })

  it('keeps the record with the largest output count for an id (a running count in an early record)', async () => {
    const h = scratchDir('usage-')
    main(h, S, asst('msg_D', [1, 0, 0, 1]) + asst('msg_D', [1, 0, 0, 300]) + asst('msg_D', [1, 0, 0, 2]))
    const c = counter(h)
    await c.pass()
    expect(c.chat(S)).toMatchObject({ in: 1, out: 300 })
    expect(c.summary(NOW).week).toEqual({ in: 1, out: 300 })
  })

  it('counts a subagent record kept in the main file (isSidechain) as a subagent\'s', async () => {
    const h = scratchDir('usage-')
    main(h, S, asst('msg_A', [1, 0, 0, 2]) + asst('msg_Z', [4, 0, 0, 8], { sidechain: true }))
    const c = counter(h)
    await c.pass()
    expect(c.chat(S)).toMatchObject({ in: 5, out: 10, subagentsIn: 4, subagentsOut: 8 })
  })

  it('reads a grown file only from its offset, and nothing when nothing changed', async () => {
    const h = scratchDir('usage-')
    const path = main(h, S, user() + asst('msg_A', [10, 0, 0, 5]))
    const c = counter(h)
    await c.pass()
    const first = c.work().bytesRead
    const again = await c.pass()
    expect(again.bytesRead).toBe(0)
    const more = asst('msg_B', [1, 0, 0, 1])
    appendFileSync(path, more)
    const grown = await c.pass()
    expect(grown.bytesRead).toBe(Buffer.byteLength(more))
    expect(c.work().bytesRead).toBe(first + Buffer.byteLength(more))
    expect(c.chat(S)).toMatchObject({ in: 11, out: 6 })
  })

  it('leaves a line still being written until it ends, then counts it once', async () => {
    const h = scratchDir('usage-')
    const whole = asst('msg_B', [7, 0, 0, 3])
    const path = main(h, S, asst('msg_A', [1, 0, 0, 1]) + whole.slice(0, 40))
    const c = counter(h)
    await c.pass()
    expect(c.chat(S)).toMatchObject({ state: 'counted', in: 1, out: 1 })
    // nothing new: the cut line is not read again
    expect((await c.pass()).bytesRead).toBe(0)
    appendFileSync(path, whole.slice(40))
    await c.pass()
    expect(c.chat(S)).toMatchObject({ in: 8, out: 4 })
  })

  it('counts a file again from zero when it shrank, was replaced, or changed in place at the same size', async () => {
    const h = scratchDir('usage-')
    const path = main(h, S, asst('msg_A', [10, 0, 0, 5]) + asst('msg_B', [1, 0, 0, 1]))
    const c = counter(h)
    await c.pass()
    expect(c.chat(S)).toMatchObject({ in: 11 })
    truncateSync(path, Buffer.byteLength(asst('msg_A', [10, 0, 0, 5])))
    await c.pass()
    expect(c.chat(S)).toMatchObject({ in: 10, out: 5 })

    const other = `${path}.new`
    writeFileSync(other, asst('msg_C', [2, 0, 0, 2]))
    renameSync(other, path)
    await c.pass()
    expect(c.chat(S)).toMatchObject({ in: 2, out: 2 })

    // same size, new numbers, written in place
    writeFileSync(path, asst('msg_C', [3, 0, 0, 2]))
    utimesSync(path, new Date(NOW + 5000), new Date(NOW + 5000))
    await c.pass()
    expect(c.chat(S)).toMatchObject({ in: 3, out: 2 })
  })

  it('fails closed: a record without the expected numbers makes the chat not counted', async () => {
    const h = scratchDir('usage-')
    main(h, S, asst('msg_A', [10, 0, 0, 5]) + JSON.stringify({ type: 'assistant', message: { id: 'msg_B', usage: { input_tokens: 4 } } }) + '\n')
    main(h, B, asst('msg_C', [1, 0, 0, 1]))
    const c = counter(h)
    await c.pass()
    expect(c.chat(S)).toEqual({ state: 'uncounted' })
    expect(c.summary(NOW)).toMatchObject({ week: { in: 1, out: 1 }, chats: 1, uncounted: 1 })
  })

  it('never parses a line past the line cap: an overlong assistant record makes the chat not counted, an overlong user record is passed over', async () => {
    const h = scratchDir('usage-')
    const limits = { lineBytes: 2048, sliceBytes: 300 }
    main(h, S, asst('msg_A', [1, 0, 0, 1]) + user('x'.repeat(10_000)) + asst('msg_B', [2, 0, 0, 2]))
    const longAsst = JSON.stringify({ isSidechain: false, message: { id: 'msg_L', content: [{ type: 'text', text: 'y'.repeat(10_000) }], usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } }, type: 'assistant', uuid: 'u' }) + '\n'
    main(h, B, asst('msg_C', [1, 0, 0, 1]) + longAsst + asst('msg_D', [1, 0, 0, 1]))
    const c = counter(h, limits)
    await full(c)
    expect(c.chat(S)).toMatchObject({ state: 'counted', in: 3, out: 3 })
    expect(c.chat(B)).toEqual({ state: 'uncounted' })
  })

  it('reads a long assistant record (megabytes of text and tool input) by its numbers alone', async () => {
    const h = scratchDir('usage-')
    const text = 'code \\" with \\\\ escapes "quoted" é '.repeat(20_000)
    const long = JSON.stringify({
      isSidechain: false, type: 'assistant', timestamp: new Date(NOW - HOUR).toISOString(),
      message: { id: 'msg_L', content: [{ type: 'text', text }, { type: 'tool_use', input: { content: text, nested: { usage: { input_tokens: 999 } } } }], usage: { input_tokens: 7, cache_creation_input_tokens: 1, cache_read_input_tokens: 2, output_tokens: 30 } },
    }) + '\n'
    expect(long.length).toBeGreaterThan(64 * 1024)
    main(h, S, long + asst('msg_B', [1, 0, 0, 1]))
    const c = counter(h, { sliceBytes: 4096 })
    await full(c)
    expect(c.chat(S)).toMatchObject({ state: 'counted', in: 11, out: 31 })
    // an unterminated string in a long assistant line is not counted, as a short one would be
    main(h, B, long.slice(0, 70_000) + '\n' + asst('msg_C', [1, 0, 0, 1]))
    await full(c)
    expect(c.chat(B)).toEqual({ state: 'uncounted' })
  })

  it('gives the same totals whatever the slice size, so lines split across reads count once', async () => {
    const h = scratchDir('usage-')
    worked(h)
    for (const sliceBytes of [7, 64, 333]) {
      const c = counter(h, { sliceBytes })
      await full(c)
      expect(c.chat(S), String(sliceBytes)).toMatchObject({ in: 5073, out: 165, subagentsIn: 950, subagentsOut: 120 })
      expect(c.chat(B)).toMatchObject({ in: 4123, out: 45 })
    }
  })

  it('stops a pass at its byte cap: the rest says counting until a later pass, newest chat first', async () => {
    const h = scratchDir('usage-')
    const older = main(h, B, asst('msg_X', [1, 0, 0, 1]).repeat(1) + user('z'.repeat(4000)))
    utimesSync(older, new Date(NOW - 10 * HOUR), new Date(NOW - 10 * HOUR))
    main(h, S, asst('msg_A', [10, 0, 0, 5]) + user('z'.repeat(4000)))
    const c = counter(h, { passBytes: 3000, sliceBytes: 1000 })
    const first = await c.pass()
    expect(first.done).toBe(false)
    // the line under way when the cap was reached is read to its end, and the older chat waits
    expect(first.bytesRead).toBe(Buffer.byteLength(asst('msg_A', [10, 0, 0, 5]) + user('z'.repeat(4000))))
    expect(c.chat(B)).toEqual({ state: 'counting' })
    expect(c.summary(NOW).counting).toBe(true)
    await full(c)
    expect(c.chat(S)).toMatchObject({ state: 'counted', in: 10 })
    expect(c.chat(B)).toMatchObject({ state: 'counted', in: 1 })
    expect(c.summary(NOW).counting).toBe(false)
  })

  it('stops inside one large transcript at its byte cap and goes on from there, to the same total', async () => {
    const h = scratchDir('usage-')
    let text = ''
    for (let i = 0; i < 30; i++) text += user('y'.repeat(211)) + asst(`msg_${i}`, [i + 1, 2, 3, 4])
    main(h, S, text)
    const c = counter(h, { passBytes: 3000, sliceBytes: 1000 })
    const first = await c.pass()
    expect(first.done).toBe(false)
    // the line under way when the cap was reached is read to its end, and no further
    expect(first.bytesRead).toBeLessThan(3000 + 2 * 1000)
    expect(c.chat(S)).toEqual({ state: 'counting' })
    let passes = 1
    while (!(await c.pass()).done) if (++passes > 100) throw new Error('never done')
    expect(passes).toBeGreaterThan(2)
    const whole = counter(h)
    await full(whole)
    expect(c.chat(S)).toEqual(whole.chat(S))
    expect(c.chat(S)).toMatchObject({ state: 'counted', in: 465 + 150, out: 120 })
  })

  it('yields to the event loop between slices', async () => {
    const h = scratchDir('usage-')
    main(h, S, (asst('msg_A', [1, 0, 0, 1]) + user('w'.repeat(500))).repeat(20))
    const c = counter(h, { sliceBytes: 256 })
    let ran = 0
    const tick = () => { ran++; if (ran < 1000) setImmediate(tick) }
    setImmediate(tick)
    const stats = await c.pass()
    expect(stats.done).toBe(true)
    expect(ran).toBeGreaterThan(5)
  })

  it('joins a pass already running', async () => {
    const h = scratchDir('usage-')
    worked(h)
    const c = counter(h)
    const [a, b] = await Promise.all([c.pass(), c.pass()])
    expect(a).toBe(b)
    expect(c.work().passes).toBe(1)
  })

  it('reads no link, no subagent folder without its chat, and nothing outside agent-<id>.jsonl', async () => {
    const h = scratchDir('usage-')
    const real = put(join(h, 'elsewhere', 'real.jsonl'), asst('msg_A', [100, 0, 0, 100]))
    mkdirSync(join(h, '.claude', 'projects', SLUG), { recursive: true })
    symlinkSync(real, join(h, '.claude', 'projects', SLUG, `${S}.jsonl`))
    // a dead subagents folder: its chat's transcript is gone
    sub(h, B, 'x', asst('msg_B', [100, 0, 0, 100]))
    const third = '2a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
    main(h, third, asst('msg_C', [1, 0, 0, 1]))
    sub(h, third, 'y', asst('msg_D', [1, 0, 0, 1]))
    put(join(h, '.claude', 'projects', SLUG, third, 'subagents', 'notes.jsonl'), asst('msg_E', [100, 0, 0, 100]))
    put(join(h, '.claude', 'projects', SLUG, third, 'other', 'agent-z.jsonl'), asst('msg_F', [100, 0, 0, 100]))
    const c = counter(h)
    await c.pass()
    expect(c.chat(S)).toBeNull()
    expect(c.chat(B)).toBeNull()
    expect(c.chat(third)).toMatchObject({ in: 2, out: 2, subagentsIn: 1 })
  })

  it('sums today and the last 7 days by each record\'s time, and drops a chat Claude Code deleted', async () => {
    const h = scratchDir('usage-')
    const path = main(h, S, asst('msg_A', [1, 0, 0, 1], { at: NOW - HOUR }) + asst('msg_B', [10, 0, 0, 10], { at: NOW - 3 * 24 * HOUR }) + asst('msg_C', [100, 0, 0, 100], { at: NOW - 10 * 24 * HOUR }))
    const c = counter(h)
    await c.pass()
    expect(c.chat(S)).toMatchObject({ in: 111, out: 111 })
    expect(c.summary(NOW)).toMatchObject({ today: { in: 1, out: 1 }, week: { in: 11, out: 11 }, chats: 1 })
    renameSync(path, join(h, 'gone.jsonl'))
    await c.pass()
    expect(c.chat(S)).toBeNull()
    expect(c.summary(NOW)).toMatchObject({ week: { in: 0, out: 0 }, chats: 0 })
  })

  it('reads nothing at all until a pass is asked for', () => {
    const h = scratchDir('usage-')
    worked(h)
    const c = counter(h)
    expect(c.chat(S)).toBeNull()
    expect(c.work()).toEqual({ passes: 0, filesRead: 0, bytesRead: 0 })
  })

  it('keeps at most maxIds message ids across chats: the chats past it are not counted (B)', async () => {
    const h = scratchDir('usage-')
    main(h, S, asst('msg_1', [1, 0, 0, 1]) + asst('msg_2', [1, 0, 0, 1]), SLUG)
    utimesSync(join(h, '.claude', 'projects', SLUG, `${S}.jsonl`), new Date(NOW), new Date(NOW))
    main(h, B, asst('msg_3', [1, 0, 0, 1]) + asst('msg_4', [1, 0, 0, 1]))
    utimesSync(join(h, '.claude', 'projects', SLUG, `${B}.jsonl`), new Date(NOW - HOUR), new Date(NOW - HOUR))
    const c = counter(h, { maxIds: 3 })
    await full(c)
    expect(c.chat(S)).toMatchObject({ state: 'counted', in: 2 })
    expect(c.chat(B)).toEqual({ state: 'uncounted' })
    expect(c.summary(NOW).uncounted).toBe(1)
  })

  it('past a listing cap keeps the newest transcripts and counts the rest as not counted; a chat whose subagent files were cut is not counted (C)', async () => {
    const h = scratchDir('usage-')
    main(h, S, asst('msg_1', [1, 0, 0, 1]))
    main(h, B, asst('msg_2', [1, 0, 0, 1]))
    utimesSync(join(h, '.claude', 'projects', SLUG, `${S}.jsonl`), new Date(NOW - HOUR), new Date(NOW - HOUR))
    const c = counter(h, { claudeFiles: 1 })
    await full(c)
    expect(c.chat(B)).toMatchObject({ state: 'counted' })
    expect(c.chat(S)).toBeNull()
    expect(c.summary(NOW).uncounted).toBe(1)
    expect(c.counts().uncounted).toBe(1)
    sub(h, B, 'a', asst('msg_3', [1, 0, 0, 1]))
    sub(h, B, 'b', asst('msg_4', [1, 0, 0, 1]))
    const d = counter(h, { claudeFiles: 1, subagentFiles: 1 })
    await full(d)
    expect(d.chat(B)).toEqual({ state: 'uncounted' })
  })

  it('rejects a token count of 2^32 - 1 or more: the chat is not counted (D2)', async () => {
    const h = scratchDir('usage-')
    main(h, S, asst('msg_1', [0xffffffff, 0, 0, 1]))
    const c = counter(h)
    await full(c)
    expect(c.chat(S)).toEqual({ state: 'uncounted' })
  })

  it('counts a chat id in two project folders from one path, so a later pass reads nothing again (D3)', async () => {
    const h = scratchDir('usage-')
    main(h, S, asst('msg_1', [1, 0, 0, 1]))
    main(h, S, asst('msg_1', [1, 0, 0, 1]), '-Users-example-dev-other')
    const c = counter(h)
    await full(c)
    expect(c.chat(S)).toMatchObject({ state: 'counted', in: 1 })
    const before = c.work().bytesRead
    await c.pass()
    await c.pass()
    expect(c.work().bytesRead).toBe(before)
  })

  it('lists every project folder, so the newest chat in a late folder is kept at the cap, and an id in two folders is dropped once (C)', async () => {
    const h = scratchDir('usage-')
    const ids = Array.from({ length: 6 }, (_, i) => `${i}a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d`)
    for (const [i, id] of ids.entries()) {
      const slug = `-Users-example-dev-p${i}`
      main(h, id, asst(`msg_${i}`, [1, 0, 0, 1]), slug)
      utimesSync(join(h, '.claude', 'projects', slug, `${id}.jsonl`), new Date(NOW - (10 - i) * HOUR), new Date(NOW - (10 - i) * HOUR))
    }
    // the oldest chat is in a second folder too: one chat, one "not counted"
    main(h, ids[0]!, asst('msg_0', [1, 0, 0, 1]), '-Users-example-dev-zz')
    utimesSync(join(h, '.claude', 'projects', '-Users-example-dev-zz', `${ids[0]}.jsonl`), new Date(NOW - 10 * HOUR), new Date(NOW - 10 * HOUR))
    const c = counter(h, { claudeFiles: 3 })
    await full(c)
    expect(ids.map((id) => c.chat(id)?.state ?? null)).toEqual([null, null, null, 'counted', 'counted', 'counted'])
    expect(c.summary(NOW).uncounted).toBe(3)
  })
})

describe('the timeline (#693, Home\'s card)', () => {
  const MIN = 60_000
  const DAY = 24 * HOUR
  const P = (pairs: Array<[string, string]>) => new Map(pairs)
  const touch = (path: string, at: number) => utimesSync(path, new Date(at), new Date(at))

  it('puts one chat\'s records in their buckets, and each project\'s total is its buckets\' sum', async () => {
    const h = scratchDir('usage-')
    main(h, S, asst('m1', [10, 0, 0, 5], { at: NOW - 2 * HOUR }) + asst('m2', [20, 0, 0, 7], { at: NOW - 2 * HOUR + 4 * MIN }) + asst('m3', [1, 2, 3, 4], { at: NOW - 10 * MIN }))
    const c = counter(h)
    await full(c)
    const t = await c.timeline(NOW - 24 * HOUR, NOW, 5 * MIN, P([[S, 'garden']]))
    expect(t).toMatchObject({ startMs: NOW - 24 * HOUR, bucketMs: 300000, chats: 1, counting: false, uncounted: 0, total: { in: 36, out: 16 } })
    const g = t.projects.garden!
    expect(g.in).toHaveLength(288)
    expect(g.out).toHaveLength(288)
    const first = (22 * HOUR) / (5 * MIN)
    expect(g.in[first]).toBe(30)
    expect(g.out[first]).toBe(12)
    expect(g.in[286]).toBe(6)
    expect(g.out[286]).toBe(4)
    g.in.forEach((v, i) => { if (i !== first && i !== 286) expect(v, `in ${i}`).toBe(0) })
    g.out.forEach((v, i) => { if (i !== first && i !== 286) expect(v, `out ${i}`).toBe(0) })
    expect(g.in.reduce((a, b) => a + b, 0)).toBe(t.total.in)
    expect(g.out.reduce((a, b) => a + b, 0)).toBe(t.total.out)
  })

  it('counts a message id in two chats once (a /branch copy)', async () => {
    const h = scratchDir('usage-')
    worked(h)
    const c = counter(h)
    await full(c)
    const t = await c.timeline(NOW - 24 * HOUR, NOW, HOUR, P([[S, 'garden'], [B, 'garden']]))
    expect(t.total).toEqual({ in: 5073, out: 165 })
    expect(t.total).toEqual(c.summary(NOW).today)
  })

  it('takes a record at the window\'s start and leaves one at its end', async () => {
    const h = scratchDir('usage-')
    const start = NOW - 2 * HOUR
    main(h, S, asst('a', [1, 0, 0, 1], { at: start }) + asst('b', [10, 0, 0, 10], { at: NOW - 1 }) + asst('c', [100, 0, 0, 100], { at: NOW }) + asst('d', [1000, 0, 0, 1000], { at: start - 1 }))
    const c = counter(h)
    await full(c)
    const t = await c.timeline(start, NOW, HOUR, P([[S, 'garden']]))
    expect(t.projects.garden!.in).toEqual([1, 10])
    expect(t.projects.garden!.out).toEqual([1, 10])
    expect(t.total).toEqual({ in: 11, out: 11 })
  })

  it('equals Find\'s 7-day window over the same window', async () => {
    const h = scratchDir('usage-')
    worked(h)
    main(h, '2a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', asst('old', [7, 0, 0, 9], { at: NOW - 3 * DAY }))
    const c = counter(h)
    await full(c)
    const midnight = new Date(NOW)
    midnight.setHours(0, 0, 0, 0)
    midnight.setDate(midnight.getDate() - 6)
    const ids = [S, B, '2a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d']
    const t = await c.timeline(midnight.getTime(), NOW, 30 * MIN, P(ids.map((id) => [id, 'garden'])))
    expect(t.total).toEqual(c.summary(NOW).week)
    expect(t.total).toEqual({ in: 5080, out: 174 })
  })

  it('says counting while a chat changed in the window is not counted yet, and not for an older one', async () => {
    for (const [age, counting] of [[10 * HOUR, true], [30 * HOUR, false]] as const) {
      const h = scratchDir('usage-')
      touch(main(h, B, asst('msg_X', [1, 0, 0, 1]) + user('z'.repeat(4000))), NOW - age)
      touch(main(h, S, asst('msg_A', [10, 0, 0, 5]) + user('z'.repeat(4000))), NOW)
      const c = counter(h, { passBytes: 3000, sliceBytes: 1000 })
      await c.pass()
      expect(c.chat(B)).toEqual({ state: 'counting' })
      const t = await c.timeline(NOW - 24 * HOUR, NOW, HOUR, P([[S, 'garden'], [B, 'garden']]))
      expect(t.counting, String(age)).toBe(counting)
    }
  })

  it('says counting before the first pass has finished', async () => {
    const h = scratchDir('usage-')
    worked(h)
    const c = counter(h)
    expect((await c.timeline(NOW - 24 * HOUR, NOW, HOUR, P([]))).counting).toBe(true)
    await full(c)
    expect((await c.timeline(NOW - 24 * HOUR, NOW, HOUR, P([]))).counting).toBe(false)
  })

  it('adds a not-counted chat to uncounted, its project\'s included, and to no bucket', async () => {
    const h = scratchDir('usage-')
    touch(main(h, S, asst('msg_A', [10, 0, 0, 5]) + JSON.stringify({ type: 'assistant', message: { id: 'msg_B', usage: { input_tokens: 4 } } }) + '\n'), NOW - HOUR)
    const c = counter(h)
    await full(c)
    const t = await c.timeline(NOW - 24 * HOUR, NOW, HOUR, P([[S, 'kitchen']]))
    expect(t).toMatchObject({ uncounted: 1, chats: 0, total: { in: 0, out: 0 } })
    expect(t.projects.kitchen!.uncounted).toBe(1)
    expect(t.projects.kitchen!.in.every((v) => v === 0)).toBe(true)
    expect(t.projects.kitchen!.out.every((v) => v === 0)).toBe(true)
    // changed before the window: not in its range
    touch(join(h, '.claude', 'projects', SLUG, `${S}.jsonl`), NOW - 3 * DAY)
    await full(c)
    expect((await c.timeline(NOW - 24 * HOUR, NOW, HOUR, P([[S, 'kitchen']]))).uncounted).toBe(0)
  })

  it('names only the projects that have a record in the window, or a chat that could not be counted', async () => {
    const h = scratchDir('usage-')
    main(h, S, asst('m1', [10, 0, 0, 5], { at: NOW - 2 * HOUR }))
    main(h, B, asst('m2', [20, 0, 0, 7], { at: NOW - 5 * DAY }))
    const c = counter(h)
    await full(c)
    const t = await c.timeline(NOW - 24 * HOUR, NOW, HOUR, P([[S, 'garden'], [B, 'orchard']]))
    expect(Object.keys(t.projects)).toEqual(['garden'])
    expect(t.chats).toBe(1)
    const wide = await c.timeline(NOW - 7 * DAY, NOW, HOUR, P([[S, 'garden'], [B, 'orchard']]))
    expect(Object.keys(wide.projects).sort()).toEqual(['garden', 'orchard'])
  })

  it('counts the transcripts a listing cap left out in uncounted, as the day windows do', async () => {
    const h = scratchDir('usage-')
    main(h, S, asst('msg_1', [1, 0, 0, 1], { at: NOW - HOUR }))
    main(h, B, asst('msg_2', [1, 0, 0, 1], { at: NOW - HOUR }))
    utimesSync(join(h, '.claude', 'projects', SLUG, `${S}.jsonl`), new Date(NOW - 2 * HOUR), new Date(NOW - 2 * HOUR))
    const c = counter(h, { claudeFiles: 1 })
    await full(c)
    const t = await c.timeline(NOW - 24 * HOUR, NOW, HOUR, P([[B, 'garden']]))
    expect(t.uncounted).toBe(1)
    expect(t.uncounted).toBe(c.summary(NOW).uncounted)
    expect(t.chats).toBe(1)
  })

  it('keeps a 20-day-old record and not a 32-day-old one (31 days kept)', async () => {
    const h = scratchDir('usage-')
    main(h, S, asst('a', [5, 0, 0, 6], { at: NOW - 20 * DAY }) + asst('b', [50, 0, 0, 60], { at: NOW - 32 * DAY }))
    const c = counter(h)
    await full(c)
    const t = await c.timeline(NOW - 40 * DAY, NOW, DAY, P([[S, 'orchard']]))
    const o = t.projects.orchard!
    expect(o.in[20]).toBe(5)
    expect(o.in[8]).toBe(0)
    expect(t.total).toEqual({ in: 5, out: 6 })
    expect(c.chat(S)).toMatchObject({ in: 55, out: 66 })
  })

  it('skips chats projectOf does not name, and counts projects named __proto__ and constructor as own keys', async () => {
    const h = scratchDir('usage-')
    worked(h)
    const c = counter(h)
    await full(c)
    const win = [NOW - 24 * HOUR, NOW, HOUR] as const
    const t = await c.timeline(...win, P([[S, '__proto__']]))
    expect(Object.hasOwn(t.projects, '__proto__')).toBe(true)
    expect(Object.getPrototypeOf(t.projects)).toBe(Object.prototype)
    expect(t.total).toEqual({ in: 5073, out: 165 })
    const u = await c.timeline(...win, P([[S, 'constructor']]))
    expect(Object.hasOwn(u.projects, 'constructor')).toBe(true)
    expect(Object.keys(u.projects)).toEqual(['constructor'])
  })

  it('refuses a window it cannot bucket', async () => {
    const h = scratchDir('usage-')
    const c = counter(h)
    const m = P([])
    await expect(c.timeline(NOW - HOUR, NOW, 0, m)).rejects.toBeInstanceOf(RangeError)
    await expect(c.timeline(NOW - HOUR, NOW, -1, m)).rejects.toBeInstanceOf(RangeError)
    await expect(c.timeline(NOW, NOW, MIN, m)).rejects.toBeInstanceOf(RangeError)
    await expect(c.timeline(NOW, NOW - HOUR, MIN, m)).rejects.toBeInstanceOf(RangeError)
    await expect(c.timeline(Number.NaN, NOW, MIN, m)).rejects.toBeInstanceOf(RangeError)
    await expect(c.timeline(NOW - HOUR, Number.POSITIVE_INFINITY, MIN, m)).rejects.toBeInstanceOf(RangeError)
    await expect(c.timeline(NOW - HOUR, NOW, Number.NaN, m)).rejects.toBeInstanceOf(RangeError)
    await expect(c.timeline(NOW - (TIMELINE_MAX_BUCKETS + 1) * MIN, NOW, MIN, m)).rejects.toBeInstanceOf(RangeError)
    await expect(c.timeline(NOW - TIMELINE_MAX_BUCKETS * MIN, NOW, MIN, m)).resolves.toMatchObject({ bucketMs: MIN })
  })

  it('keeps no text and no message id', async () => {
    const h = scratchDir('usage-')
    worked(h)
    const c = counter(h)
    await full(c)
    const out = JSON.stringify(await c.timeline(NOW - 24 * HOUR, NOW, HOUR, P([[S, 'garden'], [B, 'garden']])))
    expect(out).not.toMatch(/SECRET|msg_|claude-x/)
  })
})

describe('the dedupe set (#693, memory)', () => {
  const list = (keys: Array<[number, number, number]>) => ({
    length: keys.length, hi: Uint32Array.from(keys.map((k) => k[0])), lo: Uint32Array.from(keys.map((k) => k[1])), at: Float64Array.from(keys.map((k) => k[2])),
    atMs(i: number) { return this.at[i]! },
  })
  const naive = (lists: Array<ReturnType<typeof list>>, from: number, to: number) => {
    const seen = new Set<string>()
    const out = new Set<string>()
    lists.forEach((l, li) => {
      for (let i = 0; i < l.length; i++) {
        if (l.at[i]! < from || l.at[i]! >= to) continue
        const key = `${l.hi[i]}:${l.lo[i]}`
        if (!seen.has(key)) { seen.add(key); out.add(`${li}:${i}`) }
      }
    })
    return out
  }
  const run = (lists: Array<ReturnType<typeof list>>, from: number, to: number, maxKeys?: number) => {
    const firsts = new Set<string>()
    let visits = 0
    const stats = eachFirstSeen(lists, from, to, (li, i, isNew) => { visits++; if (isNew) firsts.add(`${li}:${i}`) }, maxKeys)
    return { firsts, visits, stats }
  }

  it('names each in-range message once however many passes it takes, and visits every record', () => {
    let seed = 12345
    const rnd = (n: number) => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) % n
    const lists = [0, 1, 2].map(() => list(Array.from({ length: 4000 }, () => [1 + rnd(50), 1 + rnd(900), rnd(100)] as [number, number, number])))
    const want = naive(lists, 10, 80)
    for (const maxKeys of [undefined, 2000, 300, 24]) {
      const got = run(lists, 10, 80, maxKeys)
      expect(got.firsts, String(maxKeys)).toEqual(want)
      expect(got.visits, String(maxKeys)).toBe(lists.reduce((n, l) => n + [...l.at].filter((a) => a >= 10 && a < 80).length, 0))
    }
  })

  it('keeps the set small for a big set of records, by passes, and never overflows on one repeated key', () => {
    const big = list(Array.from({ length: 200_000 }, (_, i) => [1 + (i >>> 8), 1 + (i & 255), 5] as [number, number, number]))
    const got = run([big], 0, 10, 20_000)
    expect(got.firsts.size).toBe(200_000)
    expect(got.stats.parts).toBeGreaterThan(1)
    expect(got.stats.slots).toBeLessThanOrEqual(1 << 15)
    const same = list(Array.from({ length: 50_000 }, () => [7, 9, 5] as [number, number, number]))
    const one = run([same], 0, 10, 100)
    expect(one.firsts.size).toBe(1)
    expect(one.visits).toBe(50_000)
  })

  it('skips a record whose time is not a number, whatever the pass count', () => {
    const l = list([[1, 1, 5], [2, 2, Number.NaN], [3, 3, 6], [3, 3, Number.NaN]])
    for (const maxKeys of [undefined, 1]) {
      const got = run([l], 0, 10, maxKeys)
      expect(got.visits, String(maxKeys)).toBe(2)
      expect([...got.firsts].sort(), String(maxKeys)).toEqual(['0:0', '0:2'])
    }
  })

  it('splits by the default pass size so a set stays at 2^19 slots below 780,000 keys, not 2^20', () => {
    const big = list(Array.from({ length: 790_000 }, (_, i) => [1 + (i >>> 10), 1 + (i & 1023), 5] as [number, number, number]))
    const got = run([big], 0, 10)
    expect(got.firsts.size).toBe(790_000)
    expect(got.stats.slots).toBeLessThanOrEqual(1 << 19)
  })

  it('answers an empty range', () => {
    expect(run([list([])], 0, 10).visits).toBe(0)
    expect(run([list([[1, 1, 50]])], 0, 10).visits).toBe(0)
  })
})

describe('what the counter holds (#693, memory)', () => {
  const MIN = 60_000
  const P = (pairs: Array<[string, string]>) => new Map(pairs)
  const midnight = new Date(NOW).setHours(0, 0, 0, 0)

  it('keeps a record in the bucket its millisecond belongs to, at every edge of a 5-minute, 30-minute and 2-hour bucket', async () => {
    const start = NOW - 24 * HOUR
    for (const bucketMs of [5 * MIN, 30 * MIN, 2 * HOUR]) {
      const h = scratchDir('usage-')
      const times: number[] = []
      for (const k of [1, 2, 7, 11]) for (const d of [-1000, -999, -1, 0, 1, 400, 999, 1000]) times.push(start + k * bucketMs + d)
      main(h, S, times.map((at, i) => asst(`m${i}`, [1, 0, 0, 2], { at })).join(''))
      const c = counter(h)
      await full(c)
      const want = new Array<number>(Math.ceil((NOW - start) / bucketMs)).fill(0)
      for (const at of times) want[Math.floor((at - start) / bucketMs)]!++
      const t = await c.timeline(start, NOW, bucketMs, P([[S, 'garden']]))
      expect(t.projects.garden!.in, String(bucketMs)).toEqual(want)
      expect(t.projects.garden!.out, String(bucketMs)).toEqual(want.map((n) => n * 2))
    }
  })

  it('takes the day windows by the same edges: a record a millisecond before midnight is in the week and not today', async () => {
    const h = scratchDir('usage-')
    const week = midnight - 6 * 24 * HOUR
    const at = [midnight - 1, midnight, midnight + 1, week - 1, week, week + 999, week - 999]
    main(h, S, at.map((t, i) => asst(`m${i}`, [1, 0, 0, 1], { at: t })).join(''))
    const c = counter(h)
    await full(c)
    const s = c.summary(NOW)
    // today: midnight, midnight + 1; the week adds midnight - 1, week, week + 999
    expect(s.today).toEqual({ in: 2, out: 2 })
    expect(s.week).toEqual({ in: 5, out: 5 })
  })

  it('keeps a count above 2^32 in the chat\'s totals, clamps it in the records, and counts the clamp', async () => {
    const h = scratchDir('usage-')
    const big = 4_000_000_000
    main(h, S, asst('big', [big, big, big, 7], { at: NOW - HOUR }) + asst('small', [1, 2, 3, 4], { at: NOW - HOUR }))
    const c = counter(h)
    await full(c)
    expect(c.chat(S)).toMatchObject({ state: 'counted', in: 3 * big + 6, out: 11 })
    expect(c.counts().clamped).toBe(1)
    const t = await c.timeline(NOW - 24 * HOUR, NOW, 24 * HOUR, P([[S, 'garden']]))
    expect(t.total).toEqual({ in: 0xffffffff + 6, out: 11 })
  })

  it('counts no clamp for counts that fit, and keeps the largest output count a record can hold whole', async () => {
    const h = scratchDir('usage-')
    const most = 0xfffffffe
    main(h, S, asst('a', [0xfffffffe, 0, 0, 5], { at: NOW - HOUR }) + asst('a', [0xfffffffe, 0, 0, most], { at: NOW - HOUR }))
    const c = counter(h)
    await full(c)
    expect(c.counts().clamped).toBe(0)
    const t = await c.timeline(NOW - 24 * HOUR, NOW, 24 * HOUR, P([[S, 'garden']]))
    expect(t.total).toEqual({ in: 0xfffffffe, out: most })
    expect(c.summary(NOW).today).toEqual({ in: 0xfffffffe, out: most })
  })

  it('holds no spare record slots once a pass is done, and again after a chat grows', async () => {
    const h = scratchDir('usage-')
    const rows = (from: number, n: number) => Array.from({ length: n }, (_, i) => asst(`m${from + i}`, [1, 0, 0, 1], { at: NOW - HOUR - (from + i) * 1000 })).join('')
    const path = main(h, S, rows(0, 100))
    main(h, B, rows(1000, 17))
    const c = counter(h)
    await full(c)
    expect(c.counts().recentSlack).toBe(0)
    appendFileSync(path, rows(100, 40))
    await full(c)
    const k = c.counts()
    expect(k.recentSlack).toBe(0)
    expect(k.ids).toBe(157)
    const t = await c.timeline(NOW - 24 * HOUR, NOW, HOUR, P([[S, 'garden'], [B, 'studio']]))
    expect(t.total).toEqual({ in: 157, out: 157 })
  })

  it('gives the same records back from the class after its slack is cut, growing in steps that stay linear', () => {
    const r = new Recent()
    const n = 300_001
    for (let i = 0; i < n; i++) {
      r.push(i + 1, 2 * i + 1, 1_700_000_000_000 + i * 1000 + (i % 1000), i * 3, i)
      if (i % 50_000 === 0) r.trim()
    }
    expect(r.length).toBe(n)
    r.trim()
    for (const a of [r.hi, r.lo, r.at, r.tokensIn, r.tokensOut]) expect(a.length).toBe(n)
    for (const i of [0, 1, 49_999, 50_000, 123_456, n - 1]) {
      expect([r.hi[i], r.lo[i], r.atMs(i), r.tokensIn[i], r.tokensOut[i]]).toEqual([i + 1, 2 * i + 1, 1_700_000_000_000 + i * 1000, i * 3, i])
    }
    r.push(9, 9, 5_000, 1, 1)
    expect(r.length).toBe(n + 1)
    expect(r.atMs(n)).toBe(5_000)
  })

  it('stores a time as whole seconds and answers in milliseconds, to the year 2106', () => {
    const r = new Recent()
    const last = 4_294_967_295_000
    r.push(1, 1, last + 999, 0, 0)
    r.push(1, 2, 1_999, 0, 0)
    expect(r.atMs(0)).toBe(last)
    expect(r.atMs(1)).toBe(1_000)
  })
})

describe('Copilot and OpenCode in the same pass (#693 release 2)', () => {
  it('counts both after Claude Code, and answers their chats, day windows and timeline parts', async () => {
    const h = scratchDir('usage-tools-')
    worked(h)
    copilotChat(h, COPILOT_CHAT, [[NOW - 3 * HOUR, 1000, 50], [NOW - HOUR, 2500, 90]])
    const db = opencodeDb(join(h, 'oc', 'opencode.db'), [['ses_a', '/w/garden', NOW - HOUR, 100, 10, 5, 1000], ['ses_b', '/w/kitchen', NOW - 2 * HOUR, 7, 1]])
    const c = createChatUsage({ home: h, now: () => NOW, opencodeDb: db })
    await full(c)
    expect(c.chat(S)).toMatchObject({ state: 'counted', in: 5073 })
    expect(c.copilotChat(COPILOT_CHAT)).toMatchObject({ state: 'counted', in: 2500, out: 90 })
    const tools = c.tools(NOW)
    expect(tools.copilot).toMatchObject({ today: { in: 2500, out: 90 }, chats: 1, counting: false, uncounted: 0 })
    expect(tools.opencode).toMatchObject({ today: { in: 1107, out: 16 }, chats: 2, counting: false, uncounted: 0 })
    const t = await c.timeline(NOW - 4 * HOUR, NOW, HOUR, new Map(), new Map([[COPILOT_CHAT, 'garden']]))
    expect(t.copilot?.projects['garden']).toEqual({ in: [0, 1000, 0, 1500], out: [0, 50, 0, 40], uncounted: 0 })
    expect(t.opencode?.projects['/w/garden']).toEqual({ in: [0, 0, 0, 1100], out: [0, 0, 0, 15], uncounted: 0 })
    expect(t.opencode?.projects['/w/kitchen']).toEqual({ in: [0, 0, 7, 0], out: [0, 0, 1, 0], uncounted: 0 })
    const counts = c.counts()
    expect(counts.copilot).toMatchObject({ files: 1, chats: 1, legs: 2, tokens: { in: 2500, out: 90 } })
    expect(counts.opencode).toMatchObject({ state: 'read', sessions: 2, messages: 2, tokens: { in: 1107, out: 16 } })
    expect(JSON.stringify([c.copilotAll(), tools, t, counts])).not.toContain('SECRET')
  })

  it('reads no Copilot log again when nothing changed', async () => {
    const h = scratchDir('usage-tools-')
    copilotChat(h, COPILOT_CHAT, [[NOW - HOUR, 10, 1]])
    const c = counter(h)
    await full(c)
    const before = c.work().bytesRead
    expect(before).toBeGreaterThan(0)
    await full(c)
    expect(c.work().bytesRead).toBe(before)
  })

  it('has no OpenCode figures without a database, and says so', async () => {
    const h = scratchDir('usage-tools-')
    const c = counter(h)
    await full(c)
    expect(c.tools(NOW).opencode).toMatchObject({ chats: 0, uncounted: 0, counting: false })
    expect((await c.timeline(NOW - HOUR, NOW, HOUR, new Map())).opencode).toMatchObject({ projects: {}, chats: 0, uncounted: 0 })
  })
})
