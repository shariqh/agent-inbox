// VIEWER PROCESS ONLY (#693): the token counter in a worker thread, so parsing never runs on the viewer's event loop.
// The thread's limits cap only its JavaScript heap; the id tables are typed arrays outside it, capped by the counter's
// maxIds (src/chat-usage.ts). The thread starts at the first pass, one per home folder in this process, and never holds
// the process open. A thread that fails or hits its memory limit ends counting for this run: every chat and the
// panel say "not counted", and no thread starts again until the viewer does.
import { Worker } from 'node:worker_threads'
import type { ResourceLimits } from 'node:worker_threads'
import { homedir } from 'node:os'
import { timelineBuckets } from './chat-usage.js'
import type { ChatUsage, ChatUsageCounter, ChatUsageLimits, ClaudeUsageSummary, ToolSummaries, UsageCounts, UsagePassStats, UsageTimeline } from './chat-usage.js'
import { opencodeDbPath } from './opencode-sessions.js'

/** The thread's V8 heap limits: a small young generation keeps the count's short-lived garbage from growing it. */
export const USAGE_THREAD_LIMITS: ResourceLimits = { maxYoungGenerationSizeMb: 4, maxOldGenerationSizeMb: 128 }

export interface ChatUsageThreadOpts {
  home: string
  /** #693 release 2: OpenCode's database; by default where opencode keeps it for this home (XDG_DATA_HOME, OPENCODE_DB) */
  opencodeDb?: string | null
  limits?: Partial<ChatUsageLimits>
  resourceLimits?: ResourceLimits
  /** the thread's entry; tests give one that fails */
  entry?: URL
  now?: () => number
}

export type ToUsageThread =
  | { kind: 'pass'; nowMs: number }
  | { kind: 'timeline'; seq: number; startMs: number; endMs: number; bucketMs: number; projectOf: Array<[string, string]>; copilotProjectOf: Array<[string, string]> }
export type FromUsageThread =
  | {
    kind: 'pass'; stats: UsagePassStats; chats: Array<[string, ChatUsage]>; copilot: Array<[string, ChatUsage]>; summary: ClaudeUsageSummary; tools: ToolSummaries
    work: { passes: number; filesRead: number; bytesRead: number }; counts: UsageCounts
  }
  | { kind: 'timeline'; seq: number; timeline: UsageTimeline }

const NOTHING: UsagePassStats = { files: 0, filesRead: 0, bytesRead: 0, ms: 0, longestSliceMs: 0, longestSliceCpuMs: 0, done: true }
const empty = () => ({ in: 0, out: 0 })
const idleSummary = (counting: boolean, uncounted: number, readAt: string | null): ClaudeUsageSummary => ({ today: empty(), week: empty(), chats: 0, counting, uncounted, readAt })

export function createChatUsageThread(opts: ChatUsageThreadOpts): ChatUsageCounter & { close(): Promise<void> } {
  const now = opts.now ?? Date.now
  const entry = opts.entry ?? new URL(import.meta.url.endsWith('.ts') ? './chat-usage-worker.ts' : './chat-usage-worker.js', import.meta.url)
  let worker: Worker | null = null
  let failed = false
  let running: Promise<UsagePassStats> | null = null
  let settle: ((stats: UsagePassStats) => void) | null = null
  let chats = new Map<string, ChatUsage>()
  let copilotChats = new Map<string, ChatUsage>()
  let tools: ToolSummaries | null = null
  let summary: ClaudeUsageSummary | null = null
  let work = { passes: 0, filesRead: 0, bytesRead: 0 }
  let counts: UsageCounts | null = null
  let seq = 0
  const pendingTimelines = new Map<number, { startMs: number; bucketMs: number; resolve: (t: UsageTimeline) => void }>()
  // with no copilot or opencode part, the page words those tools as it words Claude Code's: not counted
  const failedTimeline = (startMs: number, bucketMs: number): UsageTimeline =>
    ({ startMs, bucketMs, projects: {}, total: empty(), chats: 0, counting: false, uncounted: Math.max(1, chats.size) })
  const opencodeDb = opts.opencodeDb !== undefined ? opts.opencodeDb : opencodeDbPath(process.env, opts.home || homedir())

  const fail = () => {
    if (worker) void worker.terminate()
    worker = null
    failed = true
    settle?.(NOTHING)
    settle = null
    for (const p of pendingTimelines.values()) p.resolve(failedTimeline(p.startMs, p.bucketMs))
    pendingTimelines.clear()
  }
  const start = (): Worker => {
    const w = new Worker(entry, {
      workerData: { home: opts.home, limits: opts.limits, opencodeDb },
      resourceLimits: opts.resourceLimits ?? USAGE_THREAD_LIMITS,
      // a source checkout (tsx, vitest) runs the thread's TypeScript through tsx; a build runs dist/*.js as it is
      ...(entry.pathname.endsWith('.ts') ? { execArgv: ['--import', 'tsx'] } : {}),
    })
    w.unref()
    w.on('message', (m: FromUsageThread) => {
      if (m.kind === 'timeline') {
        pendingTimelines.get(m.seq)?.resolve(m.timeline)
        pendingTimelines.delete(m.seq)
        return
      }
      chats = new Map(m.chats)
      copilotChats = new Map(m.copilot)
      tools = m.tools
      summary = m.summary
      work = m.work
      counts = m.counts
      settle?.(m.stats)
      settle = null
    })
    w.on('error', fail)
    w.on('exit', () => { if (worker === w) fail() })
    return w
  }

  return {
    pass() {
      if (failed) return Promise.resolve(NOTHING)
      running ??= new Promise<UsagePassStats>((resolve) => {
        settle = resolve
        try {
          worker ??= start()
          worker.postMessage({ kind: 'pass', nowMs: now() } satisfies ToUsageThread)
        } catch {
          fail()
        }
      }).finally(() => { running = null })
      return running
    },
    async timeline(startMs, endMs, bucketMs, projectOf, copilotProjectOf = new Map()) {
      timelineBuckets(startMs, endMs, bucketMs)
      if (failed) return failedTimeline(startMs, bucketMs)
      return new Promise<UsageTimeline>((resolve) => {
        const id = ++seq
        pendingTimelines.set(id, { startMs, bucketMs, resolve })
        try {
          worker ??= start()
          worker.postMessage({ kind: 'timeline', seq: id, startMs, endMs, bucketMs, projectOf: [...projectOf], copilotProjectOf: [...copilotProjectOf] } satisfies ToUsageThread)
        } catch {
          fail()
        }
      })
    },
    chat: (id) => (failed ? { state: 'uncounted' } : chats.get(id) ?? null),
    copilotChat: (id) => (failed ? { state: 'uncounted' } : copilotChats.get(id) ?? null),
    tools: () => {
      if (!failed && tools) return tools
      const readAt = failed ? new Date(now()).toISOString() : null
      return { copilot: idleSummary(!failed, failed ? 1 : 0, readAt), opencode: idleSummary(!failed, failed ? 1 : 0, readAt) }
    },
    summary: () => (failed || !summary
      ? { today: empty(), week: empty(), chats: 0, counting: !failed, uncounted: failed ? Math.max(1, chats.size) : 0, readAt: failed ? new Date(now()).toISOString() : null }
      : summary),
    work: () => ({ ...work }),
    counts: () => {
      if (failed || !counts) throw new Error(failed ? 'the counter thread failed' : 'no pass has finished')
      return counts
    },
    async close() {
      const w = worker
      worker = null
      settle?.(NOTHING)
      settle = null
      for (const p of pendingTimelines.values()) p.resolve(failedTimeline(p.startMs, p.bucketMs))
      pendingTimelines.clear()
      if (w) await w.terminate()
    },
  }
}

const shared = new Map<string, ChatUsageCounter>()

/** The one counter thread for this home folder in this process: every viewer built here (local, remote) shares it. */
export function sharedChatUsageThread(home: string): ChatUsageCounter {
  let counter = shared.get(home)
  if (!counter) shared.set(home, counter = createChatUsageThread({ home }))
  return counter
}
