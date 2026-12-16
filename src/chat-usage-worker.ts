// VIEWER PROCESS ONLY (#693): the counter's own thread (src/chat-usage-thread.ts starts it). It is given the home
// folder and limits, reads the transcripts there, and answers each pass with numbers only: every chat's usage, the
// day windows and the counts, and each timeline with its buckets. No message text crosses to the viewer's thread.
import { parentPort, workerData } from 'node:worker_threads'
import { createChatUsage } from './chat-usage.js'
import type { FromUsageThread, ToUsageThread } from './chat-usage-thread.js'

const counter = createChatUsage(workerData as { home: string; opencodeDb?: string | null })
const reply = (m: FromUsageThread) => parentPort!.postMessage(m)
parentPort!.on('message', async (m: ToUsageThread) => {
  if (m.kind === 'timeline') {
    reply({ kind: 'timeline', seq: m.seq, timeline: await counter.timeline(m.startMs, m.endMs, m.bucketMs, new Map(m.projectOf), new Map(m.copilotProjectOf)) })
    return
  }
  const stats = await counter.pass()
  reply({
    kind: 'pass', stats, chats: counter.all(), copilot: counter.copilotAll(), summary: counter.summary(m.nowMs), tools: counter.tools(m.nowMs),
    work: counter.work(), counts: counter.counts(),
  })
})
