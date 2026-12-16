// test/usage-bench.ts — measures #693's token counter on the cost corpus (test/usage-corpus.ts) against the targets in
// docs/superpowers/specs/2026-12-14-token-usage-design.md, "Cost". Prints one JSON object of numbers.
//
//   node --expose-gc --import tsx test/usage-bench.ts <corpus dir> [young generation MB, default the viewer's]
//
// The counter runs as the viewer runs it: in its own thread (src/chat-usage-thread.ts). RSS is the whole process's;
// mainHeapPeakMB is the viewer thread's own heap.
//
// Deliberately NOT named *.test.ts: the full corpus is about 6 GB.
import { appendFileSync, readFileSync, readdirSync, statSync, truncateSync } from 'node:fs'
import { join } from 'node:path'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { createChatUsageThread, USAGE_THREAD_LIMITS } from '../src/chat-usage-thread.js'
import type { ChatUsageCounter } from '../src/chat-usage.js'
import type { CorpusExpected } from './usage-corpus.js'

const dir = process.argv[2]
if (!dir) {
  console.error('usage: node --expose-gc --import tsx test/usage-bench.ts <corpus dir>')
  process.exit(2)
}
const gc = (globalThis as { gc?: () => void }).gc
const MB = 1024 * 1024
const DAY = 86_400_000
const HOUR = 3_600_000
const expected = JSON.parse(readFileSync(join(dir, 'expected.json'), 'utf8')) as CorpusExpected

/** Runs `fn`, measuring wall time, CPU, the longest event-loop stall and the peak RSS above the start. */
async function measure<T>(fn: () => Promise<T>) {
  gc?.()
  const base = process.memoryUsage().rss
  let peak = base
  let heap = process.memoryUsage().heapUsed
  const sampler = setInterval(() => {
    const m = process.memoryUsage()
    peak = Math.max(peak, m.rss)
    heap = Math.max(heap, m.heapUsed)
  }, 20)
  const h = monitorEventLoopDelay({ resolution: 1 })
  h.enable()
  const cpu0 = process.cpuUsage()
  const t0 = performance.now()
  const value = await fn()
  const ms = performance.now() - t0
  const cpu = process.cpuUsage(cpu0)
  h.disable()
  clearInterval(sampler)
  peak = Math.max(peak, process.memoryUsage().rss)
  return {
    value,
    wallMs: Math.round(ms),
    cpuCores: Number(((cpu.user + cpu.system) / 1000 / ms).toFixed(2)),
    // the histogram's max includes the sampling resolution; it is the longest the event loop waited
    stallMs: Math.round(h.max / 1e6),
    peakRssAboveStartMB: Math.round((peak - base) / MB),
    rssAfterMB: Math.round(process.memoryUsage().rss / MB),
    mainHeapPeakMB: Math.round(heap / MB),
  }
}

async function fullCount(c: ChatUsageCounter) {
  let passes = 0
  let bytes = 0
  let longestSlice = 0
  let longestSliceCpu = 0
  let longestPassMs = 0
  for (;;) {
    const s = await c.pass()
    passes++
    bytes += s.bytesRead
    longestSlice = Math.max(longestSlice, s.longestSliceMs)
    longestSliceCpu = Math.max(longestSliceCpu, s.longestSliceCpuMs)
    longestPassMs = Math.max(longestPassMs, s.ms)
    if (s.done) return { passes, bytes, longestSliceMs: Math.round(longestSlice), longestSliceCpuMs: Math.round(longestSliceCpu), longestPassMs: Math.round(longestPassMs) }
  }
}

function newest(root: string): string {
  let best = { path: '', m: 0 }
  const projects = join(root, '.claude', 'projects')
  for (const slug of readdirSync(projects)) {
    for (const f of readdirSync(join(projects, slug))) {
      if (!f.endsWith('.jsonl')) continue
      const p = join(projects, slug, f)
      const m = statSync(p).mtimeMs
      if (m > best.m) best = { path: p, m }
    }
  }
  return best.path
}

gc?.()
const startRss = Math.round(process.memoryUsage().rss / MB)
const startHeap = process.memoryUsage().heapUsed + process.memoryUsage().arrayBuffers
const young = Number(process.argv[3] ?? USAGE_THREAD_LIMITS.maxYoungGenerationSizeMb)
const threadLimits = { ...USAGE_THREAD_LIMITS, maxYoungGenerationSizeMb: young }
const counter = createChatUsageThread({ home: dir, resourceLimits: threadLimits })

const first = await measure(() => fullCount(counter))
// every chat's totals against the generator's
let mismatched = 0
let uncounted = 0
for (const [id, want] of Object.entries(expected.chats)) {
  const got = counter.chat(id)
  if (!got || got.state !== 'counted') { uncounted++; continue }
  if (got.in !== want.in || got.out !== want.out || got.subagentsIn !== want.subagentsIn || got.subagentsOut !== want.subagentsOut) mismatched++
}
gc?.()
const heldMB = Math.round(process.memoryUsage().rss / MB) - startRss
// what the viewer thread itself holds after the count (JavaScript heap and buffers)
const heldHeapMB = Math.round((process.memoryUsage().heapUsed + process.memoryUsage().arrayBuffers - startHeap) / MB)

const idle = await measure(() => counter.pass())

// one live chat grows by 5 MB of ordinary records
const live = newest(dir)
const rec = (i: number) => `{"type":"assistant","isSidechain":false,"timestamp":"${new Date().toISOString()}","message":{"id":"msg_live_${i}","role":"assistant","content":[{"type":"text","text":"${'g'.repeat(2000)}"}],"usage":{"input_tokens":1,"cache_creation_input_tokens":2,"cache_read_input_tokens":3,"output_tokens":4}}}\n`
let added = 0
const lines: string[] = []
for (let i = 0; added < 5 * MB; i++) { const l = rec(i); lines.push(l); added += Buffer.byteLength(l) }
const liveSize = statSync(live).size
appendFileSync(live, lines.join(''))
const grown = await measure(() => counter.pass())
// the corpus as it was, so the bench can run again on it
truncateSync(live, liveSize)

// Home's card: 30 days in 2-hour buckets, the corpus's chats spread over five project names
const NAMES = ['garden', 'garden-wt-x', 'studio', 'laptop', 'notes']
const projectOf = new Map(Object.keys(expected.chats).map((id, i) => [id, NAMES[i % NAMES.length]!] as const))
const now = Date.now()
const timeline = await measure(() => counter.timeline(now - 30 * DAY, now, 2 * HOUR, projectOf))

const t = performance.now()
counter.summary(Date.now())
const summaryMs = Math.round(performance.now() - t)

console.log(JSON.stringify({
  loadAverage: (await import('node:os')).loadavg().map((x) => Number(x.toFixed(0))),
  threadLimits,
  corpus: { mainFiles: expected.mainFiles, subagentFiles: expected.subagentFiles, GB: Number((expected.bytes / 1024 ** 3).toFixed(2)), largestMB: Math.round(expected.largest / MB), medianKB: Math.round(expected.median / 1024), assistantRecords: expected.assistantRecords },
  firstCount: { ...first, value: undefined, ...first.value, bytesGB: Number((first.value.bytes / 1024 ** 3).toFixed(2)), mismatched, uncounted },
  heldAfterFirstCountMB: heldMB,
  mainThreadHeldAfterFirstCountMB: heldHeapMB,
  laterNothingNew: { ...idle, value: undefined, bytesRead: idle.value.bytesRead, files: idle.value.files, longestSliceMs: Math.round(idle.value.longestSliceMs), longestSliceCpuMs: Math.round(idle.value.longestSliceCpuMs) },
  laterOneChatGrew5MB: { ...grown, value: undefined, bytesRead: grown.value.bytesRead, appended: added, longestSliceMs: Math.round(grown.value.longestSliceMs), longestSliceCpuMs: Math.round(grown.value.longestSliceCpuMs) },
  timeline30d: {
    wallMs: timeline.wallMs, stallMs: timeline.stallMs, peakRssAboveStartMB: timeline.peakRssAboveStartMB, heldPlusPeakMB: heldMB + timeline.peakRssAboveStartMB, mainHeapPeakMB: timeline.mainHeapPeakMB,
    buckets: timeline.value.projects.garden?.in.length ?? 0, projects: Object.keys(timeline.value.projects).length, total: timeline.value.total,
  },
  summaryMs,
}, null, 2))
await counter.close()
