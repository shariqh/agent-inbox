// #693: a counter thread that takes every message and never answers (test/chat-usage-thread.test.ts)
import { parentPort } from 'node:worker_threads'

parentPort.on('message', () => {})
