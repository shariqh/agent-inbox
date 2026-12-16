// VIEWER PROCESS ONLY (#693): the token counter in a worker thread, so parsing never runs on the viewer's event loop.
// The thread's limits cap only its JavaScript heap; the id tables are typed arrays outside it, capped by the counter's
// maxIds (src/chat-usage.ts). The thread starts at the first pass, one per home folder in this process, and never holds
// the process open. A thread that fails or hits its memory limit ends counting for this run: every chat and the
// panel say "not counted", and no thread starts again until the viewer does.
import { Worker } from 'node:worker_threads'
import type { ResourceLimits } from 'node:worker_threads'
import type { ChatUsage, ChatUsageCounter, ChatUsageLimits, ClaudeUsageSummary, UsageCounts, UsagePassStats } from './chat-usage.js'

/** The thread's V8 heap limits: a small young generation keeps the count's short-lived garbage from growing it. */
export const USAGE_THREAD_LIMITS: ResourceLimits = { maxYoungGenerationSizeMb: 4, maxOldGenerationSizeMb: 128 }

export interface ChatUsageThreadOpts {
  home: string
  limits?: Partial<ChatUsageLimits>
  resourceLimits?: ResourceLimits
  /** the thread's entry; tests give one that fails */
  entry?: URL
  now?: () => number
}

const NOTHING: UsagePassStats = { files: 0, filesRead: 0, bytesRead: 0, ms: 0, longestSliceMs: 0, longestSliceCpuMs: 0, done: true }
const empty = () => ({ in: 0, out: 0 })

export function createChatUsageThread(opts: ChatUsageThreadOpts): ChatUsageCounter & { close(): Promise<void> } {
  const now = opts.now ?? Date.now
  const entry = opts.entry ?? new URL(import.meta.url.endsWith('.ts') ? './chat-usage-worker.ts' : './chat-usage-worker.js', import.meta.url)
  let worker: Worker | null = null
  let failed = false
  let running: Promise<UsagePassStats> | null = null
  let settle: ((stats: UsagePassStats) => void) | null = null
  let chats = new Map<string, ChatUsage>()
  let summary: ClaudeUsageSummary | null = null
  let work = { passes: 0, filesRead: 0, bytesRead: 0 }
  let counts: UsageCounts | null = null

  const fail = () => {
    if (worker) void worker.terminate()
    worker = null
    failed = true
    settle?.(NOTHING)
    settle = null
  }
  const start = (): Worker => {
    const w = new Worker(entry, {
      workerData: { home: opts.home, limits: opts.limits },
      resourceLimits: opts.resourceLimits ?? USAGE_THREAD_LIMITS,
      // a source checkout (tsx, vitest) runs the thread's TypeScript through tsx; a build runs dist/*.js as it is
      ...(entry.pathname.endsWith('.ts') ? { execArgv: ['--import', 'tsx'] } : {}),
    })
    w.unref()
    w.on('message', (m: { stats: UsagePassStats; chats: Array<[string, ChatUsage]>; summary: ClaudeUsageSummary; work: typeof work; counts: UsageCounts }) => {
      chats = new Map(m.chats)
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
          worker.postMessage({ nowMs: now() })
        } catch {
          fail()
        }
      }).finally(() => { running = null })
      return running
    },
    chat: (id) => (failed ? { state: 'uncounted' } : chats.get(id) ?? null),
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
