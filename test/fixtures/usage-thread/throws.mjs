// #693: a counter thread that fails at its first pass (test/chat-usage-thread.test.ts)
import { parentPort } from 'node:worker_threads'

parentPort.on('message', () => { throw new Error('counter failed') })
