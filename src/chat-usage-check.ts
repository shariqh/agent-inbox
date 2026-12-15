// #693 question 9: the read-only check of the token counter on this Mac's real Claude Code transcripts.
//
//   npm run usage:check
//
// It runs the viewer's own counter (src/chat-usage.ts) over ~/.claude/projects once, to the end, and prints counts
// and what the count cost: never a path, a file or project name, a message id, a model name or any text. It writes
// nothing and starts nothing. `--home <dir>` points it at another home folder (the tests' synthetic one).
import { homedir } from 'node:os'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { isAbsolute } from 'node:path'
import { createChatUsageThread, USAGE_THREAD_LIMITS } from './chat-usage-thread.js'

const fmt = (n: number) => Math.round(n).toLocaleString('en-US')
const mb = (bytes: number) => `${fmt(bytes / (1024 * 1024))} MB`

async function main(argv: string[]): Promise<number> {
  let home = homedir()
  if (argv.length) {
    if (argv.length !== 2 || argv[0] !== '--home' || !isAbsolute(argv[1]!)) {
      process.stderr.write('usage: npm run usage:check [-- --home <absolute folder>]\n')
      return 2
    }
    home = argv[1]!
  }
  // the viewer's way: in its own thread, with its memory limits
  const counter = createChatUsageThread({ home })
  const startRss = process.memoryUsage().rss
  let peakRss = startRss
  const sampler = setInterval(() => { peakRss = Math.max(peakRss, process.memoryUsage().rss) }, 20)
  const stalls = monitorEventLoopDelay({ resolution: 1 })
  stalls.enable()
  const t0 = performance.now()
  let passes = 0
  let longestSliceCpu = 0
  for (;;) {
    const s = await counter.pass()
    passes++
    longestSliceCpu = Math.max(longestSliceCpu, s.longestSliceCpuMs)
    if (s.done || passes >= 10_000) break
  }
  const ms = performance.now() - t0
  stalls.disable()
  clearInterval(sampler)
  peakRss = Math.max(peakRss, process.memoryUsage().rss)
  await counter.close()
  let c
  try {
    c = counter.counts()
  } catch {
    process.stderr.write('The count stopped: its thread failed or reached its memory limit.\n')
    return 1
  }
  const w = counter.work()
  const t = c.tokens
  const lines = [
    'Agent Inbox token count check (read-only: counts only, nothing written)',
    `Transcripts: ${fmt(c.mainFiles)} chats, ${fmt(c.subagentFiles)} subagent files`,
    `Chats counted: ${fmt(c.chats - c.counting - c.uncounted)}, not counted: ${fmt(c.uncounted)}, still counting: ${fmt(c.counting)}`,
    `Assistant records: ${fmt(c.records)}, message ids: ${fmt(c.ids)}, records repeating an id: ${fmt(c.repeats)}`,
    `Records with a higher output count than an earlier record of the same id: ${fmt(c.raised)}`,
    `Messages whose output count is 5 or less: ${fmt(c.smallOutput)}`,
    `Records that did not read as expected: ${fmt(c.bad)}, lines too long to read: ${fmt(c.overlong)}`,
    `Tokens: ${fmt(t.in)} in (input ${fmt(t.input)}, cache write ${fmt(t.cacheWrite)}, cache read ${fmt(t.cacheRead)}), ${fmt(t.out)} out`,
    `Of which subagents: ${fmt(t.subagentsIn)} in, ${fmt(t.subagentsOut)} out`,
    `Cost: ${fmt(w.filesRead)} file reads (a file a pass stopped in is read again from there), ${mb(w.bytesRead)} read in ${(ms / 1000).toFixed(1)} s over ${fmt(passes)} passes`,
    `Longest event-loop stall: ${fmt(stalls.max / 1e6)} ms (longest slice of CPU work: ${fmt(longestSliceCpu)} ms)`,
    `Peak memory above start: ${mb(peakRss - startRss)} (counting thread limits: young ${USAGE_THREAD_LIMITS.maxYoungGenerationSizeMb} MB, old ${USAGE_THREAD_LIMITS.maxOldGenerationSizeMb} MB)`,
  ]
  process.stdout.write(`${lines.join('\n')}\n`)
  return 0
}

process.exitCode = await main(process.argv.slice(2))
