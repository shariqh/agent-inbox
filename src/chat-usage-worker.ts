// VIEWER PROCESS ONLY (#693): the counter's own thread (src/chat-usage-thread.ts starts it). It is given the home
// folder and limits, reads the transcripts there, and answers each pass with numbers only: every chat's usage, the
// day windows and the counts. No message text crosses to the viewer's thread.
import { parentPort, workerData } from 'node:worker_threads'
import { createChatUsage } from './chat-usage.js'

const counter = createChatUsage(workerData as { home: string })
parentPort!.on('message', async ({ nowMs }: { nowMs: number }) => {
  const stats = await counter.pass()
  parentPort!.postMessage({ stats, chats: counter.all(), summary: counter.summary(nowMs), work: counter.work(), counts: counter.counts() })
})
