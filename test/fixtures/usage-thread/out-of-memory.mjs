// #693: a counter thread that runs past its memory limit at its first pass (test/chat-usage-thread.test.ts)
import { parentPort } from 'node:worker_threads'

const kept = []
parentPort.on('message', () => {
  for (;;) kept.push(new Array(100_000).fill({ n: kept.length }))
})
